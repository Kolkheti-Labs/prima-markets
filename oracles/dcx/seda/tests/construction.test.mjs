import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "bun:test";
import { testOracleProgramExecution, testOracleProgramTally } from "@seda-protocol/dev-tools";

const wasm = await readFile(new URL("../target/wasm32-wasip1/release-wasm/dcx-seda.wasm", import.meta.url));
const request = { mode: "fed_construction", reporting_period: "2025-01" };
const inputs = Buffer.from(JSON.stringify(request));
const executorBudget = 90_000_000_000_000n;

test("construction requests reject unsupported periods and supplied observations", async () => {
  for (const invalid of [{ ...request, reporting_period: "2025-02" }, { ...request, value: "99.99" }]) {
    const result = await testOracleProgramExecution(wasm, Buffer.from(JSON.stringify(invalid)), () => {
      assert.fail("invalid requests must fail before HTTP");
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.resultAsString, /January 2025|unknown field/);
  }
});

test("construction rejects a host that ignores the byte range", async () => {
  const result = await testOracleProgramExecution(wasm, inputs, (url, options) => {
    assert.equal(url.hostname, "www.federalreserve.gov");
    assert.equal(new Headers(options.headers).get("Range"), "bytes=106000-126000");
    return new Response("full page", { status: 200 });
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.resultAsString, /expected partial Fed response/);
});

test.skipIf(process.env.DCX_VERIFY_LIVE_CONSTRUCTION !== "1")("real Fed range returns January through execution and tally", async () => {
  const result = await testOracleProgramExecution(wasm, inputs, undefined, executorBudget, true);
  assert.equal(result.exitCode, 0, result.resultAsString ?? result.stderr);
  assert.deepEqual(JSON.parse(result.resultAsString), {
    ...request,
    source_vintage: "Federal Reserve note published 2026-07-17",
    unit: "billions of USD, seasonally adjusted annual rate",
    value: "45.34",
  });
  const winning = { inConsensus: true, exitCode: 0, gasUsed: Number(result.gasUsed), result: Buffer.from(result.result) };
  const minority = { ...winning, inConsensus: false, result: Buffer.from("{}") };
  const tally = await testOracleProgramTally(wasm, Buffer.alloc(0), [winning, winning, minority]);
  assert.equal(tally.exitCode, 0, tally.resultAsString ?? tally.stderr);
  assert.deepEqual(tally.result, result.result);
  console.log(`Fed range execution gas ${result.gasUsed}, tally gas ${tally.gasUsed}`);
});
