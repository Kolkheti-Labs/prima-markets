# Federal Reserve construction on SEDA testnet

The oracle accepts this UTF-8 JSON request:

```json
{"mode":"fed_construction","reporting_period":"2025-01"}
```

Execution requests bytes `106000-126000` of the Fed’s 17 July 2026 publication and requires HTTP 206. This range keeps the fetch within the execution gas budget. The parser checks the accessible table, units, seasonal adjustment, and January row. The report returns a decimal string in billions of USD at a seasonally adjusted annual rate. The reporting month and publication vintage are separate fields. [Federal Reserve source](https://www.federalreserve.gov/econres/notes/feds-notes/the-ai-buildout-and-the-economy-publicly-available-data-to-assess-ais-impact-accessible-20260717.htm#fig5)

## Submit and retrieve a result

Build the WASM using the [oracle README](README.md#build-and-test). Use a dedicated wallet funded through the [SEDA testnet faucet](https://testnet.explorer.seda.xyz/faucet). The wallet needs **0.64 test SEDA** for request escrow plus transaction and WASM storage fees. An existing registration can be reused with `submit <program-id>`. Check that the registered Core contract’s public `{"is_paused":{}}` query returns `false` before paying to upload. [Core pause query](https://github.com/sedaprotocol/seda-chain-contracts/blob/main/contract/src/msgs/owner/query.rs)

Preview the exact request without signing or broadcasting:

```sh
npm --prefix oracles/dcx/seda run construction-testnet -- preview
```

Submit from the repository root. The script defaults to the public SEDA testnet RPC and requires chain ID `seda-1-testnet`. In Bash, use a hidden prompt to pass the mnemonic to the submitting process:

```sh
(
  read -rsp 'SEDA testnet mnemonic: ' SEDA_MNEMONIC
  printf '\n'
  export SEDA_MNEMONIC
  npm --prefix oracles/dcx/seda run construction-testnet -- submit
)
```

The request asks for three executors and uses SEDA’s mode filter on `$.value`. The tally requires the selected successful reports to match byte for byte. The gas limits are 270 trillion for execution across the request and 50 trillion for tally, at 2,000 `aseda` per unit.

Save the printed request ID and request block height. If polling times out, retrieve the result by ID and height:

```sh
npm --prefix oracles/dcx/seda run construction-testnet -- result "$REQUEST_ID" "$REQUEST_HEIGHT"
```

The command prints the consensus flag, exit code, result bytes in hex, decoded UTF-8, gas used, tally height, and time from the posting block. For the raw result ID and batch assignment, query `/seda-chain/batching/data_result/{request_id}?data_request_height={request_height}` on the testnet LCD. Once assigned, `/seda-chain/batching/batch/{batch_number}` provides the batch metadata. [SEDA batching query schema](https://github.com/sedaprotocol/seda-chain/blob/main/proto/sedachain/batching/v1/query.proto)
