# DCX SEDA oracle

The WASM program uses the SEDA Rust SDK and the [DCX calculator](../README.md). It accepts three UTF-8 JSON request modes.

| Mode | Output |
| --- | --- |
| `historical_replay` | A DCX index value calculated from observations provided in the request. |
| `fed_construction` | One Federal Reserve data-center construction observation for January 2025. It is a component input to DCX. |
| `source_probe` | An HTTP diagnostic report produced by the local VM. |

## Build and test

From the repository root, with Rust, npm, and Python 3 installed:

```sh
rustup target add wasm32-wasip1
npm --prefix oracles/dcx/seda ci
npm --prefix oracles/dcx/seda run build
npm --prefix oracles/dcx/seda test
```

The build writes `oracles/dcx/seda/target/wasm32-wasip1/release-wasm/dcx-seda.wasm`. Tests compare all checked-in DCX prints against native Rust and Python, exercise source diagnostics with mocked HTTP, and check the tally using consensus flags supplied by the local test helper.

Set `DCX_VERIFY_LIVE_CONSTRUCTION=1` to test the real Fed range request or `DCX_VERIFY_LIVE_FED=1` to test the full-page Fed diagnostic. Both use HTTP through the local SEDA VM.

## Historical replay

Use `mode: "historical_replay"`, `data_vintage: "published_snapshot"`, and `base` and `current` from [the historical fixture](../../../dcx/dcx_prints.json). Each row contains only `period` and `inputs`. Use January 2024 as the base. The oracle computes the index from these inputs without making HTTP requests.

The result includes `mode`, `methodology_version`, `reporting_period`, `data_vintage`, `value_millionths` as a decimal string, and `observations_keccak256` as a JSON array of 32 bytes. The digest covers the serialized base and current rows with sorted map keys. Tally forwards the canonical result when the selected reports succeeded and match byte for byte.

## Construction request and diagnostics

The [construction testnet guide](CONSTRUCTION-TESTNET.md) documents the request, result, and SEDA Core commands. The [source diagnostics guide](SOURCE-RETRIEVAL.md) covers HTTP probes, their output, and the EIA Data Proxy example.
