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
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;
use std::path::Path;
use truth::{Assertion, AssertionStatus, BOND};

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

    fn settle(&mut self, payer: &Trader, trader: &Trader) -> TransactionResult {
        execute(
            &mut self.svm,
            &payer.signer,
            clearing::ID,
            clearing::accounts::SettlePosition {
                market: self.market,
                book: self.book,
                margin: trader.margin,
            },
            clearing::instruction::SettlePosition {},
        )
    }

    fn set_time(&mut self, unix_timestamp: i64) {
        let mut clock: Clock = self.svm.get_sysvar();
        clock.unix_timestamp = unix_timestamp;
        self.svm.set_sysvar(&clock);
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

struct PrintAccounts {
    seq: u64,
    assertion: Pubkey,
    bond_vault: Pubkey,
}

impl PrintAccounts {
    fn new(market: Pubkey, seq: u64) -> Self {
        let (assertion, _) = Pubkey::find_program_address(
            &[b"assertion", market.as_ref(), &seq.to_le_bytes()],
            &truth::ID,
        );
        let (bond_vault, _) =
            Pubkey::find_program_address(&[b"bond", assertion.as_ref()], &truth::ID);
        Self {
            seq,
            assertion,
            bond_vault,
        }
    }

    fn post(
        &self,
        demo: &mut Demo,
        asserter: &Trader,
        tokens: Pubkey,
        value: u64,
    ) -> TransactionResult {
        execute(
            &mut demo.svm,
            &asserter.signer,
            truth::ID,
            truth::accounts::AssertPrint {
                asserter: asserter.owner,
                market: demo.market,
                book: demo.book,
                mint: demo.mint,
                assertion: self.assertion,
                asserter_tokens: tokens,
                bond_vault: self.bond_vault,
                token_program: TOKEN_ID,
                system_program: system_program::ID,
            },
            truth::instruction::AssertPrint {
                seq: self.seq,
                value,
            },
        )
    }

    fn challenge(&self, demo: &mut Demo, challenger: &Trader, tokens: Pubkey) -> TransactionResult {
        execute(
            &mut demo.svm,
            &challenger.signer,
            truth::ID,
            truth::accounts::Challenge {
                challenger: challenger.owner,
                market: demo.market,
                mint: demo.mint,
                assertion: self.assertion,
                challenger_tokens: tokens,
                bond_vault: self.bond_vault,
                token_program: TOKEN_ID,
            },
            truth::instruction::Challenge {},
        )
    }

    fn resolve(&self, demo: &mut Demo, admin: &Trader, correct_value: u64) -> TransactionResult {
        execute(
            &mut demo.svm,
            &admin.signer,
            truth::ID,
            truth::accounts::Resolve {
                admin: admin.owner,
                market: demo.market,
                assertion: self.assertion,
            },
            truth::instruction::Resolve { correct_value },
        )
    }

    fn finalise(
        &self,
        demo: &mut Demo,
        payer: &Trader,
        winner_tokens: Pubkey,
    ) -> TransactionResult {
        execute(
            &mut demo.svm,
            &payer.signer,
            truth::ID,
            truth::accounts::Finalise {
                market: demo.market,
                mint: demo.mint,
                book: demo.book,
                assertion: self.assertion,
                bond_vault: self.bond_vault,
                winner_tokens,
                clearing_program: clearing::ID,
                token_program: TOKEN_ID,
            },
            truth::instruction::Finalise {},
        )
    }
}

fn seed_print_tokens(demo: &mut Demo, trader: &Trader, amount: u64, state: AccountState) -> Pubkey {
    let account = Pubkey::new_unique();
    let mut mint = Mint::unpack(&demo.svm.get_account(&address(demo.mint)).unwrap().data).unwrap();
    mint.supply += amount;
    seed_token_data(&mut demo.svm, demo.mint, mint);
    seed_token_data(
        &mut demo.svm,
        account,
        TokenAccount {
            mint: demo.mint,
            owner: trader.owner,
            amount,
            delegate: COption::None,
            state,
            is_native: COption::None,
            delegated_amount: 0,
            close_authority: COption::None,
        },
    );
    account
}

#[test]
fn resting_orders_require_positive_reserves_at_the_price_bounds() {
    let (mut demo, alice, bob) = Demo::new(5);
    let before: Book = read(&demo.svm, demo.book);
    assert_error(demo.place(&alice, Side::Buy, 80, 1), "ZeroOrderReserve");
    assert_error(demo.place(&bob, Side::Sell, 160, 1), "ZeroOrderReserve");
    let book: Book = read(&demo.svm, demo.book);
    let alice_margin: Margin = read(&demo.svm, alice.margin);
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    assert!(book.orders.is_empty());
    assert_eq!(book.next_order_id, before.next_order_id);
    for margin in [alice_margin, bob_margin] {
        assert_eq!((margin.bid_reserve, margin.ask_reserve), (0, 0));
        assert_eq!(margin.collateral, 1_000 * UNIT);
    }

    for (trader, side, price) in [
        (&alice, Side::Buy, 80 * UNIT + 1),
        (&bob, Side::Sell, 160 * UNIT - 1),
    ] {
        demo.order(
            trader,
            clearing::instruction::PlaceLimit {
                side,
                price,
                size: 1,
            },
        )
        .unwrap();
    }
    let alice_margin: Margin = read(&demo.svm, alice.margin);
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    assert_eq!((alice_margin.bid_reserve, bob_margin.ask_reserve), (1, 1));
    demo.take(&alice, &bob, Side::Buy, 160, 1, before.next_order_id + 1)
        .unwrap();
    demo.take(&bob, &alice, Side::Sell, 80, 1, before.next_order_id)
        .unwrap();

    let deploy = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy");
    demo.svm
        .add_program_from_file(address(truth::ID), deploy.join("truth.so"))
        .expect("build truth for SBF before running this test");
    let bond = seed_print_tokens(&mut demo, &alice, BOND, AccountState::Initialized);
    let print = PrintAccounts::new(demo.market, 1);
    print.post(&mut demo, &alice, bond, 80 * UNIT).unwrap();
    let assertion: Assertion = read(&demo.svm, print.assertion);
    demo.set_time(assertion.challenge_until);
    print.finalise(&mut demo, &alice, bond).unwrap();
    let book: Book = read(&demo.svm, demo.book);
    assert_eq!(book.mark, 80 * UNIT);
}

#[test]
fn bonded_dcx_prints_settle_and_release_reserves() {
    let (mut demo, alice, bob) = Demo::new(5);
    let deploy = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy");
    demo.svm
        .add_program_from_file(address(truth::ID), deploy.join("truth.so"))
        .expect("build truth for SBF before running this test");
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../dcx/dcx_prints.json")).unwrap();
    let prints = fixture["prints"].as_array().unwrap();
    assert_eq!(prints[0]["value"].as_u64().unwrap(), 100 * UNIT);
    let jan = prints[1]["value"].as_u64().unwrap();
    let feb = prints[2]["value"].as_u64().unwrap();

    let alice_bond = seed_print_tokens(&mut demo, &alice, BOND, AccountState::Initialized);
    let bob_bond = seed_print_tokens(&mut demo, &bob, BOND, AccountState::Initialized);
    let frozen = seed_print_tokens(&mut demo, &bob, 0, AccountState::Frozen);
    demo.place(&bob, Side::Sell, 120, 1).unwrap();
    demo.take(&alice, &bob, Side::Buy, 120, 1, 1).unwrap();
    demo.place(&alice, Side::Buy, 117, 1).unwrap();
    demo.place(&bob, Side::Sell, 122, 1).unwrap();
    let alice_margin: Margin = read(&demo.svm, alice.margin);
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    assert_eq!(alice_margin.bid_reserve, 37_000_000);
    assert_eq!(bob_margin.ask_reserve, 38_000_000);

    demo.set_time(1_000);
    let first = PrintAccounts::new(demo.market, 1);
    let second = PrintAccounts::new(demo.market, 2);
    assert_error(
        second.post(&mut demo, &alice, alice_bond, feb),
        "WrongPrintSequence",
    );
    assert_error(
        first.post(&mut demo, &alice, alice_bond, 161 * UNIT),
        "ValueOutOfRange",
    );
    assert_error(
        execute(
            &mut demo.svm,
            &alice.signer,
            clearing::ID,
            clearing::accounts::OnPrint {
                market: demo.market,
                book: demo.book,
                assertion: alice.owner,
            },
            clearing::instruction::OnPrint { seq: 1, value: jan },
        ),
        "ConstraintSeeds",
    );
    first.post(&mut demo, &alice, alice_bond, jan).unwrap();
    assert!(first.post(&mut demo, &alice, alice_bond, jan).is_err());
    assert_eq!(balance(&demo.svm, first.bond_vault), BOND);
    assert_eq!(balance(&demo.svm, alice_bond), 0);
    assert_error(
        first.challenge(&mut demo, &alice, alice_bond),
        "SelfChallenge",
    );
    assert_error(
        first.finalise(&mut demo, &bob, alice_bond),
        "ChallengeWindowOpen",
    );

    let first_state: Assertion = read(&demo.svm, first.assertion);
    assert_eq!(first_state.challenge_until, 1_060);
    demo.set_time(1_060);
    assert_error(
        first.challenge(&mut demo, &bob, bob_bond),
        "ChallengeWindowClosed",
    );
    first.finalise(&mut demo, &bob, alice_bond).unwrap();
    let first_state: Assertion = read(&demo.svm, first.assertion);
    let first_book: Book = read(&demo.svm, demo.book);
    assert_eq!(first_state.status, AssertionStatus::Finalised);
    assert_eq!(first_state.final_value, jan);
    assert_eq!(first_state.finalised_at, 1_060);
    assert_eq!((first_book.print_seq, first_book.mark), (1, jan));
    assert_eq!(first_book.post_only_until, 1_120);
    assert_eq!(first_book.open_interest, 1);
    assert!(first_book.orders.is_empty());
    assert_eq!(balance(&demo.svm, first.bond_vault), 0);
    assert_eq!(balance(&demo.svm, alice_bond), BOND);
    assert_error(first.finalise(&mut demo, &bob, alice_bond), "WrongStatus");

    demo.settle(&bob, &alice).unwrap();
    demo.settle(&bob, &alice).unwrap();
    let alice_margin: Margin = read(&demo.svm, alice.margin);
    assert_eq!(alice_margin.size, 1);
    assert_eq!(alice_margin.last_settled_seq, 1);
    assert_eq!(alice_margin.cost_basis, i128::from(jan));
    assert_eq!(alice_margin.realised_pnl, 29_946_197);
    assert_eq!(alice_margin.collateral, 1_029_946_197);
    assert_eq!((alice_margin.bid_reserve, alice_margin.ask_reserve), (0, 0));

    // Exercise the first print on the short and the IOC boundary, then replay
    // from the same state with the short untouched through the second print.
    let before_short_settlement = demo.svm.clone();
    demo.settle(&alice, &bob).unwrap();
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    assert_eq!(bob_margin.size, -1);
    assert_eq!(bob_margin.cost_basis, -i128::from(jan));
    assert_eq!(bob_margin.realised_pnl, -29_946_197);
    assert_eq!(bob_margin.collateral, 970_053_803);
    assert_eq!((bob_margin.bid_reserve, bob_margin.ask_reserve), (0, 0));
    demo.place(&alice, Side::Buy, 150, 1).unwrap();
    assert_error(demo.place(&bob, Side::Sell, 150, 1), "WouldCross");
    demo.set_time(1_119);
    assert_error(
        demo.take(&bob, &alice, Side::Sell, 150, 1, 4),
        "PostOnlyWindow",
    );
    demo.set_time(1_120);
    demo.take(&bob, &alice, Side::Sell, 150, 1, 4).unwrap();
    demo.svm = before_short_settlement;
    println!("January DCX 149.946197: long +29.946197 USDC, short -29.946197 USDC");

    demo.set_time(1_120);
    demo.place(&alice, Side::Buy, 150, 1).unwrap();
    second
        .post(&mut demo, &alice, alice_bond, feb + UNIT)
        .unwrap();
    second.challenge(&mut demo, &bob, bob_bond).unwrap();
    assert_eq!(balance(&demo.svm, second.bond_vault), 2 * BOND);
    assert_error(second.challenge(&mut demo, &bob, bob_bond), "WrongStatus");
    assert_error(second.finalise(&mut demo, &bob, bob_bond), "WrongStatus");
    assert_error(second.resolve(&mut demo, &bob, feb), "ConstraintHasOne");
    assert_error(
        second.resolve(&mut demo, &alice, 79 * UNIT),
        "ValueOutOfRange",
    );

    // Finalise before the original deadline when the admin upholds the assertion.
    let unresolved_dispute = demo.svm.clone();
    second.resolve(&mut demo, &alice, feb + UNIT).unwrap();
    second.finalise(&mut demo, &bob, alice_bond).unwrap();
    assert_eq!(balance(&demo.svm, alice_bond), 2 * BOND);
    assert_eq!(balance(&demo.svm, bob_bond), 0);
    let upheld: Book = read(&demo.svm, demo.book);
    assert_eq!(upheld.mark, feb + UNIT);
    demo.svm = unresolved_dispute;

    demo.set_time(1_200);
    assert_error(second.finalise(&mut demo, &bob, bob_bond), "WrongStatus");
    second.resolve(&mut demo, &alice, feb).unwrap();
    assert_eq!(balance(&demo.svm, second.bond_vault), 2 * BOND);
    assert_error(
        second.finalise(&mut demo, &alice, alice_bond),
        "WrongWinner",
    );

    let failure = second.finalise(&mut demo, &alice, frozen).unwrap_err();
    assert!(failure
        .meta
        .logs
        .iter()
        .any(|log| log.contains("Instruction: OnPrint")));
    assert!(failure
        .meta
        .logs
        .iter()
        .any(|log| log.contains("Account is frozen")));
    let book: Book = read(&demo.svm, demo.book);
    let assertion: Assertion = read(&demo.svm, second.assertion);
    assert_eq!(
        (book.print_seq, book.mark, book.post_only_until),
        (1, jan, 1_120)
    );
    assert_eq!(book.orders.len(), 1);
    assert_eq!(assertion.status, AssertionStatus::Resolved);
    assert_eq!(balance(&demo.svm, second.bond_vault), 2 * BOND);

    second.finalise(&mut demo, &alice, bob_bond).unwrap();
    assert_error(second.finalise(&mut demo, &alice, bob_bond), "WrongStatus");
    let assertion: Assertion = read(&demo.svm, second.assertion);
    let book: Book = read(&demo.svm, demo.book);
    assert_eq!(assertion.status, AssertionStatus::Finalised);
    assert_eq!(
        (assertion.asserted_value, assertion.final_value),
        (feb + UNIT, feb)
    );
    assert_eq!(
        (book.print_seq, book.mark, book.post_only_until),
        (2, feb, 1_260)
    );
    assert_eq!(book.open_interest, 1);
    assert!(book.orders.is_empty());
    assert_eq!(balance(&demo.svm, second.bond_vault), 0);
    assert_eq!(balance(&demo.svm, alice_bond), 0);
    assert_eq!(balance(&demo.svm, bob_bond), 2 * BOND);

    // Withdrawal and order placement each settle before using collateral.
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    assert_eq!(bob_margin.last_settled_seq, 0);
    demo.move_collateral(&alice, clearing::instruction::Withdraw { amount: UNIT })
        .unwrap();
    demo.place(&bob, Side::Sell, 152, 1).unwrap();
    demo.settle(&alice, &bob).unwrap();
    let alice_margin: Margin = read(&demo.svm, alice.margin);
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    assert_eq!(
        (alice_margin.last_settled_seq, bob_margin.last_settled_seq),
        (2, 2)
    );
    assert_eq!((alice_margin.size, bob_margin.size), (1, -1));
    assert_eq!(
        (alice_margin.cost_basis, bob_margin.cost_basis),
        (i128::from(feb), -i128::from(feb))
    );
    assert_eq!(
        (alice_margin.realised_pnl, bob_margin.realised_pnl),
        (29_154_611, -29_154_611)
    );
    assert_eq!(
        (alice_margin.collateral, bob_margin.collateral),
        (1_028_154_611, 970_845_389)
    );
    assert_eq!(
        (alice_margin.bid_reserve, bob_margin.ask_reserve),
        (0, 8_000_000)
    );
    assert_eq!(balance(&demo.svm, alice.tokens), UNIT);
    assert_eq!(
        alice_margin.collateral + bob_margin.collateral,
        balance(&demo.svm, demo.vault)
    );
    demo.order(&bob, clearing::instruction::CancelOrder { order_id: 5 })
        .unwrap();
    let bob_margin: Margin = read(&demo.svm, bob.margin);
    assert_eq!(bob_margin.ask_reserve, 0);
    println!("February DCX 149.154611: cumulative long +29.154611 USDC, short -29.154611 USDC");
    println!("Escrow paid once: Alice 0 USDC, Bob 10,000 USDC, both bond vaults empty");
}
