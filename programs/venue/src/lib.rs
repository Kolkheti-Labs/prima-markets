use anchor_lang::prelude::*;

declare_id!("6eFXNSjT6uD9Rdgcyvgd1fXWdsD9oHLJhVxR3z9SizBH");

#[program]
pub mod venue {
    use super::*;

    pub fn create_market(
        ctx: Context<CreateMarket>,
        run_id: u64,
        params: MarketParams,
    ) -> Result<()> {
        require!(
            params.min_price > 0
                && params.min_price <= params.initial_price
                && params.initial_price <= params.max_price
                && params.max_open_interest > 0,
            VenueError::InvalidMarketParams
        );

        ctx.accounts.market.set_inner(Market {
            admin: ctx.accounts.admin.key(),
            mint: params.mint,
            run_id,
            min_price: params.min_price,
            max_price: params.max_price,
            initial_price: params.initial_price,
            max_open_interest: params.max_open_interest,
        });
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize)]
pub struct MarketParams {
    pub mint: Pubkey,
    pub min_price: u64,
    pub max_price: u64,
    pub initial_price: u64,
    pub max_open_interest: u64,
}

#[derive(Accounts)]
#[instruction(run_id: u64)]
pub struct CreateMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + Market::INIT_SPACE,
        seeds = [b"market", admin.key().as_ref(), &run_id.to_le_bytes()],
        bump
    )]
    pub market: Account<'info, Market>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub run_id: u64,
    pub min_price: u64,
    pub max_price: u64,
    pub initial_price: u64,
    pub max_open_interest: u64,
}

#[error_code]
pub enum VenueError {
    #[msg("Invalid market price range or open interest cap")]
    InvalidMarketParams,
}
