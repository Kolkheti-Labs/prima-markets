import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "bun:test";
import { testOracleProgramExecution } from "@seda-protocol/dev-tools";

const wasm = await readFile(new URL("../target/wasm32-wasip1/release-wasm/dcx-seda.wasm", import.meta.url));

async function mockProbe(source, fetchMock, fields = {}) {
  const request = Buffer.from(JSON.stringify({ mode: "source_probe", source, ...fields }));
  let requests = 0;
  const result = await testOracleProgramExecution(wasm, request, (url, options) => {
    requests += 1;
    return fetchMock(url, options);
  });
  assert.equal(requests, 1);
  assert.equal(result.exitCode, 0, result.resultAsString);
  return JSON.parse(result.resultAsString);
}

const fedTable = `<table title="Another figure"><tr><th>January 2024</th><td>999</td></tr></table>
<p><span class="tableunit">Billions of nominal dollars</span></p>
<table title="Investment in U.S. Data Centers">
<thead><tr><th class="colhead">Period</th>
<th class="colhead">Private construction of data centers (monthly)</th>
<th class="colhead">Computers and peripheral equipment (quarterly)</th></tr></thead>
<tbody>
<tr><th class="stub">January 2024</th><td>10.5</td><td>999</td></tr>
<tr><th class="stub">January 2025</th><td>21.25</td><td>999</td></tr>
<tr><th class="stub">February 2025</th><td>23.75</td><td>999</td></tr>
</tbody></table>
<div class="footnotes"><p>Both panels show seasonally adjusted, annualized rates.</p></div>`;

test("mocked Fed response selects the construction column and intended table", async () => {
  const report = await mockProbe("fed", (url) => {
    assert.equal(url.hostname, "www.federalreserve.gov");
    return new Response(fedTable);
  });
  assert.equal(report.status, 200);
  assert.equal(report.response_bytes, Buffer.byteLength(fedTable));
  assert.deepEqual(report.observations.map(({ period, value }) => [period, value]), [
    ["2024-01", "10.5"], ["2025-01", "21.25"], ["2025-02", "23.75"],
  ]);
});

test("mocked Fed response with a missing month produces no observations", async () => {
  const report = await mockProbe("fed", () => new Response(fedTable.replace("February 2025", "March 2025")));
  assert.equal(report.status, 200);
  assert.match(report.error, /2025-02 not found/);
  assert.deepEqual(report.observations, []);
});

test("mocked SEC denial still captures the HTTP status and identifies the client", async () => {
  const report = await mockProbe("sec", (url, options) => {
    assert.equal(url.hostname, "data.sec.gov");
    assert.match(new Headers(options.headers).get("User-Agent"), /Prima Markets/);
    return new Response("Access denied", { status: 403 });
  });
  assert.equal(report.status, 403);
  assert.deepEqual(report.observations, []);
});

test("SEC passes the configured User-Agent and Accept to the VM HTTP host", async () => {
  const report = await mockProbe("sec", (url, options) => {
    assert.equal(url.hostname, "data.sec.gov");
    const headers = new Headers(options.headers);
    assert.equal(headers.get("User-Agent"), "DCX test client (research@example.org)");
    assert.equal(headers.get("Accept"), "application/json");
    return new Response("<title>EDGAR access denied</title>", {
      status: 403,
      headers: { "Content-Type": "text/html", Server: "test" },
    });
  }, { sec_identity: { project: "DCX test client", contact: "research@example.org" } });
  assert.equal(report.error, "HTTP 403: EDGAR access denied");
  assert.deepEqual(report.response_headers, { "content-type": "text/html", server: "test" });
});

test("mocked EIA request selects commercial sales for one month and supplies no key", async () => {
  const report = await mockProbe("eia", (url) => {
    assert.equal(url.hostname, "api.eia.gov");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      frequency: "monthly",
      "data[]": "sales",
      "facets[stateid][]": "AZ",
      "facets[sectorid][]": "COM",
      start: "2025-01",
      end: "2025-01",
      length: "1",
    });
    return Response.json({ error: { code: "API_KEY_MISSING" } }, { status: 403 });
  });
  assert.equal(report.status, 403);
  assert.match(report.error, /API_KEY_MISSING/);
  assert.deepEqual(report.observations, []);
});

test.skipIf(process.env.DCX_VERIFY_LIVE_FED !== "1")("real Fed retrieval matches the pinned historical values", async () => {
  const request = Buffer.from(JSON.stringify({ mode: "source_probe", source: "fed" }));
  const result = await testOracleProgramExecution(wasm, request, undefined, undefined, true);
  assert.equal(result.exitCode, 0, result.resultAsString);
  const report = JSON.parse(result.resultAsString);
  assert.equal(report.status, 200, report.error);
  assert.deepEqual(report.observations.map(({ period, value }) => [period, value]), [
    ["2024-01", "26.41"], ["2025-01", "45.34"], ["2025-02", "46.41"],
  ]);
});
