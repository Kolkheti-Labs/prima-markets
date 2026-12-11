use anchor_lang::prelude::*;
use anchor_spl::token::{self, InitializeAccount3, Mint, Token, TokenAccount, TransferChecked};
use clearing::Book;
use venue::Market;

declare_id!("9r16VwpVKGV52uZhgVtLNueRjhBbGJYL658k2zFtxxaw");

const QUOTE_DECIMALS: u8 = 6;
pub const BOND: u64 = 5_000_000_000;
const CHALLENGE_SECS: i64 = 60;

#[program]
pub mod truth {
    use super::*;

    pub fn assert_print(ctx: Context<AssertPrint>, seq: u64, value: u64) -> Result<()> {
        require!(
            ctx.accounts.book.print_seq.checked_add(1) == Some(seq),
            TruthError::WrongPrintSequence
        );
        validate_value(&ctx.accounts.market, value)?;
        let posted_at = Clock::get()?.unix_timestamp;
        let challenge_until = posted_at
            .checked_add(CHALLENGE_SECS)
            .ok_or(TruthError::Arithmetic)?;
        let assertion = &mut ctx.accounts.assertion;
        assertion.set_inner(Assertion {
            market: ctx.accounts.market.key(),
            seq,
            asserted_value: value,
            final_value: 0,
            asserter: ctx.accounts.asserter.key(),
            challenger: Pubkey::default(),
            challenge_until,
            finalised_at: 0,
            status: AssertionStatus::Pending,
        });

        token::initialize_account3(CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            InitializeAccount3 {
                account: ctx.accounts.bond_vault.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                authority: assertion.to_account_info(),
            },
        ))?;
        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.asserter_tokens.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.bond_vault.to_account_info(),
                    authority: ctx.accounts.asserter.to_account_info(),
                },
            ),
            BOND,
            QUOTE_DECIMALS,
        )?;
        emit!(PrintAsserted {
            assertion: assertion.key(),
            value,
            challenge_until,
        });
        Ok(())
    }

    pub fn challenge(ctx: Context<Challenge>) -> Result<()> {
        let assertion = &mut ctx.accounts.assertion;
        require!(
            assertion.status == AssertionStatus::Pending,
            TruthError::WrongStatus
        );
        require!(
            Clock::get()?.unix_timestamp < assertion.challenge_until,
            TruthError::ChallengeWindowClosed
        );
        require_keys_neq!(
            ctx.accounts.challenger.key(),
            assertion.asserter,
            TruthError::SelfChallenge
        );
        token::transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.challenger_tokens.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.bond_vault.to_account_info(),
                    authority: ctx.accounts.challenger.to_account_info(),
                },
            ),
            BOND,
            QUOTE_DECIMALS,
        )?;
        assertion.challenger = ctx.accounts.challenger.key();
        assertion.status = AssertionStatus::Disputed;
        emit!(PrintChallenged {
            assertion: assertion.key(),
            challenger: assertion.challenger,
        });
        Ok(())
    }

    pub fn resolve(ctx: Context<Resolve>, correct_value: u64) -> Result<()> {
        let assertion = &mut ctx.accounts.assertion;
        require!(
            assertion.status == AssertionStatus::Disputed,
            TruthError::WrongStatus
        );
        validate_value(&ctx.accounts.market, correct_value)?;
        assertion.final_value = correct_value;
        assertion.status = AssertionStatus::Resolved;
        emit!(PrintResolved {
            assertion: assertion.key(),
            value: correct_value,
        });
        Ok(())
    }

    pub fn finalise(ctx: Context<Finalise>) -> Result<()> {
        let assertion = &mut ctx.accounts.assertion;
        let now = Clock::get()?.unix_timestamp;
        let (value, winner, payout) = match assertion.status {
            AssertionStatus::Pending => {
                require!(
                    now >= assertion.challenge_until,
                    TruthError::ChallengeWindowOpen
                );
                (assertion.asserted_value, assertion.asserter, BOND)
            }
            AssertionStatus::Resolved => {
                let winner = if assertion.final_value == assertion.asserted_value {
                    assertion.asserter
                } else {
                    assertion.challenger
                };
                (assertion.final_value, winner, 2 * BOND)
            }
            AssertionStatus::Disputed | AssertionStatus::Finalised => {
                return err!(TruthError::WrongStatus);
            }
        };
        require_keys_eq!(
            ctx.accounts.winner_tokens.owner,
            winner,
            TruthError::WrongWinner
        );

        let market = ctx.accounts.market.key();
        let seq_bytes = assertion.seq.to_le_bytes();
        let bump = [ctx.bumps.assertion];
        let assertion_seeds: &[&[u8]] = &[b"assertion", market.as_ref(), &seq_bytes, &bump];
        let signers = &[assertion_seeds];
        clearing::cpi::on_print(
            CpiContext::new_with_signer(
                ctx.accounts.clearing_program.to_account_info(),
                clearing::cpi::accounts::OnPrint {
                    market: ctx.accounts.market.to_account_info(),
                    book: ctx.accounts.book.to_account_info(),
                    assertion: assertion.to_account_info(),
                },
                signers,
            ),
            assertion.seq,
            value,
        )?;
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.bond_vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.winner_tokens.to_account_info(),
                    authority: assertion.to_account_info(),
                },
                signers,
            ),
            payout,
            QUOTE_DECIMALS,
        )?;
        assertion.final_value = value;
        assertion.finalised_at = now;
        assertion.status = AssertionStatus::Finalised;
        emit!(PrintFinalised {
            market,
            seq: assertion.seq,
            value,
            winner,
            payout,
        });
        Ok(())
    }
}

