use anchor_lang::prelude::*;
use anchor_spl::token::{self, InitializeAccount3, Mint, Token, TokenAccount, TransferChecked};
use venue::Market;

mod state;
pub use state::{Book, Margin, Order, Side, BOOK_CAPACITY};

declare_id!("PC3gAwrkeMUhQh546zhg9N6u8oMm7q4s3MNhhadASDe");

const QUOTE_DECIMALS: u8 = 6;
const POST_ONLY_SECS: i64 = 60;
const TRUTH_PROGRAM_ID: Pubkey = pubkey!("DtE92GnoWZoCywkvTLqZn6jT41hVauLyrN3dKaXRF7CX");

#[program]
pub mod clearing {
    use super::*;

    pub fn initialize_book(ctx: Context<InitializeBook>) -> Result<()> {
        ctx.accounts.book.set_inner(Book {
            market: ctx.accounts.market.key(),
            mark: ctx.accounts.market.initial_price,
            print_seq: 0,
            post_only_until: i64::MIN,
            open_interest: 0,
            next_order_id: 1,
            orders: Vec::new(),
        });
        token::initialize_account3(CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            InitializeAccount3 {
                account: ctx.accounts.vault.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                authority: ctx.accounts.book.to_account_info(),
            },
        ))
    }

    pub fn initialize_margin(ctx: Context<InitializeMargin>) -> Result<()> {
        ctx.accounts.margin.set_inner(Margin {
            owner: ctx.accounts.owner.key(),
            market: ctx.accounts.market.key(),
            last_settled_seq: ctx.accounts.book.print_seq,
            ..Margin::default()
        });
        Ok(())
    }

    pub fn on_print(ctx: Context<OnPrint>, seq: u64, value: u64) -> Result<()> {
        let market = &ctx.accounts.market;
        let book = &mut ctx.accounts.book;
        require!(
            book.print_seq.checked_add(1) == Some(seq),
            ClearingError::WrongPrintSequence
        );
        require!(
            (market.min_price..=market.max_price).contains(&value),
            ClearingError::PriceOutOfRange
        );
        book.post_only_until = Clock::get()?
            .unix_timestamp
            .checked_add(POST_ONLY_SECS)
            .ok_or(ClearingError::Arithmetic)?;
        book.print_seq = seq;
        book.mark = value;
        book.orders.clear();
        Ok(())
    }

    pub fn settle_position(ctx: Context<SettlePosition>) -> Result<()> {
        settle_margin(&mut ctx.accounts.margin, &ctx.accounts.book)
    }

    pub fn deposit(ctx: Context<MoveCollateral>, amount: u64) -> Result<()> {
        require_gt!(amount, 0, ClearingError::InvalidAmount);
        settle_margin(&mut ctx.accounts.margin, &ctx.accounts.book)?;
        ctx.accounts.margin.collateral = ctx
            .accounts
            .margin
            .collateral
            .checked_add(amount)
            .ok_or(ClearingError::Arithmetic)?;
        let accounts = TransferChecked {
            from: ctx.accounts.trader_tokens.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.vault.to_account_info(),
            authority: ctx.accounts.owner.to_account_info(),
        };
        token::transfer_checked(
            CpiContext::new(ctx.accounts.token_program.to_account_info(), accounts),
            amount,
            QUOTE_DECIMALS,
        )
    }

    pub fn withdraw(ctx: Context<MoveCollateral>, amount: u64) -> Result<()> {
        require_gt!(amount, 0, ClearingError::InvalidAmount);
        let margin = &mut ctx.accounts.margin;
        settle_margin(margin, &ctx.accounts.book)?;
        margin.collateral = margin
            .collateral
            .checked_sub(amount)
            .ok_or(ClearingError::InsufficientCollateral)?;
        margin.check_collateral(&ctx.accounts.market)?;

        let market = ctx.accounts.market.key();
        let bump = [ctx.bumps.book];
        let book_seeds: &[&[u8]] = &[b"book", market.as_ref(), &bump];
        let signers = &[book_seeds];
        let accounts = TransferChecked {
            from: ctx.accounts.vault.to_account_info(),
            mint: ctx.accounts.mint.to_account_info(),
            to: ctx.accounts.trader_tokens.to_account_info(),
            authority: ctx.accounts.book.to_account_info(),
        };
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                accounts,
                signers,
            ),
            amount,
            QUOTE_DECIMALS,
        )
    }

    pub fn place_limit(ctx: Context<ManageOrder>, side: Side, price: u64, size: u64) -> Result<()> {
        let market = &ctx.accounts.market;
        validate_order(market, price, size)?;
        let zero_reserve_price = match side {
            Side::Buy => market.min_price,
            Side::Sell => market.max_price,
        };
        require_neq!(price, zero_reserve_price, ClearingError::ZeroOrderReserve);
        let book = &mut ctx.accounts.book;
        require!(
            !book
                .best_opposite(side)
                .is_some_and(|index| side.crosses(price, book.orders[index].price)),
            ClearingError::WouldCross
        );
        require!(book.orders.len() < BOOK_CAPACITY, ClearingError::BookFull);

        let order = Order {
            id: book.next_order_id,
            owner: ctx.accounts.owner.key(),
            side,
            price,
            size,
        };
        let margin = &mut ctx.accounts.margin;
        settle_margin(margin, book)?;
        margin.adjust_order_reserve(&order, i128::from(size), market)?;
        margin.check_collateral(market)?;
        book.next_order_id = book
            .next_order_id
            .checked_add(1)
            .ok_or(ClearingError::Arithmetic)?;
        book.orders.push(order);
        emit!(OrderPlaced {
            market: market.key(),
            order_id: order.id,
            owner: order.owner,
            side,
            price,
            size,
        });
        Ok(())
    }

    pub fn cancel_order(ctx: Context<ManageOrder>, order_id: u64) -> Result<()> {
        let book = &mut ctx.accounts.book;
        let index = book
            .orders
            .iter()
            .position(|order| order.id == order_id)
            .ok_or(ClearingError::OrderNotFound)?;
        let order = book.orders[index];
        require_keys_eq!(
            order.owner,
            ctx.accounts.owner.key(),
            ClearingError::WrongMaker
        );
        settle_margin(&mut ctx.accounts.margin, book)?;
        ctx.accounts.margin.adjust_order_reserve(
            &order,
            -i128::from(order.size),
            &ctx.accounts.market,
        )?;
        book.orders.swap_remove(index);
        emit!(OrderCancelled {
            market: ctx.accounts.market.key(),
            order_id
        });
        Ok(())
    }

    pub fn take_order(
        ctx: Context<TakeOrder>,
        side: Side,
        limit_price: u64,
        size: u64,
        expected_order_id: u64,
    ) -> Result<()> {
        let market = &ctx.accounts.market;
        validate_order(market, limit_price, size)?;
        let book = &mut ctx.accounts.book;
        require!(
            Clock::get()?.unix_timestamp >= book.post_only_until,
            ClearingError::PostOnlyWindow
        );
        let index = book.best_opposite(side).ok_or(ClearingError::NoMatch)?;
        let order = book.orders[index];
        require!(order.id == expected_order_id, ClearingError::OrderChanged);
        require!(
            side.crosses(limit_price, order.price),
            ClearingError::NoMatch
        );
        require_keys_eq!(
            order.owner,
            ctx.accounts.maker.owner,
            ClearingError::WrongMaker
        );
        require_keys_neq!(
            order.owner,
            ctx.accounts.owner.key(),
            ClearingError::SelfTrade
        );

        let filled = size.min(order.size);
        let maker = &mut ctx.accounts.maker;
        let taker = &mut ctx.accounts.taker;
        settle_margin(maker, book)?;
        settle_margin(taker, book)?;
        let previous_longs = maker.long_size() + taker.long_size();
        maker.adjust_order_reserve(&order, -i128::from(filled), market)?;
        maker.apply_fill(order.side, filled, order.price)?;
        taker.apply_fill(side, filled, order.price)?;
        maker.check_collateral(market)?;
        taker.check_collateral(market)?;

        let open_interest = u128::from(book.open_interest)
            .checked_add(maker.long_size() + taker.long_size())
            .and_then(|total| total.checked_sub(previous_longs))
            .ok_or(ClearingError::Arithmetic)?;
        require!(
            open_interest <= u128::from(market.max_open_interest),
            ClearingError::OpenInterestCap
        );
        book.open_interest = open_interest as u64;
        if filled == order.size {
            book.orders.swap_remove(index);
        } else {
            book.orders[index].size -= filled;
        }
        emit!(Fill {
            market: market.key(),
            order_id: order.id,
            maker: order.owner,
            taker: ctx.accounts.owner.key(),
            taker_side: side,
            price: order.price,
            size: filled,
        });
        Ok(())
    }
}

