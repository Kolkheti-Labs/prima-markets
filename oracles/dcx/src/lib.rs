//! Exact DCX calculation over normalized economic observations.

mod calculation;
mod types;

pub use calculation::calculate;
pub use types::{
    CalculationError, Inputs, Observation, BILLIONS_USD_SAAR, MILLIONS_USD, MILLION_KILOWATTHOURS,
    PRICE_SCALE, THOUSAND_MEGAWATTHOURS,
};
