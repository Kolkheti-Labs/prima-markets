use anchor_lang::{
    prelude::Pubkey,
    solana_program::{program_option::COption, program_pack::Pack, system_program},
    AccountDeserialize, InstructionData, ToAccountMetas,
};
use anchor_spl::token::spl_token::{
    state::{Account as TokenAccount, AccountState, Mint},
    ID as TOKEN_ID,
};
use clearing::{Book, Margin, Side};
use litesvm::{types::TransactionResult, LiteSVM};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;
use std::path::Path;

const UNIT: u64 = 1_000_000;

fn address(key: Pubkey) -> Address {
    Address::from(key.to_bytes())
}

fn execute(
    svm: &mut LiteSVM,
    signer: &Keypair,
    program: Pubkey,
    accounts: impl ToAccountMetas,
    data: impl InstructionData,
) -> TransactionResult {
    svm.expire_blockhash();
    let instruction = Instruction {
        program_id: address(program),
        accounts: accounts
            .to_account_metas(None)
            .into_iter()
            .map(|meta| AccountMeta {
                pubkey: address(meta.pubkey),
                is_signer: meta.is_signer,
                is_writable: meta.is_writable,
            })
            .collect(),
        data: data.data(),
    };
    svm.send_transaction(Transaction::new(
        &[signer],
        Message::new(&[instruction], Some(&signer.pubkey())),
        svm.latest_blockhash(),
    ))
}

fn assert_error(result: TransactionResult, code: &str) {
    let failure = result.expect_err("transaction unexpectedly succeeded");
    assert!(
        failure
            .meta
            .logs
            .iter()
            .any(|line| line.contains(&format!("Error Code: {code}."))),
        "expected {code}, got {failure:?}"
    );
}

