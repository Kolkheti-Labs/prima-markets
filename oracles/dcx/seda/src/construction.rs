use seda_sdk_rs::{http_fetch, HttpFetchOptions};
use serde::{Deserialize, Serialize};

use crate::source_probe::fed;

pub const MODE: &str = "fed_construction";
const PERIOD: &str = "2025-01";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request<'a> {
    mode: &'a str,
    reporting_period: &'a str,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ConstructionResult<'a> {
    mode: &'a str,
    reporting_period: &'a str,
    source_vintage: &'a str,
    unit: &'a str,
    value: &'a str,
}

pub fn execute(input: &[u8]) -> Result<Vec<u8>, String> {
    let request: Request = serde_json::from_slice(input).map_err(|error| error.to_string())?;
    if request.mode != MODE || request.reporting_period != PERIOD {
        return Err("expected the January 2025 Fed construction request".into());
    }

    // Figure 5 and its units fit in this byte range of the pinned publication.
    // The shared parser still verifies the table, units, and period.
    let mut options = HttpFetchOptions {
        timeout_ms: Some(12_000),
        ..Default::default()
    };
    options
        .headers
        .insert("Range".into(), "bytes=106000-126000".into());
    options
        .headers
        .insert("Accept-Encoding".into(), "identity".into());
    let response = http_fetch(fed::URL, Some(options));
    if response.status != 206 {
        return Err(format!(
            "expected partial Fed response (206), received {}",
            response.status
        ));
    }
    let html = std::str::from_utf8(&response.bytes).map_err(|error| error.to_string())?;
    let value = fed::january_2025(html)?;
    let result = serde_json::to_vec(&ConstructionResult {
        mode: MODE,
        reporting_period: PERIOD,
        source_vintage: fed::VINTAGE,
        unit: dcx_oracle::BILLIONS_USD_SAAR,
        value: &value,
    })
    .map_err(|error| error.to_string())?;
    validate_reveal(&result)
}

pub fn validate_reveal(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let result: ConstructionResult =
        serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    let valid_value = result
        .value
        .split_once('.')
        .is_some_and(|(whole, fraction)| {
            !whole.is_empty()
                && fraction.len() == 2
                && whole
                    .bytes()
                    .chain(fraction.bytes())
                    .all(|byte| byte.is_ascii_digit())
        });
    if result.mode != MODE
        || result.reporting_period != PERIOD
        || result.source_vintage != fed::VINTAGE
        || result.unit != dcx_oracle::BILLIONS_USD_SAAR
        || !valid_value
    {
        return Err("unexpected Fed construction reveal".into());
    }
    let canonical = serde_json::to_vec(&result).map_err(|error| error.to_string())?;
    if canonical != bytes {
        return Err("noncanonical Fed construction reveal".into());
    }
    Ok(canonical)
}
