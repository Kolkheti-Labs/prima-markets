import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { CLAIM, formatAmount, UNIT } from "../lib/amounts";
import { DEFAULT_RPC, claimTokens, initializeRun, loadSettings, loadSigner, runDirectory, type Send } from "../lib/local-run";
import { depositInstructions, placeInstruction, readAssertion, readMarket, AssertionStatus, Side } from "../lib/market";
import { replayDemo, replayStep, replaySteps } from "../lib/replay";
import { connectRpc, prepare, submit, type Rpc } from "../lib/transactions";

const usage = `npm run operator -- init [--rpc URL] [--yes]
npm run operator -- seed [--yes]
npm run operator -- status
npm run operator -- replay [${replaySteps.join("|")}] [--yes]
Set PRIMA_RUN_DIR to use a separate set of local demo accounts.`;

async function main() {
  const { positionals: [command, step, ...extra], values } = parseArgs({
    allowPositionals: true,
    options: { yes: { type: "boolean" }, rpc: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (!command || values.help) {
    console.log(usage);
    return;
  }
  if (!["init", "seed", "status", "replay"].includes(command) || extra.length ||
      (step !== undefined && (command !== "replay" || !replaySteps.some((candidate) => candidate === step))) ||
      (values.rpc && command !== "init")) {
    throw new Error(usage);
  }

  const makeSend = (rpc: Rpc): Send => async (payer, instructions, description) => {
    const transaction = await prepare(rpc, payer, instructions);
    console.log(`${description}\nNetwork localnet · fee payer ${payer.address} · simulation passed`);
    if (!values.yes) {
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await terminal.question("Send transaction? [y/N] ");
        if (answer.toLowerCase() !== "y") throw new Error("Transaction cancelled.");
      } finally {
        terminal.close();
      }
    }
    const signature = await submit(rpc, transaction);
    console.log(signature);
    return signature;
  };

  if (command === "init") {
    if (!values.yes) {
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await terminal.question("Set up a fresh local demo and request test SOL for its operators? [y/N] ");
        if (answer.toLowerCase() !== "y") throw new Error("Setup cancelled.");
      } finally {
        terminal.close();
      }
    }
    const settings = await initializeRun(runDirectory(), values.rpc ?? DEFAULT_RPC, makeSend);
    console.log(`Market ${settings.market}\nMint   ${settings.mint}\nRPC    ${settings.rpcUrl}`);
    return;
  }

  const settings = await loadSettings();
  const rpc = connectRpc(settings.rpcUrl);
  const send = makeSend(rpc);
  const { book, now } = await readMarket(rpc, settings);

  if (command === "status") {
    console.log(`DCX ${formatAmount(book.mark)} · print ${book.printSeq} · open interest ${book.openInterest} · resting orders ${book.orders.length}`);
    if (book.postOnlyUntil > now) console.log(`Post-only ends in ${book.postOnlyUntil - now}s`);
    const assertion = await readAssertion(rpc, settings, book.printSeq + 1n);
    if (assertion) {
      console.log(`Next print ${AssertionStatus[assertion.status]} at ${formatAmount(assertion.assertedValue)}`);
      if (assertion.status === AssertionStatus.Pending) console.log(`Challenge deadline ${new Date(Number(assertion.challengeUntil) * 1000).toISOString()}`);
    }
    return;
  }

  if (command === "seed") {
    const [maker, faucet] = await Promise.all([loadSigner("maker"), loadSigner("faucet")]);
    const state = await readMarket(rpc, settings, maker.address);
    if (state.book.printSeq !== 0n) throw new Error("Seed liquidity before the first print.");
    if (!state.margin) {
      await claimTokens(settings, faucet, maker.address, send);
      await send(maker, await depositInstructions(settings, maker, CLAIM, false), "Deposit 1,000 test USDC for the demo maker");
    }
    for (const [side, price] of [[Side.Buy, 117n], [Side.Sell, 122n]] as const) {
      const current = await readMarket(rpc, settings);
      if (current.book.orders.some((order) => order.owner === maker.address && order.side === side && order.price === price * UNIT)) continue;
      await send(maker, [await placeInstruction(settings, maker, side, price * UNIT, 1n)],
        `Seed a one-unit ${side === Side.Buy ? "bid" : "ask"} at ${price}`);
    }
    return;
  }

  const [admin, challenger] = await Promise.all([loadSigner("admin"), loadSigner("challenger")]);
  if (step === undefined) {
    await replayDemo(rpc, settings, admin, challenger, send);
    console.log("Both DCX prints are finalised. Settle each open position from the trading page.");
    return;
  }

  const selected = replaySteps.find((candidate) => candidate === step);
  if (!selected) throw new Error(usage);
  if (!(await replayStep(rpc, settings, selected, admin, challenger, send))) console.log("This step is already complete.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
