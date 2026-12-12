import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { address } from "@solana/kit";
import { CLAIM, formatAmount, UNIT } from "../lib/amounts";
import { claimTokens, initializeRun, loadSettings, loadSigner, runDirectory, type Send } from "../lib/local-run";
import { depositInstructions, placeInstruction, readAssertion, readMarket, AssertionStatus, Side } from "../lib/market";
import { replayDemo, replayStep, replaySteps } from "../lib/replay";
import { DEFAULT_RPC, DEVNET_RPC, type Cluster } from "../lib/settings";
import { connectRpc, prepare, submit, verifyCluster, type Rpc } from "../lib/transactions";

const usage = `npm run operator -- init [--rpc URL] [--yes]
npm run operator -- init --cluster devnet --run-id ID
npm run operator -- fund WALLET
npm run operator -- seed [--yes]
npm run operator -- status
npm run operator -- replay [${replaySteps.join("|")}] [--yes]
Set PRIMA_RUN_DIR to use a separate set of demo accounts.`;

async function main() {
  const { positionals: [command, step, ...extra], values } = parseArgs({
    allowPositionals: true,
    options: {
      yes: { type: "boolean" }, rpc: { type: "string" }, cluster: { type: "string" },
      "run-id": { type: "string" }, help: { type: "boolean", short: "h" },
    },
  });
  if (!command || values.help) {
    console.log(usage);
    return;
  }
  if (!["init", "fund", "seed", "status", "replay"].includes(command) || extra.length ||
      (command === "fund" && !step) ||
      (step !== undefined && command !== "fund" && (command !== "replay" || !replaySteps.some((candidate) => candidate === step))) ||
      ((values.rpc || values.cluster || values["run-id"]) && command !== "init")) {
    throw new Error(usage);
  }

  const makeSend = (rpc: Rpc, cluster: Cluster): Send => async (payer, instructions, description) => {
    const transaction = await prepare(rpc, payer, instructions);
    console.log(`${description}\nNetwork ${cluster} · fee payer ${payer.address} · simulation passed`);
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
    const cluster = values.cluster ?? "localnet";
    if (cluster !== "localnet" && cluster !== "devnet") throw new Error("Use --cluster localnet or devnet.");
    const run = values["run-id"];
    if (cluster === "devnet" && (!run || !/^[1-9][0-9]{0,19}$/.test(run) || BigInt(run) > 0xffff_ffff_ffff_ffffn)) {
      throw new Error("Devnet requires a positive --run-id that fits in a u64.");
    }
    if (cluster === "localnet" && run !== undefined) throw new Error("--run-id is only used on devnet.");
    if (!values.yes) {
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = await terminal.question(`Set up a ${cluster} demo? [y/N] `);
        if (answer.toLowerCase() !== "y") throw new Error("Setup cancelled.");
      } finally {
        terminal.close();
      }
    }
    const settings = await initializeRun(
      runDirectory(), values.rpc ?? (cluster === "devnet" ? DEVNET_RPC : DEFAULT_RPC),
      (rpc) => makeSend(rpc, cluster), cluster, BigInt(run ?? "0"),
    );
    console.log(`Market ${settings.market}\nMint   ${settings.mint}\nRPC    ${settings.rpcUrl}`);
    return;
  }

  const settings = await loadSettings();
  const rpc = connectRpc(settings.rpcUrl, settings.cluster);
  await verifyCluster(rpc, settings.cluster);
  const send = makeSend(rpc, settings.cluster);
  if (command === "fund" && step) {
    const result = await claimTokens(settings, await loadSigner("faucet"), address(step), send);
    if (result.alreadyClaimed) console.log("This wallet has already received its demo allocation.");
    return;
  }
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
    const quoteSize = state.market.maxOpenInterest;
    for (const [side, price] of [[Side.Buy, 117n], [Side.Sell, 122n]] as const) {
      const current = await readMarket(rpc, settings);
      if (current.book.orders.some((order) => order.owner === maker.address && order.side === side && order.price === price * UNIT)) continue;
      await send(maker, [await placeInstruction(settings, maker, side, price * UNIT, quoteSize)],
        `Seed a ${quoteSize}-unit ${side === Side.Buy ? "bid" : "ask"} at ${price}`);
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
