use seda_sdk_rs::get_reveals;

use crate::replay::{valid_reporting_period, ReplayResult, FIXTURE_VINTAGE, METHODOLOGY_VERSION};

pub fn tally() -> Result<Vec<u8>, String> {
    // The SEDA host supplies the consensus flags. This entry point forwards an exact
    // match among selected successful reveals. Request filter configuration is separate.
    let reveals = get_reveals().map_err(|error| error.to_string())?;
    let first = reveals.first().ok_or("no reveals in consensus")?;
    let bytes = &first.body.reveal;
    if reveals
        .iter()
        .any(|reveal| reveal.body.exit_code != 0 || &reveal.body.reveal != bytes)
    {
        return Err("consensus reveals do not agree on a successful result".into());
    }
    if crate::mode(bytes) == Some(crate::construction::MODE) {
        return crate::construction::validate_reveal(bytes);
    }

    let result: ReplayResult =
        serde_json::from_slice(bytes).map_err(|error| format!("invalid DCX reveal: {error}"))?;
    let value: u64 = result
        .value_millionths
        .parse()
        .map_err(|_| "invalid DCX value")?;
    let canonical = serde_json::to_vec(&result).map_err(|error| error.to_string())?;
    if result.methodology_version != METHODOLOGY_VERSION
        || !valid_reporting_period(&result.reporting_period)
        || result.data_vintage != FIXTURE_VINTAGE
        || result.value_millionths != value.to_string()
        || &canonical != bytes
    {
        return Err("unexpected or noncanonical DCX reveal".into());
    }

    Ok(canonical)
}