fn settle_margin(margin: &mut Margin, book: &Book) -> Result<()> {
    if let Some(pnl) = margin.settle(book)? {
        emit!(PositionSettled {
            market: book.market,
            owner: margin.owner,
            seq: book.print_seq,
            pnl,
        });
    }
    Ok(())
}

fn validate_order(market: &Market, price: u64, size: u64) -> Result<()> {
    require!(
        size > 0 && i64::try_from(size).is_ok(),
        ClearingError::InvalidAmount
    );
    require!(
        (market.min_price..=market.max_price).contains(&price),
        ClearingError::PriceOutOfRange
    );
    Ok(())
}

#[derive(Accounts)]
pub struct InitializeBook<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(has_one = admin, has_one = mint)]
    pub market: Account<'info, Market>,
    #[account(constraint = mint.decimals == QUOTE_DECIMALS @ ClearingError::WrongDecimals)]
    pub mint: Account<'info, Mint>,
    #[account(
        init, payer = admin, space = 8 + Book::INIT_SPACE,
        seeds = [b"book", market.key().as_ref()], bump
    )]
    pub book: Account<'info, Book>,
    /// CHECK: Anchor allocates the vault PDA for SPL Token and the handler initializes it.
    #[account(
        init, payer = admin, seeds = [b"vault", market.key().as_ref()], bump,
        space = TokenAccount::LEN, owner = token_program.key()
    )]
    pub vault: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitializeMargin<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    pub market: Account<'info, Market>,
    #[account(seeds = [b"book", market.key().as_ref()], bump, has_one = market)]
    pub book: Account<'info, Book>,
    #[account(
        init, payer = owner, space = 8 + Margin::INIT_SPACE,
        seeds = [b"margin", market.key().as_ref(), owner.key().as_ref()], bump
    )]
    pub margin: Account<'info, Margin>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(seq: u64)]
