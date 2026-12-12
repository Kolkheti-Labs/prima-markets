use dcx_oracle::calculate;
use seda_sdk_rs::keccak256;

use crate::replay::{
    valid_reporting_period, ReplayRequest, ReplayResult, BASE_PERIOD, FIXTURE_VINTAGE,
    METHODOLOGY_VERSION,
};

pub fn execute(input: &[u8]) -> Result<Vec<u8>, String> {
    let request: ReplayRequest = serde_json::from_slice(input)
        .map_err(|error| format!("invalid historical replay request: {error}"))?;
    if request.data_vintage != FIXTURE_VINTAGE {
        return Err("expected published_snapshot vintage".into());
    }
    if request.base.period != BASE_PERIOD || !valid_reporting_period(&request.current.period) {
        return Err("expected a January 2024 base and a valid reporting period".into());
    }

    let base_capex = request.base.inputs.capex_terms();
    let current_capex = request.current.inputs.capex_terms();
    let base = request.base.inputs.observations(&base_capex);
    let current = request.current.inputs.observations(&current_capex);
    let value = calculate(&base, &current).map_err(|error| error.to_string())?;

    // Serialize typed rows and ordered maps so JSON key order at request time has no effect.
    let observations = serde_json::to_vec(&(&request.base, &request.current))
        .map_err(|error| error.to_string())?;
    let observations_keccak256 = keccak256(observations)
        .try_into()
        .map_err(|_| "SDK returned an invalid observation digest")?;
    serde_json::to_vec(&ReplayResult {
        mode: request.mode,
        methodology_version: METHODOLOGY_VERSION,
        reporting_period: request.current.period,
        data_vintage: request.data_vintage,
        value_millionths: value.to_string(),
        observations_keccak256,
    })
    .map_err(|error| error.to_string())
}