fn validate_value(market: &Market, value: u64) -> Result<()> {
    require!(
        (market.min_price..=market.max_price).contains(&value),
        TruthError::ValueOutOfRange
    );
    Ok(())
}

#[derive(Accounts)]
#[instruction(seq: u64)]
pub struct AssertPrint<'info> {
    #[account(mut)]
    pub asserter: Signer<'info>,
    #[account(has_one = mint)]
    pub market: Account<'info, Market>,
    #[account(
        seeds = [b"book", market.key().as_ref()], bump,
        seeds::program = clearing::ID, has_one = market
    )]
    pub book: Account<'info, Book>,
    pub mint: Account<'info, Mint>,
    #[account(
        init, payer = asserter, space = 8 + Assertion::INIT_SPACE,
        seeds = [b"assertion", market.key().as_ref(), &seq.to_le_bytes()], bump
    )]
    pub assertion: Account<'info, Assertion>,
    #[account(mut, token::mint = mint, token::authority = asserter)]
    pub asserter_tokens: Account<'info, TokenAccount>,
    /// CHECK: Allocated to SPL Token and initialised by the handler.
    #[account(
        init, payer = asserter, seeds = [b"bond", assertion.key().as_ref()], bump,
        space = TokenAccount::LEN, owner = token_program.key()
    )]
    pub bond_vault: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Challenge<'info> {
    pub challenger: Signer<'info>,
    #[account(has_one = mint)]
    pub market: Account<'info, Market>,
    pub mint: Account<'info, Mint>,
    #[account(
        mut, has_one = market,
        seeds = [b"assertion", market.key().as_ref(), &assertion.seq.to_le_bytes()], bump
    )]
    pub assertion: Account<'info, Assertion>,
    #[account(mut, token::mint = mint, token::authority = challenger)]
    pub challenger_tokens: Account<'info, TokenAccount>,
    #[account(
        mut, seeds = [b"bond", assertion.key().as_ref()], bump,
        token::mint = mint, token::authority = assertion
    )]
    pub bond_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Resolve<'info> {
    pub admin: Signer<'info>,
    #[account(has_one = admin)]
    pub market: Account<'info, Market>,
    #[account(
        mut, has_one = market,
        seeds = [b"assertion", market.key().as_ref(), &assertion.seq.to_le_bytes()], bump
    )]
    pub assertion: Account<'info, Assertion>,
}

#[derive(Accounts)]
pub struct Finalise<'info> {
    #[account(has_one = mint)]
    pub market: Account<'info, Market>,
    pub mint: Account<'info, Mint>,
    // Clearing validates the canonical PDA again at the CPI boundary.
    #[account(
        mut, seeds = [b"book", market.key().as_ref()], bump,
        seeds::program = clearing::ID, has_one = market
    )]
    pub book: Account<'info, Book>,
    #[account(
        mut, has_one = market,
        seeds = [b"assertion", market.key().as_ref(), &assertion.seq.to_le_bytes()], bump
    )]
    pub assertion: Account<'info, Assertion>,
    #[account(
        mut, seeds = [b"bond", assertion.key().as_ref()], bump,
        token::mint = mint, token::authority = assertion
    )]
    pub bond_vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub winner_tokens: Account<'info, TokenAccount>,
    pub clearing_program: Program<'info, clearing::program::Clearing>,
    pub token_program: Program<'info, Token>,
}

#[account]
#[derive(InitSpace)]
pub struct Assertion {
    pub market: Pubkey,
    pub seq: u64,
    pub asserted_value: u64,
    pub final_value: u64,
    pub asserter: Pubkey,
    pub challenger: Pubkey,
    pub challenge_until: i64,
    pub finalised_at: i64,
    pub status: AssertionStatus,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub enum AssertionStatus {
    Pending,
    Disputed,
    Resolved,
    Finalised,
}

#[event]
pub struct PrintAsserted {
    pub assertion: Pubkey,
    pub value: u64,
    pub challenge_until: i64,
}

#[event]
pub struct PrintChallenged {
    pub assertion: Pubkey,
    pub challenger: Pubkey,
}

#[event]
pub struct PrintResolved {
    pub assertion: Pubkey,
    pub value: u64,
}

#[event]
pub struct PrintFinalised {
    pub market: Pubkey,
    pub seq: u64,
    pub value: u64,
    pub winner: Pubkey,
    pub payout: u64,
}

#[error_code]
pub enum TruthError {
    #[msg("Print sequence is not the next sequence")]
    WrongPrintSequence,
    #[msg("Print value is outside the market range")]
    ValueOutOfRange,
    #[msg("Arithmetic overflow")]
    Arithmetic,
    #[msg("Assertion status does not allow this action")]
    WrongStatus,
    #[msg("The challenge window has closed")]
    ChallengeWindowClosed,
    #[msg("The challenge window is still open")]
    ChallengeWindowOpen,
    #[msg("An asserter cannot challenge their own assertion")]
    SelfChallenge,
    #[msg("Payout token account does not belong to the bond winner")]
    WrongWinner,
}
