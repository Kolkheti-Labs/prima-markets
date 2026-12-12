use std::collections::BTreeMap;

use dcx_oracle::{
    calculate, CalculationError, Inputs, Observation, BILLIONS_USD_SAAR, MILLIONS_USD,
    MILLION_KILOWATTHOURS, PRICE_SCALE, THOUSAND_MEGAWATTHOURS,
};
use serde::Deserialize;

#[derive(Deserialize)]
struct Fixture {
    base_period: String,
    price_scale: u64,
    weights_bps: BTreeMap<String, u16>,
    prints: Vec<Print>,
}

#[derive(Deserialize)]
struct Print {
    period: String,
    value: u64,
    inputs: FixtureInputs,
}

#[derive(Deserialize)]
struct FixtureInputs {
    construction_billions_usd_saar: String,
    capex_usd_millions: BTreeMap<String, Vec<CapexTerm>>,
    electricity_million_kwh: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct CapexTerm {
    usd_millions: i128,
}

fn observation<T>(value: T, unit: &str) -> Observation<'_, T> {
    Observation { value, unit }
}

impl FixtureInputs {
    fn capex_terms(&self) -> BTreeMap<&str, Vec<i128>> {
        self.capex_usd_millions
            .iter()
            .map(|(company, terms)| {
                (
                    company.as_str(),
                    terms.iter().map(|term| term.usd_millions).collect(),
                )
            })
            .collect()
    }

    fn observations<'a>(&'a self, capex: &'a BTreeMap<&str, Vec<i128>>) -> Inputs<'a> {
        Inputs {
            construction: observation(&self.construction_billions_usd_saar, BILLIONS_USD_SAAR),
            capex: observation(
                capex
                    .iter()
                    .map(|(&name, terms)| (name, terms.as_slice()))
                    .collect(),
                MILLIONS_USD,
            ),
            electricity: self
                .electricity_million_kwh
                .iter()
                .map(|(state, value)| {
                    (
                        state.as_str(),
                        observation(value.as_str(), MILLION_KILOWATTHOURS),
                    )
                })
                .collect(),
        }
    }
}

fn inputs(construction: &str) -> Inputs<'_> {
    Inputs {
        construction: observation(construction, BILLIONS_USD_SAAR),
        capex: observation(
            ["MSFT", "AMZN", "GOOGL", "META"]
                .map(|company| (company, [20].as_slice()))
                .into(),
            MILLIONS_USD,
        ),
        electricity: ["AZ", "GA", "OH", "TX", "VA"]
            .map(|state| (state, observation("200", MILLION_KILOWATTHOURS)))
            .into(),
    }
}

#[test]
fn matches_all_python_fixture_prints() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("../../../dcx/dcx_prints.json")).unwrap();
    assert_eq!(fixture.base_period, "2024-01");
    assert_eq!(fixture.price_scale, PRICE_SCALE);
    assert_eq!(
        fixture.weights_bps,
        [
            ("construction", 4_000),
            ("capex", 3_500),
            ("electricity", 2_500)
        ]
        .map(|(name, value)| (name.to_owned(), value))
        .into(),
    );
    let base_row = fixture
        .prints
        .iter()
        .find(|row| row.period == fixture.base_period)
        .unwrap();
    let base_terms = base_row.inputs.capex_terms();
    let base = base_row.inputs.observations(&base_terms);

    for row in &fixture.prints {
        let terms = row.inputs.capex_terms();
        assert_eq!(
            calculate(&base, &row.inputs.observations(&terms)),
            Ok(row.value),
            "{}",
            row.period,
        );
    }
}

#[test]
fn rounds_ties_to_even_at_six_decimals() {
    let base = inputs("80");
    for (construction, expected) in [
        ("80.000000999999999999", 100_000_000),
        ("80.000001", 100_000_000),
        ("80.000001000000000001", 100_000_001),
        ("80.000003", 100_000_002),
    ] {
        assert_eq!(calculate(&base, &inputs(construction)), Ok(expected));
    }
}

#[test]
fn sums_exact_weighted_ratios_before_rounding() {
    let base = inputs("80");
    let mut current = inputs("80.0000006");
    current
        .electricity
        .insert("AZ", observation("200.000012", MILLION_KILOWATTHOURS));
    // Construction and electricity each add 0.3 of a millionth.
    assert_eq!(calculate(&base, &current), Ok(100_000_001));
}

#[test]
fn rejects_missing_observations_and_extra_basket_members() {
    let base = inputs("80");
    let mut current = base.clone();
    current.electricity.remove("TX");
    assert_eq!(
        calculate(&base, &current),
        Err(CalculationError::MissingObservation("TX"))
    );

    let mut current = base.clone();
    current.capex.value.insert("MSFT", &[]);
    assert_eq!(
        calculate(&base, &current),
        Err(CalculationError::MissingObservation("MSFT"))
    );

    let mut current = base.clone();
    current.capex.value.insert("OTHER", &[20]);
    assert_eq!(
        calculate(&base, &current),
        Err(CalculationError::UnexpectedBasket("capex"))
    );
    assert_eq!(
        calculate(&base, &inputs("")),
        Err(CalculationError::MissingObservation("construction"))
    );
}

#[test]
fn checks_units_for_each_component() {
    let base = inputs("80");
    let mut current = base.clone();
    current.construction.unit = MILLIONS_USD;
    assert_eq!(
        calculate(&base, &current),
        Err(CalculationError::InvalidUnits("construction"))
    );

    let mut current = base.clone();
    current.capex.unit = BILLIONS_USD_SAAR;
    assert_eq!(
        calculate(&base, &current),
        Err(CalculationError::InvalidUnits("capex"))
    );

    let mut current = base.clone();
    current
        .electricity
        .insert("OH", observation("200", "megawatts"));
    assert_eq!(
        calculate(&base, &current),
        Err(CalculationError::InvalidUnits("OH"))
    );
    current
        .electricity
        .insert("OH", observation("200", THOUSAND_MEGAWATTHOURS));
    assert_eq!(calculate(&base, &current), Ok(100_000_000));
}

#[test]
fn rejects_zero_denominators_and_malformed_decimals() {
    let valid = inputs("80");
    assert_eq!(
        calculate(&inputs("0"), &valid),
        Err(CalculationError::NonPositiveTotal("construction"))
    );

    let mut base = valid.clone();
    base.capex.value.insert("MSFT", &[-60]);
    assert_eq!(
        calculate(&base, &valid),
        Err(CalculationError::NonPositiveTotal("capex"))
    );

    let mut base = valid.clone();
    base.electricity
        .values_mut()
        .for_each(|state| state.value = "0");
    assert_eq!(
        calculate(&base, &valid),
        Err(CalculationError::NonPositiveTotal("electricity"))
    );

    assert_eq!(
        calculate(&valid, &inputs("80.1.2")),
        Err(CalculationError::InvalidDecimal("construction"))
    );
}

#[test]
fn keeps_signed_capex_adjustments_exact_past_machine_integer_range() {
    let terms = [i128::MAX, i128::MAX, -i128::MAX];
    let mut base = inputs("80");
    let mut current = base.clone();
    base.capex.value.insert("MSFT", &terms);
    current.capex.value.insert("MSFT", &terms[..1]);
    assert_eq!(calculate(&base, &current), Ok(100_000_000));
}

#[test]
fn rejects_a_final_value_above_truths_u64_range() {
    assert_eq!(
        calculate(&inputs("0.000000001"), &inputs("1000000000000000000000000")),
        Err(CalculationError::Overflow),
    );
}
