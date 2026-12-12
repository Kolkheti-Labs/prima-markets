use std::{collections::BTreeMap, fmt};

pub const PRICE_SCALE: u64 = 1_000_000;
pub const BILLIONS_USD_SAAR: &str = "billions of USD, seasonally adjusted annual rate";
pub const MILLIONS_USD: &str = "millions of USD";
pub const MILLION_KILOWATTHOURS: &str = "million kilowatthours";
pub const THOUSAND_MEGAWATTHOURS: &str = "thousand megawatthours";

#[derive(Clone, Copy, Debug)]
pub struct Observation<'a, T> {
    pub value: T,
    pub unit: &'a str,
}

/// Observations for one reporting period. Capex is selected for the prior calendar year.
/// Decimal values use base-10 text and capex terms retain the filing adjustments' signs.
#[derive(Clone, Debug)]
pub struct Inputs<'a> {
    pub construction: Observation<'a, &'a str>,
    pub capex: Observation<'a, BTreeMap<&'a str, &'a [i128]>>,
    pub electricity: BTreeMap<&'a str, Observation<'a, &'a str>>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum CalculationError {
    MissingObservation(&'static str),
    UnexpectedBasket(&'static str),
    InvalidUnits(&'static str),
    InvalidDecimal(&'static str),
    NonPositiveTotal(&'static str),
    Overflow,
}

impl fmt::Display for CalculationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingObservation(name) => write!(f, "missing {name} observation"),
            Self::UnexpectedBasket(name) => write!(f, "{name} basket contains unexpected entries"),
            Self::InvalidUnits(name) => write!(f, "unexpected units for {name}"),
            Self::InvalidDecimal(name) => write!(f, "invalid decimal for {name}"),
            Self::NonPositiveTotal(name) => write!(f, "{name} total must be positive"),
            Self::Overflow => f.write_str("DCX arithmetic is outside the supported range"),
        }
    }
}

impl std::error::Error for CalculationError {}
