import { readFile } from "node:fs/promises";
import { testOracleProgramExecution } from "@seda-protocol/dev-tools";

const supported = ["fed", "sec", "sec_filing", "eia", "census"];
const requested = process.argv.slice(2);
const sources = requested.length ? requested : supported;
if (sources.some((source) => !supported.includes(source))) {
  throw new Error("Usage: npm run probe -- [fed] [sec] [sec_filing] [eia] [census]");
}

const wasm = await readFile(new URL("../target/wasm32-wasip1/release-wasm/dcx-seda.wasm", import.meta.url));
for (const source of sources) {
  const request = { mode: "source_probe", source };
  if (source === "sec" || source === "sec_filing") {
    request.sec_identity = {
      project: process.env.DCX_SEC_PROJECT,
      contact: process.env.DCX_SEC_CONTACT,
    };
  }
  const input = Buffer.from(JSON.stringify(request));
  // Use the official in-process VM mode so this CLI exits after the HTTP runs.
  // With no fetch override, the VM host makes the real request.
  const result = await testOracleProgramExecution(wasm, input, undefined, undefined, true);
  let report;
  try {
    report = JSON.parse(result.resultAsString);
  } catch {
    report = { source, error: result.resultAsString || result.stderr || "VM returned no probe report" };
  }
  console.log(JSON.stringify({
    environment: "local SEDA VM, real HTTP",
    exit_code: result.exitCode,
    gas_used: result.gasUsed.toString(),
    ...report,
  }));
  if (result.exitCode !== 0 || report.error) process.exitCode = 1;
}
