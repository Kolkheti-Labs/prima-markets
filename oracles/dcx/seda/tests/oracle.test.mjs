import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { testOracleProgramExecution, testOracleProgramTally } from "@seda-protocol/dev-tools";

const fixtureUrl = new URL("../../../../dcx/dcx_prints.json", import.meta.url);
const fixture = JSON.parse(readFileSync(fixtureUrl, "utf8"));
const wasm = readFileSync(new URL("../target/wasm32-wasip1/release-wasm/dcx-seda.wasm", import.meta.url));
const base = fixture.prints.find((row) => row.period === fixture.base_period);
const fixtureRow = ({ period, inputs }) => ({ period, inputs });
const requestFor = (row) => ({
  mode: "historical_replay",
  data_vintage: fixture.vintage,
  base: fixtureRow(base),
  current: fixtureRow(row),
});

const execution = async (request) => testOracleProgramExecution(
  wasm,
  Buffer.from(JSON.stringify(request)),
  () => assert.fail("historical replay must not issue an HTTP request"),
);

let pythonPrints;
beforeAll(() => {
  const calculatorManifest = fileURLToPath(new URL("../../Cargo.toml", import.meta.url));
  execFileSync("cargo", [
    "test", "--manifest-path", calculatorManifest, "--test", "calculation", "matches_all_python_fixture_prints",
  ]);
  const pythonCalculator = fileURLToPath(new URL("../../../../dcx/dcx_fixture.py", import.meta.url));
  pythonPrints = new Map(
    execFileSync("python3", [pythonCalculator, "--verify", fileURLToPath(fixtureUrl)], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((line) => {
        const [period, value] = line.split(/\s+/);
        return [period, BigInt(value.replace(".", "")).toString()];
      }),
  );
  assert.equal(pythonPrints.size, fixture.prints.length);
  console.log(`WASM binary: ${wasm.length} bytes`);
});

for (const row of fixture.prints) {
  test(`${row.period} matches native Rust and Python inside the SEDA VM`, async () => {
    const result = await execution(requestFor(row));
    assert.equal(result.exitCode, 0, result.resultAsString ?? result.stderr);
    const decoded = JSON.parse(result.resultAsString);
    assert.equal(decoded.mode, "historical_replay");
    assert.equal(decoded.reporting_period, row.period);
    assert.equal(decoded.data_vintage, fixture.vintage);
    assert.equal(decoded.methodology_version, 1);
    assert.equal(decoded.value_millionths, String(row.value));
    assert.equal(decoded.value_millionths, pythonPrints.get(row.period));
    assert.equal(decoded.observations_keccak256.length, 32);
    assert.ok(decoded.observations_keccak256.some((byte) => byte !== 0));
    assert.ok(result.gasUsed > 0n);

    // The test utility supplies consensus flags to the tally VM directly.
    const tally = await testOracleProgramTally(wasm, Buffer.alloc(0), [{
      inConsensus: true, exitCode: result.exitCode, gasUsed: Number(result.gasUsed),
      result: Buffer.from(result.result),
    }]);
    assert.equal(tally.exitCode, 0, tally.resultAsString ?? tally.stderr);
    assert.deepEqual(tally.result, result.result);
    console.log(`${row.period}: ${decoded.value_millionths} millionths, execution gas ${result.gasUsed}, tally gas ${tally.gasUsed}`);
  });
}

test("historical execution rejects live mode and incomplete fixture observations", async () => {
  const request = requestFor(fixture.prints[1]);
  const live = await execution({ ...request, mode: "live" });
  assert.notEqual(live.exitCode, 0);
  assert.match(live.resultAsString, /invalid historical replay request/);

  const incomplete = structuredClone(request);
  delete incomplete.current.inputs.electricity_million_kwh.TX;
  const missing = await execution(incomplete);
  assert.notEqual(missing.exitCode, 0);
  assert.match(missing.resultAsString, /missing TX observation/);
});

test("the tally entry point fails when SEDA selects no reports", async () => {
  const result = await testOracleProgramTally(wasm, Buffer.alloc(0), [{
    inConsensus: false, exitCode: 0, gasUsed: 0, result: Buffer.from("{}"),
  }]);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.resultAsString, /no reveals in consensus/);
});
