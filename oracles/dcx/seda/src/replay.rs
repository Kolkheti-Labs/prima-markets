use std::collections::BTreeMap;

use dcx_oracle::{Inputs, Observation, BILLIONS_USD_SAAR, MILLIONS_USD, MILLION_KILOWATTHOURS};
use serde::{Deserialize, Serialize};

pub const BASE_PERIOD: &str = "2024-01";
pub const FIXTURE_VINTAGE: &str = "published_snapshot";
pub const METHODOLOGY_VERSION: u16 = 1;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    HistoricalReplay,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReplayRequest {
    pub mode: Mode,
    pub data_vintage: String,
    pub base: Row,
    pub current: Row,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Row {
    pub period: String,
    pub inputs: FixtureInputs,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FixtureInputs {
    construction_billions_usd_saar: String,
    capex_usd_millions: BTreeMap<String, Vec<CapexTerm>>,
    electricity_million_kwh: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CapexTerm {
    source: String,
    usd_millions: i128,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReplayResult {
    pub mode: Mode,
    pub methodology_version: u16,
    pub reporting_period: String,
    pub data_vintage: String,
    pub value_millionths: String,
    pub observations_keccak256: [u8; 32],
}

impl FixtureInputs {
    pub fn capex_terms(&self) -> BTreeMap<&str, Vec<i128>> {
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

    pub fn observations<'a>(&'a self, capex: &'a BTreeMap<&str, Vec<i128>>) -> Inputs<'a> {
        Inputs {
            construction: Observation {
                value: &self.construction_billions_usd_saar,
                unit: BILLIONS_USD_SAAR,
            },
            capex: Observation {
                value: capex
                    .iter()
                    .map(|(&company, terms)| (company, terms.as_slice()))
                    .collect(),
                unit: MILLIONS_USD,
            },
            electricity: self
                .electricity_million_kwh
                .iter()
                .map(|(state, value)| {
                    (
                        state.as_str(),
                        Observation {
                            value: value.as_str(),
                            unit: MILLION_KILOWATTHOURS,
                        },
                    )
                })
                .collect(),
        }
    }
}

pub fn valid_reporting_period(period: &str) -> bool {
    let Some((year, month)) = period.split_once('-') else {
        return false;
    };
    year.len() == 4
        && month.len() == 2
        && year
            .bytes()
            .chain(month.bytes())
            .all(|byte| byte.is_ascii_digit())
        && matches!(
            month,
            "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12"
        )
        && period >= BASE_PERIOD
}
