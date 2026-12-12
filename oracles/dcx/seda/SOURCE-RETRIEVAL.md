# Source diagnostics

Build the WASM first, then run one or more probes through the official local SEDA VM. With no source arguments, the command runs all probes.

```sh
npm --prefix oracles/dcx/seda run build
npm --prefix oracles/dcx/seda run probe -- fed
npm --prefix oracles/dcx/seda run probe -- sec sec_filing eia census
```

The command prints one JSON record per source. It includes the endpoint, HTTP status, bytes delivered to WASM, gas used, requested reporting periods, observations, and any error. A failed request makes the command exit nonzero. The Fed probe parses observations. The other probes report HTTP diagnostics.

| Source | Request |
| --- | --- |
| `fed` | Reads the monthly private data-center construction column in the Fed’s accessible table. The parser checks for billions of nominal dollars at seasonally adjusted annual rates. The July 2026 publication contains the January 2024, January 2025, and February 2025 observations. |
| `census` | Fetches the Census private seasonally adjusted historical workbook. The `Private SA` worksheet reports data-center construction in millions of dollars at a seasonally adjusted annual rate. Divide by 1,000 for billions and use the release date to identify the workbook vintage. |
| `sec`, `sec_filing` | Requests Amazon’s gross purchases of property, plant, and equipment concept or the pinned fiscal-year 2024 filing. Set `DCX_SEC_PROJECT` and `DCX_SEC_CONTACT` to your project name and a public contact email for EDGAR. An HTTP 403 is an access denial. |
| `eia` | Requests January 2025 Arizona commercial electricity sales volume. The direct probe omits the API key and can return `API_KEY_MISSING`. |

Use the [Fed accessible table](https://www.federalreserve.gov/econres/notes/feds-notes/the-ai-buildout-and-the-economy-publicly-available-data-to-assess-ais-impact-accessible-20260717.htm#fig5), [Census historical tables](https://www.census.gov/construction/c30/historical_data.html), [SEC fair-access guidance](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data), [Amazon’s pinned filing](https://www.sec.gov/Archives/edgar/data/1018724/000101872425000004/0001018724-25-000004-index.htm), and [EIA API documentation](https://www.eia.gov/opendata/documentation.php) for source details. The [historical fixture](../../../dcx/dcx_prints.json) records the vintages used for historical replay.

## EIA Data Proxy example

The [route configuration](examples/eia-data-proxy.json) selects monthly `sales` for Arizona’s commercial sector in January 2025 and projects `response.data`. The proxy operator supplies `EIA_API_KEY` in the proxy’s private environment. The public route accepts no query parameters. Use the proxy’s public origin as `baseURL` if TLS terminates in front of it.

Before using a live key, verify secret redaction for the installed proxy version. Upstream failures can return the original response body before the success projection runs. Check response bodies, logs, and traces with a disposable secret. [SEDA Data Proxy](https://github.com/sedaprotocol/seda-data-proxy) · [Upstream response handling](https://github.com/sedaprotocol/seda-data-proxy/blob/main/workspace/data-proxy/src/controllers/proxy/execute-route.ts)

The pinned local VM supports live ordinary HTTP and mocked proxy requests. A signed live request needs an authorized proxy route and a proxy-capable SEDA runtime. For comparison with the historical fixture, verify the response signer, requested route, period, state, sector, and `sales-units`. A thousand MWh equals a million kWh. Record the source vintage separately from the retrieval time.