pub struct OnPrint<'info> {
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"book", market.key().as_ref()], bump, has_one = market)]
    pub book: Account<'info, Book>,
    #[account(
        seeds = [b"assertion", market.key().as_ref(), &seq.to_le_bytes()], bump,
        seeds::program = TRUTH_PROGRAM_ID
    )]
    pub assertion: Signer<'info>,
}

#[derive(Accounts)]
pub struct SettlePosition<'info> {
    pub market: Account<'info, Market>,
    #[account(seeds = [b"book", market.key().as_ref()], bump, has_one = market)]
    pub book: Account<'info, Book>,
    #[account(
        mut, seeds = [b"margin", market.key().as_ref(), margin.owner.as_ref()], bump,
        has_one = market
    )]
    pub margin: Account<'info, Margin>,
}

#[derive(Accounts)]
pub struct MoveCollateral<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = mint)]
    pub market: Account<'info, Market>,
    pub mint: Account<'info, Mint>,
    #[account(seeds = [b"book", market.key().as_ref()], bump, has_one = market)]
    pub book: Account<'info, Book>,
    #[account(
        mut, seeds = [b"margin", market.key().as_ref(), owner.key().as_ref()], bump,
        has_one = market, has_one = owner
    )]
    pub margin: Account<'info, Margin>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub trader_tokens: Account<'info, TokenAccount>,
    #[account(
        mut, seeds = [b"vault", market.key().as_ref()], bump,
        token::mint = mint, token::authority = book
    )]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ManageOrder<'info> {
    pub owner: Signer<'info>,
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"book", market.key().as_ref()], bump, has_one = market)]
    pub book: Account<'info, Book>,
    #[account(
        mut, seeds = [b"margin", market.key().as_ref(), owner.key().as_ref()], bump,
        has_one = market, has_one = owner
    )]
    pub margin: Account<'info, Margin>,
}

#[derive(Accounts)]
pub struct TakeOrder<'info> {
    pub owner: Signer<'info>,
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"book", market.key().as_ref()], bump, has_one = market)]
    pub book: Account<'info, Book>,
    #[account(
        mut, seeds = [b"margin", market.key().as_ref(), maker.owner.as_ref()], bump,
        has_one = market
    )]
    pub maker: Account<'info, Margin>,
    #[account(
        mut, seeds = [b"margin", market.key().as_ref(), owner.key().as_ref()], bump,
        has_one = market, constraint = taker.owner == owner.key()
    )]
    pub taker: Account<'info, Margin>,
}

#[event]
pub struct OrderPlaced {
    pub market: Pubkey,
    pub order_id: u64,
    pub owner: Pubkey,
    pub side: Side,
    pub price: u64,
    pub size: u64,
}

#[event]
pub struct OrderCancelled {
    pub market: Pubkey,
    pub order_id: u64,
}

#[event]
pub struct Fill {
    pub market: Pubkey,
    pub order_id: u64,
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub taker_side: Side,
    pub price: u64,
    pub size: u64,
}

#[event]
pub struct PositionSettled {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub seq: u64,
    pub pnl: i128,
}

#[error_code]
pub enum ClearingError {
    #[msg("Collateral mint must have six decimals")]
    WrongDecimals,
    #[msg("Amount is zero or outside the supported range")]
    InvalidAmount,
    #[msg("Price is outside the market range")]
    PriceOutOfRange,
    #[msg("Arithmetic overflow")]
    Arithmetic,
    #[msg("Insufficient collateral for the position and open orders")]
    InsufficientCollateral,
    #[msg("Limit order would cross the book")]
    WouldCross,
    #[msg("Order book is full")]
    BookFull,
    #[msg("Order does not exist")]
    OrderNotFound,
    #[msg("Maker margin or order owner does not match")]
    WrongMaker,
    #[msg("No resting order matches the limit")]
    NoMatch,
    #[msg("The best resting order has changed")]
    OrderChanged,
    #[msg("Self-trading is disabled")]
    SelfTrade,
    #[msg("Trade exceeds the market open interest cap")]
    OpenInterestCap,
    #[msg("Print sequence is not the next sequence")]
    WrongPrintSequence,
    #[msg("Only non-crossing limits can be placed during the post-print window")]
    PostOnlyWindow,
    #[msg("Resting bids must be above the minimum and resting asks below the maximum")]
    ZeroOrderReserve,
}
