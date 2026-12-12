pub(crate) mod fed;
mod sec;

use seda_sdk_rs::{http_fetch, HttpFetchOptions};
use serde::{Deserialize, Serialize};

const SEC_FILING_URL: &str =
    "https://www.sec.gov/Archives/edgar/data/1018724/000101872425000004/amzn-20241231.htm";
const CENSUS_URL: &str = "https://www.census.gov/construction/c30/xlsx/privsatime.xlsx";
const SEC_URL: &str = concat!(
    "https://data.sec.gov/api/xbrl/companyconcept/CIK0001018724/",
    "us-gaap/PaymentsToAcquirePropertyPlantAndEquipment.json"
);
const EIA_URL: &str = concat!(
    "https://api.eia.gov/v2/electricity/retail-sales/data/",
    "?frequency=monthly&data%5B%5D=sales&facets%5Bstateid%5D%5B%5D=AZ",
    "&facets%5Bsectorid%5D%5B%5D=COM&start=2025-01&end=2025-01&length=1"
);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    mode: ProbeMode,
    source: Source,
    sec_identity: Option<sec::Identity>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum ProbeMode {
    SourceProbe,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Source {
    Fed,
    Sec,
    SecFiling,
    Census,
    Eia,
}

#[derive(Serialize)]
struct Observation {
    period: String,
    value: String,
    unit: &'static str,
}

#[derive(Serialize)]
struct Report<'a> {
    source: Source,
    endpoint: &'static str,
    status: Option<u16>,
    response_bytes: Option<usize>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    response_headers: std::collections::BTreeMap<&'static str, &'a str>,
    last_modified: Option<&'a str>,
    reporting_periods: &'static [&'static str],
    vintage: Option<&'static str>,
    observations: Vec<Observation>,
    error: Option<String>,
}

pub fn run(input: &[u8]) -> Result<Vec<u8>, String> {
    let Request {
        mode: ProbeMode::SourceProbe,
        source,
        sec_identity,
    } = serde_json::from_slice(input)
        .map_err(|error| format!("invalid source probe request: {error}"))?;
    let endpoint = match source {
        Source::Fed => fed::URL,
        Source::Sec => SEC_URL,
        Source::SecFiling => SEC_FILING_URL,
        Source::Census => CENSUS_URL,
        Source::Eia => EIA_URL,
    };
    let mut options = HttpFetchOptions {
        timeout_ms: Some(12_000),
        ..Default::default()
    };
    if matches!(source, Source::Sec | Source::SecFiling) {
        options.headers.insert(
            "User-Agent".into(),
            sec_identity.unwrap_or_default().user_agent()?,
        );
        if matches!(source, Source::Sec) {
            options
                .headers
                .insert("Accept".into(), "application/json".into());
        }
    }
    let response = http_fetch(endpoint, Some(options));
    // The local adapter uses status zero for a transport error and content_length
    // need not equal the byte count actually delivered to the oracle.
    let mut error = if response.status == 0 {
        Some(String::from_utf8_lossy(&response.bytes).into_owned())
    } else if !response.is_ok() && matches!(source, Source::Sec | Source::SecFiling) {
        let title =
            sec::denial_title(&response.bytes).unwrap_or("EDGAR returned an error response");
        Some(format!("HTTP {}: {title}", response.status))
    } else if !response.is_ok() {
        let snippet: String = String::from_utf8_lossy(&response.bytes)
            .chars()
            .take(160)
            .collect();
        Some(format!("HTTP {}: {snippet}", response.status))
    } else {
        None
    };
    let mut observations = Vec::new();
    if response.is_ok() && matches!(source, Source::Fed) {
        match std::str::from_utf8(&response.bytes)
            .map_err(|error| error.to_string())
            .and_then(fed::observations)
        {
            Ok(rows) => observations = rows,
            Err(message) => error = Some(message),
        }
    }
    let (reporting_periods, vintage) = match source {
        Source::Fed => (fed::REPORTING_PERIODS, Some(fed::VINTAGE)),
        Source::Sec | Source::SecFiling => (
            &["2024-01-01/2024-12-31"][..],
            Some("Amazon 10-K accession 0001018724-25-000004"),
        ),
        Source::Census => (fed::REPORTING_PERIODS, None),
        Source::Eia => (&["2025-01"][..], None),
    };
    serde_json::to_vec(&Report {
        source,
        endpoint,
        status: (response.status != 0).then_some(response.status),
        response_bytes: (response.status != 0).then_some(response.bytes.len()),
        response_headers: if matches!(source, Source::Sec | Source::SecFiling) {
            [
                "server",
                "content-type",
                "retry-after",
                "via",
                "x-mitmproxy-blocked-reason",
            ]
            .into_iter()
            .filter_map(|name| {
                response
                    .headers
                    .get(name)
                    .map(|value| (name, value.as_str()))
            })
            .collect()
        } else {
            Default::default()
        },
        last_modified: response.headers.get("last-modified").map(String::as_str),
        reporting_periods,
        vintage,
        observations,
        error,
    })
    .map_err(|error| error.to_string())
}
