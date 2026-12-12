use num_bigint::{BigInt, Sign};
use num_rational::BigRational;

use crate::types::{
    CalculationError, Inputs, BILLIONS_USD_SAAR, MILLIONS_USD, MILLION_KILOWATTHOURS, PRICE_SCALE,
    THOUSAND_MEGAWATTHOURS,
};

const COMPANIES: [&str; 4] = ["MSFT", "AMZN", "GOOGL", "META"];
const STATES: [&str; 5] = ["AZ", "GA", "OH", "TX", "VA"];
// Order matches the component totals returned below.
const WEIGHTS_BPS: [u32; 3] = [4_000, 3_500, 2_500];

/// Calculate a DCX print in millionths using the January 2024 base observations.
pub fn calculate(base: &Inputs<'_>, current: &Inputs<'_>) -> Result<u64, CalculationError> {
    let base = component_totals(base)?;
    let current = component_totals(current)?;
    let weighted_ratios: BigRational = current
        .into_iter()
        .zip(base)
        .zip(WEIGHTS_BPS)
        .map(|((current, base), weight)| (current / base) * BigInt::from(weight))
        .sum();

    // Basis points divided by 100 give the weights in index points.
    let scaled = weighted_ratios * BigInt::from(PRICE_SCALE) / BigInt::from(100);
    round_half_even(&scaled)
}

fn component_totals(inputs: &Inputs<'_>) -> Result<[BigRational; 3], CalculationError> {
    if inputs.construction.unit != BILLIONS_USD_SAAR {
        return Err(CalculationError::InvalidUnits("construction"));
    }
    let construction = parse_decimal(inputs.construction.value, "construction")?;

    if inputs.capex.unit != MILLIONS_USD {
        return Err(CalculationError::InvalidUnits("capex"));
    }
    let mut capex = BigInt::ZERO;
    for company in COMPANIES {
        let terms = inputs
            .capex
            .value
            .get(company)
            .filter(|terms| !terms.is_empty());
        let terms = terms.ok_or(CalculationError::MissingObservation(company))?;
        capex += terms.iter().map(|&term| BigInt::from(term)).sum::<BigInt>();
    }
    if inputs.capex.value.len() != COMPANIES.len() {
        return Err(CalculationError::UnexpectedBasket("capex"));
    }

    let mut electricity = BigRational::default();
    for state in STATES {
        let observation = inputs
            .electricity
            .get(state)
            .ok_or(CalculationError::MissingObservation(state))?;
        // A million kWh and a thousand MWh are the same quantity.
        if !observation.unit.eq_ignore_ascii_case(MILLION_KILOWATTHOURS)
            && !observation
                .unit
                .eq_ignore_ascii_case(THOUSAND_MEGAWATTHOURS)
        {
            return Err(CalculationError::InvalidUnits(state));
        }
        electricity += parse_decimal(observation.value, state)?;
    }
    if inputs.electricity.len() != STATES.len() {
        return Err(CalculationError::UnexpectedBasket("electricity"));
    }

    let totals = [construction, BigRational::from_integer(capex), electricity];
    for (name, total) in ["construction", "capex", "electricity"]
        .into_iter()
        .zip(&totals)
    {
        if total.numer().sign() != Sign::Plus {
            return Err(CalculationError::NonPositiveTotal(name));
        }
    }
    Ok(totals)
}

fn parse_decimal(value: &str, name: &'static str) -> Result<BigRational, CalculationError> {
    if value.is_empty() {
        return Err(CalculationError::MissingObservation(name));
    }

    let (sign, digits) = if let Some(digits) = value.strip_prefix('-') {
        (Sign::Minus, digits)
    } else {
        (Sign::Plus, value.strip_prefix('+').unwrap_or(value))
    };
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, ""));
    if (whole.is_empty() && fraction.is_empty())
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|byte| byte.is_ascii_digit())
    {
        return Err(CalculationError::InvalidDecimal(name));
    }
    let precision = u32::try_from(fraction.len()).map_err(|_| CalculationError::Overflow)?;
    let coefficient = format!("{whole}{fraction}");
    let coefficient = BigInt::parse_bytes(coefficient.as_bytes(), 10)
        .ok_or(CalculationError::InvalidDecimal(name))?;
    let coefficient = if sign == Sign::Minus {
        -coefficient
    } else {
        coefficient
    };
    Ok(BigRational::new(
        coefficient,
        BigInt::from(10).pow(precision),
    ))
}

fn round_half_even(value: &BigRational) -> Result<u64, CalculationError> {
    let denominator = value.denom();
    let mut rounded = value.numer() / denominator;
    let twice_remainder = (value.numer() % denominator) * BigInt::from(2);
    if twice_remainder > *denominator || (twice_remainder == *denominator && rounded.bit(0)) {
        rounded += 1u8;
    }

    // Truth accepts a u64. Keep every intermediate exact and check the wire value once.
    u64::try_from(rounded).map_err(|_| CalculationError::Overflow)
}
