import { readFile } from "node:fs/promises";
import {
  awaitDataResult, buildSigningConfig, encodeConsensusFilter, postDataRequest, Signer, uploadOracleProgram,
} from "@seda-protocol/dev-tools";

const rpc = (process.env.SEDA_RPC_ENDPOINT || "https://rpc.testnet.seda.xyz").replace(/\/$/, "");
const execInput = { mode: "fed_construction", reporting_period: "2025-01" };
const request = {
  execInputs: Buffer.from(JSON.stringify(execInput)),
  tallyInputs: Buffer.alloc(0),
  replicationFactor: 3,
  consensusOptions: { method: "mode", jsonPath: "$.value" },
  execGasLimit: 270_000_000_000_000,
  tallyGasLimit: 50_000_000_000_000,
  gasPrice: 2_000n,
};

function record(value) {
  console.log(JSON.stringify(value, (_, data) => typeof data === "bigint" ? data.toString() : data));
}

async function rpcQuery(path) {
  const response = await fetch(`${rpc}${path}`, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`Testnet RPC returned HTTP ${response.status}`);
  const { result } = await response.json();
  if (!result) throw new Error(`No RPC result for ${path}`);
  return result;
}

async function inspectResult(dr) {
  const result = await awaitDataResult({ rpc }, dr, { timeoutSeconds: 600, pollingIntervalSeconds: 5 });
  record({ finalized: result });
  const submittedBlock = await rpcQuery(`/block?height=${dr.height}`);
  const submittedAt = submittedBlock.block.header.time;
  record({ submittedAt, secondsToFinalization: (result.blockTimestamp - Date.parse(submittedAt)) / 1000 });
  if (!result.consensus || result.exitCode !== 0) throw new Error("Construction request did not reach successful consensus");
  const reading = JSON.parse(result.resultAsUtf8);
  if (reading.mode !== execInput.mode || reading.reporting_period !== execInput.reporting_period
    || reading.source_vintage !== "Federal Reserve note published 2026-07-17"
    || reading.unit !== "billions of USD, seasonally adjusted annual rate"
    || typeof reading.value !== "string" || !/^\d+\.\d{2}$/.test(reading.value)) {
    throw new Error("Finalized result does not identify the requested Fed construction observation");
  }
}

const [action = "preview", id, height] = process.argv.slice(2);
const consensusFilterHex = Buffer.from(encodeConsensusFilter(request.consensusOptions)).toString("hex");
const escrowAseda = BigInt(request.execGasLimit + request.tallyGasLimit) * request.gasPrice;
if (action === "preview") {
  const { execInputs, tallyInputs, ...config } = request;
  record({ rpc, ...config, execInput, tallyInputBytes: tallyInputs.length, consensusFilterHex, escrowAseda });
} else if (action === "submit" || action === "result") {
  const status = await rpcQuery("/status");
  if (status.node_info.network !== "seda-1-testnet" || status.sync_info.catching_up) {
    throw new Error("Expected a synced SEDA testnet RPC (seda-1-testnet)");
  }
  if (action === "submit") {
    if (id !== undefined && !/^[0-9a-f]{64}$/i.test(id)) throw new Error("Invalid oracle program ID");
    const signer = await Signer.fromPartial(buildSigningConfig({ rpc }));
    let oracleProgramId = id;
    if (oracleProgramId === undefined) {
      const wasm = await readFile(new URL("../target/wasm32-wasip1/release-wasm/dcx-seda.wasm", import.meta.url));
      const upload = await uploadOracleProgram(signer, wasm, {});
      if (upload.isErr) throw upload.error;
      oracleProgramId = upload.value.oracleProgramId;
      record({ oracleProgramId, uploadTx: upload.value.tx });
    }
    const posted = await postDataRequest(signer, { ...request, execProgramId: oracleProgramId });
    record({ oracleProgramId, dataRequestId: posted.dr.id, height: posted.dr.height, requestTx: posted.tx, replicationFactor: request.replicationFactor, escrowAseda });
    await inspectResult(posted.dr);
  } else {
    if (!/^[0-9a-f]{64}$/i.test(id ?? "") || !/^[1-9][0-9]*$/.test(height ?? "")) {
      throw new Error("Usage: construction-testnet result <request-id> <request-height>");
    }
    await inspectResult({ id, height: BigInt(height), toString: () => `${id}:${height}` });
  }
} else {
  throw new Error("Usage: construction-testnet [preview | submit [program-id] | result <request-id> <request-height>]");
}