fn seed_token_data<T: Pack>(svm: &mut LiteSVM, key: Pubkey, value: T) {
    let mut data = vec![0; T::LEN];
    value.pack_into_slice(&mut data);
    svm.set_account(
        address(key),
        Account {
            lamports: 10_000_000,
            data,
            owner: address(TOKEN_ID),
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn read<T: AccountDeserialize>(svm: &LiteSVM, key: Pubkey) -> T {
    T::try_deserialize(&mut svm.get_account(&address(key)).unwrap().data.as_slice()).unwrap()
}

fn balance(svm: &LiteSVM, key: Pubkey) -> u64 {
    TokenAccount::unpack(&svm.get_account(&address(key)).unwrap().data)
        .unwrap()
        .amount
}

struct Trader {
    signer: Keypair,
    owner: Pubkey,
    margin: Pubkey,
    tokens: Pubkey,
}

struct Demo {
    svm: LiteSVM,
    market: Pubkey,
    book: Pubkey,
    mint: Pubkey,
    vault: Pubkey,
}

impl Demo {
    fn new(max_open_interest: u64) -> (Self, Trader, Trader) {
        let mut svm = LiteSVM::new();
        let deploy = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy");
        for (name, id) in [("venue", venue::ID), ("clearing", clearing::ID)] {
            svm.add_program_from_file(address(id), deploy.join(format!("{name}.so")))
                .unwrap_or_else(|error| {
                    panic!("build the SBF programs before running this test: {error}")
                });
        }
        let alice = Keypair::new();
        let bob = Keypair::new();
        let admin = Pubkey::new_from_array(alice.pubkey().to_bytes());
        let mint = Pubkey::new_unique();
        let (market, _) = Pubkey::find_program_address(
            &[b"market", admin.as_ref(), &0u64.to_le_bytes()],
            &venue::ID,
        );
        let (book, _) = Pubkey::find_program_address(&[b"book", market.as_ref()], &clearing::ID);
        let (vault, _) = Pubkey::find_program_address(&[b"vault", market.as_ref()], &clearing::ID);

        svm.airdrop(&alice.pubkey(), 1_000_000_000).unwrap();
        svm.airdrop(&bob.pubkey(), 1_000_000_000).unwrap();
        seed_token_data(
            &mut svm,
            mint,
            Mint {
                mint_authority: COption::None,
                supply: 2_000 * UNIT,
                decimals: 6,
                is_initialized: true,
                freeze_authority: COption::None,
            },
        );
        execute(
            &mut svm,
            &alice,
            venue::ID,
            venue::accounts::CreateMarket {
                admin,
                market,
                system_program: system_program::ID,
            },
            venue::instruction::CreateMarket {
                run_id: 0,
                params: venue::MarketParams {
                    mint,
                    min_price: 80 * UNIT,
                    max_price: 160 * UNIT,
                    initial_price: 100 * UNIT,
                    max_open_interest,
                },
            },
        )
        .unwrap();
        execute(
            &mut svm,
            &alice,
            clearing::ID,
            clearing::accounts::InitializeBook {
                admin,
                market,
                mint,
                book,
                vault,
                token_program: TOKEN_ID,
                system_program: system_program::ID,
            },
            clearing::instruction::InitializeBook {},
        )
        .unwrap();
        let mut demo = Self {
            svm,
            market,
            book,
            mint,
            vault,
        };
        let alice = demo.trader(alice);
        let bob = demo.trader(bob);
        (demo, alice, bob)
    }

    fn trader(&mut self, signer: Keypair) -> Trader {
        let owner = Pubkey::new_from_array(signer.pubkey().to_bytes());
        let (margin, _) = Pubkey::find_program_address(
            &[b"margin", self.market.as_ref(), owner.as_ref()],
            &clearing::ID,
        );
        let tokens = Pubkey::new_unique();
        seed_token_data(
            &mut self.svm,
            tokens,
            TokenAccount {
                mint: self.mint,
                owner,
                amount: 1_000 * UNIT,
                delegate: COption::None,
                state: AccountState::Initialized,
                is_native: COption::None,
                delegated_amount: 0,
                close_authority: COption::None,
            },
        );
        execute(
            &mut self.svm,
            &signer,
            clearing::ID,
            clearing::accounts::InitializeMargin {
                owner,
                market: self.market,
                book: self.book,
                margin,
                system_program: system_program::ID,
            },
            clearing::instruction::InitializeMargin {},
        )
        .unwrap();
        let trader = Trader {
            signer,
            owner,
            margin,
            tokens,
        };
        self.move_collateral(
            &trader,
            clearing::instruction::Deposit {
                amount: 1_000 * UNIT,
            },
        )
        .unwrap();
        trader
    }

    fn move_collateral(
        &mut self,
        trader: &Trader,
        data: impl InstructionData,
    ) -> TransactionResult {
        execute(
            &mut self.svm,
            &trader.signer,
            clearing::ID,
            clearing::accounts::MoveCollateral {
                owner: trader.owner,
                market: self.market,
                mint: self.mint,
                book: self.book,
                margin: trader.margin,
                trader_tokens: trader.tokens,
                vault: self.vault,
                token_program: TOKEN_ID,
            },
            data,
        )
    }

    fn order(&mut self, trader: &Trader, data: impl InstructionData) -> TransactionResult {
        execute(
            &mut self.svm,
            &trader.signer,
            clearing::ID,
            clearing::accounts::ManageOrder {
                owner: trader.owner,
                market: self.market,
                book: self.book,
                margin: trader.margin,
            },
            data,
        )
    }

    fn place(&mut self, trader: &Trader, side: Side, price: u64, size: u64) -> TransactionResult {
        self.order(
            trader,
            clearing::instruction::PlaceLimit {
                side,
                price: price * UNIT,
                size,
            },
        )
    }

    fn take(
        &mut self,
        taker: &Trader,
        maker: &Trader,
        side: Side,
        price: u64,
        size: u64,
        order_id: u64,
    ) -> TransactionResult {
        execute(
            &mut self.svm,
            &taker.signer,
            clearing::ID,
            clearing::accounts::TakeOrder {
                owner: taker.owner,
                market: self.market,
                book: self.book,
                maker: maker.margin,
                taker: taker.margin,
            },
            clearing::instruction::TakeOrder {
                side,
                limit_price: price * UNIT,
                size,
                expected_order_id: order_id,
            },
        )
    }
}

#[test]
fn two_wallets_trade_and_reconcile_collateral() {
    let (mut demo, alice, bob) = Demo::new(5);
    assert_eq!(balance(&demo.svm, demo.vault), 2_000 * UNIT);
    assert_error(
        demo.place(&alice, Side::Sell, 100, 30),
        "InsufficientCollateral",
    );
    demo.place(&alice, Side::Sell, 110, 3).unwrap();
    demo.place(&alice, Side::Sell, 105, 4).unwrap();
    demo.place(&alice, Side::Sell, 105, 1).unwrap();
    assert_error(demo.place(&bob, Side::Buy, 105, 1), "WouldCross");
    assert_error(
        demo.take(&bob, &alice, Side::Buy, 110, 1, 1),
        "OrderChanged",
    );
    assert_error(
        demo.take(&bob, &alice, Side::Buy, 110, 1, 3),
        "OrderChanged",
    );
    assert_error(demo.take(&bob, &alice, Side::Buy, 104, 1, 2), "NoMatch");
    assert_error(demo.take(&bob, &bob, Side::Buy, 105, 1, 2), "WrongMaker");
    assert_error(demo.take(&alice, &alice, Side::Buy, 105, 1, 2), "SelfTrade");
    assert_error(
        demo.order(&bob, clearing::instruction::CancelOrder { order_id: 2 }),
        "WrongMaker",
    );
    assert_error(
        demo.move_collateral(
            &alice,
            clearing::instruction::Withdraw { amount: 900 * UNIT },
        ),
        "InsufficientCollateral",
    );
    demo.take(&bob, &alice, Side::Buy, 110, 2, 2).unwrap();
    let book: Book = read(&demo.svm, demo.book);
    assert_eq!(
        book.orders.iter().find(|order| order.id == 2).unwrap().size,
        2
    );
    demo.order(&alice, clearing::instruction::CancelOrder { order_id: 2 })
        .unwrap();
    demo.order(&alice, clearing::instruction::CancelOrder { order_id: 3 })
        .unwrap();
    demo.take(&bob, &alice, Side::Buy, 110, 8, 1).unwrap();

    let alice_margin: Margin = read(&demo.svm, alice.margin);
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    let book: Book = read(&demo.svm, demo.book);
    assert_eq!((alice_margin.size, bob_margin.size), (-5, 5));
    println!("Positions after matching: Alice -5, Bob +5");
    assert_eq!(alice_margin.cost_basis, -i128::from(540 * UNIT));
    assert_eq!(alice_margin.cost_basis + bob_margin.cost_basis, 0);
    assert_eq!(alice_margin.ask_reserve, 0);
    assert!(book.orders.is_empty());
    assert_eq!(book.open_interest, 5);
    assert_error(
        demo.move_collateral(&bob, clearing::instruction::Withdraw { amount: 900 * UNIT }),
        "InsufficientCollateral",
    );
    demo.place(&alice, Side::Sell, 107, 1).unwrap();
    assert_error(
        demo.take(&bob, &alice, Side::Buy, 107, 1, 4),
        "OpenInterestCap",
    );
    demo.order(&alice, clearing::instruction::CancelOrder { order_id: 4 })
        .unwrap();

    demo.place(&alice, Side::Buy, 102, 5).unwrap();
    demo.take(&bob, &alice, Side::Sell, 102, 5, 5).unwrap();
    let alice_margin: Margin = read(&demo.svm, alice.margin);
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    let book: Book = read(&demo.svm, demo.book);
    assert_eq!(
        (alice_margin.size, bob_margin.size, book.open_interest),
        (0, 0, 0)
    );
    assert_eq!(alice_margin.realised_pnl, i128::from(30 * UNIT));
    assert_eq!(alice_margin.realised_pnl + bob_margin.realised_pnl, 0);
    assert_eq!(
        alice_margin.collateral + bob_margin.collateral,
        balance(&demo.svm, demo.vault)
    );

    for (trader, withdraw) in [(&alice, 1_030 * UNIT), (&bob, 970 * UNIT)] {
        demo.move_collateral(trader, clearing::instruction::Withdraw { amount: withdraw })
            .unwrap();
        assert_eq!(balance(&demo.svm, trader.tokens), withdraw);
    }
    assert_eq!(balance(&demo.svm, demo.vault), 0);
    println!("Positions closed: Alice withdrew 1,030 test USDC, Bob withdrew 970, vault balance 0");
}
