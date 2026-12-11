use anchor_lang::prelude::*;
use venue::Market;

use crate::ClearingError;

pub const BOOK_CAPACITY: usize = 32;

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Buy,
    Sell,
}

impl Side {
    pub(crate) fn crosses(self, limit: u64, resting_price: u64) -> bool {
        match self {
            Self::Buy => limit >= resting_price,
            Self::Sell => limit <= resting_price,
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy)]
pub struct Order {
    pub id: u64,
    pub owner: Pubkey,
    pub side: Side,
    pub price: u64,
    pub size: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Book {
    pub market: Pubkey,
    pub mark: u64,
    pub print_seq: u64,
    pub post_only_until: i64,
    /// Total long units. Total short units have equal magnitude.
    pub open_interest: u64,
    pub next_order_id: u64,
    #[max_len(BOOK_CAPACITY)]
    pub orders: Vec<Order>,
}

impl Book {
    pub(crate) fn best_opposite(&self, side: Side) -> Option<usize> {
        self.orders
            .iter()
            .enumerate()
            .filter(|(_, order)| order.side != side)
            .min_by_key(|(_, order)| {
                let price_priority = match side {
                    Side::Buy => order.price,
                    Side::Sell => u64::MAX - order.price,
                };
                (price_priority, order.id)
            })
            .map(|(index, _)| index)
    }
}

#[account]
#[derive(Default, InitSpace)]
pub struct Margin {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub collateral: u64,
    pub size: i64,
    /// Signed quote cost of the position, rebased at each settled print.
    pub cost_basis: i128,
    pub realised_pnl: i128,
    pub last_settled_seq: u64,
    /// Worst-case loss from any subset of bids filling at the lower price bound.
    pub bid_reserve: i128,
    /// Worst-case loss from any subset of asks filling at the upper price bound.
    pub ask_reserve: i128,
}

impl Margin {
    pub(crate) fn settle(&mut self, book: &Book) -> Result<Option<i128>> {
        if self.last_settled_seq == book.print_seq {
            return Ok(None);
        }

        let cost_basis = i128::from(self.size) * i128::from(book.mark);
        let pnl = cost_basis
            .checked_sub(self.cost_basis)
            .ok_or(ClearingError::Arithmetic)?;
        self.realise_pnl(pnl)?;
        self.cost_basis = cost_basis;
        self.last_settled_seq = book.print_seq;
        self.bid_reserve = 0;
        self.ask_reserve = 0;
        Ok(Some(pnl))
    }

    fn realise_pnl(&mut self, pnl: i128) -> Result<()> {
        let collateral = i128::from(self.collateral)
            .checked_add(pnl)
            .ok_or(ClearingError::Arithmetic)?;
        self.collateral =
            u64::try_from(collateral).map_err(|_| ClearingError::InsufficientCollateral)?;
        self.realised_pnl = self
            .realised_pnl
            .checked_add(pnl)
            .ok_or(ClearingError::Arithmetic)?;
        Ok(())
    }

    pub(crate) fn long_size(&self) -> u128 {
        self.size.max(0) as u128
    }

    pub(crate) fn check_collateral(&self, market: &Market) -> Result<()> {
        for (price, reserve) in [
            (market.min_price, self.bid_reserve),
            (market.max_price, self.ask_reserve),
        ] {
            // Equity is linear in price for each possible set of fills. At the
            // lower bound only bids can cost equity, and at the upper only asks can.
            let equity = (i128::from(self.size) * i128::from(price))
                .checked_sub(self.cost_basis)
                .and_then(|pnl| pnl.checked_add(i128::from(self.collateral)))
                .ok_or(ClearingError::Arithmetic)?;
            require!(equity >= reserve, ClearingError::InsufficientCollateral);
        }
        Ok(())
    }

    pub(crate) fn apply_fill(&mut self, side: Side, size: u64, price: u64) -> Result<()> {
        let size = i64::try_from(size).map_err(|_| ClearingError::Arithmetic)?;
        let delta = match side {
            Side::Buy => size,
            Side::Sell => -size,
        };
        self.size = self
            .size
            .checked_add(delta)
            .ok_or(ClearingError::Arithmetic)?;
        self.cost_basis = self
            .cost_basis
            .checked_add(i128::from(delta) * i128::from(price))
            .ok_or(ClearingError::Arithmetic)?;

        if self.size == 0 {
            let pnl = self
                .cost_basis
                .checked_neg()
                .ok_or(ClearingError::Arithmetic)?;
            self.realise_pnl(pnl)?;
            self.cost_basis = 0;
        }
        Ok(())
    }

    pub(crate) fn adjust_order_reserve(
        &mut self,
        order: &Order,
        size_delta: i128,
        market: &Market,
    ) -> Result<()> {
        let (reserve, loss_per_unit) = match order.side {
            Side::Buy => (&mut self.bid_reserve, order.price - market.min_price),
            Side::Sell => (&mut self.ask_reserve, market.max_price - order.price),
        };
        let adjusted = i128::from(loss_per_unit)
            .checked_mul(size_delta)
            .and_then(|delta| reserve.checked_add(delta))
            .ok_or(ClearingError::Arithmetic)?;
        require!(adjusted >= 0, ClearingError::Arithmetic);
        *reserve = adjusted;
        Ok(())
    }
}
