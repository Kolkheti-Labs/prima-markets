import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSigner, type TransactionSigner } from "@solana/kit";
import { fetchToken, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { BOND, CLAIM, pnlAtMark, UNIT } from "../lib/amounts";
import { getCancelOrderInstruction } from "../lib/generated/clearing";
import { claimTokens, initializeRun, loadSettings, loadSigner, runDirectory, type Send } from "../lib/local-run";
import {
  depositInstructions, marketAccounts, placeInstruction, printAccounts, readAssertion, readMarket,
  settleInstruction, Side, takeInstruction, tokenAddress, traderAccounts,
} from "../lib/market";
import { replayStep, type replaySteps } from "../lib/replay";
import { connectRpc, prepare, submit, verifyCluster, type Rpc } from "../lib/transactions";
import type { Settings } from "../lib/settings";

function makeSend(rpc: Rpc): Send {
  return async (payer, instructions, label) => {
    const signature = await submit(rpc, await prepare(rpc, payer, instructions));
    console.log(`${label} · ${signature}`);
    return signature;
  };
}

async function waitForClock(rpc: Rpc, settings: Settings, deadline: bigint) {
  for (let attempt = 0; attempt < 95; attempt += 1) {
    if ((await readMarket(rpc, settings)).now >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`${settings.cluster} clock did not reach the deadline.`);
}

async function checkPosition(rpc: Rpc, settings: Settings, trader: TransactionSigner, size: bigint, pnl: bigint) {
  const { margin } = await readMarket(rpc, settings, trader.address);
  assert(margin);
  assert.equal(margin.size, size);
  assert.equal(margin.realisedPnl, pnl);
  assert.equal(margin.collateral, CLAIM + pnl);
  assert.equal(margin.bidReserve + margin.askReserve, 0n);
}

async function main() {
  const [option, ...extra] = process.argv.slice(2);
  if (extra.length || (option !== undefined && option !== "--devnet")) throw new Error("Use npm run test:local or npm run test:devnet.");
  const onDevnet = option === "--devnet";
  if (onDevnet && !process.env.PRIMA_RUN_DIR) throw new Error("Set PRIMA_RUN_DIR to a fresh, initialized devnet run.");
  const directory = onDevnet ? runDirectory() : await mkdtemp(join(tmpdir(), "prima-smoke-"));
  const settings = onDevnet ? await loadSettings(directory)
    : await initializeRun(directory, process.env.PRIMA_SMOKE_RPC ?? "http://127.0.0.1:8899", makeSend);
  if (settings.cluster !== (onDevnet ? "devnet" : "localnet")) throw new Error("Rehearsal mode does not match the configured cluster.");
  const rpc = connectRpc(settings.rpcUrl, settings.cluster);
  await verifyCluster(rpc, settings.cluster);
  if (onDevnet) {
    const { book } = await readMarket(rpc, settings);
    if (book.printSeq !== 0n || book.orders.length !== 0 || book.openInterest !== 0n ||
        await readAssertion(rpc, settings, 1n)) throw new Error("Use an unused devnet demo market for the rehearsal.");
  }
  const send = onDevnet ? async (...[payer, instructions, label]: Parameters<Send>) => {
    const transaction = await prepare(rpc, payer, instructions);
    console.log(`${label} · devnet · fee payer ${payer.address} · simulation passed`);
    const signature = await submit(rpc, transaction);
    console.log(`${label} · ${signature}`);
    return signature;
  } : makeSend(rpc);
  const [admin, challenger, faucet, alice, bob] = await Promise.all([
    loadSigner("admin", directory), loadSigner("challenger", directory), loadSigner("faucet", directory),
    generateKeyPairSigner(), generateKeyPairSigner(),
  ]);
  const replay = (step: typeof replaySteps[number]) => replayStep(rpc, settings, step, admin, challenger, send);

  for (const trader of [alice, bob]) {
    assert.equal((await claimTokens(settings, faucet, trader.address, send)).alreadyClaimed, false);
    await send(trader, await depositInstructions(settings, trader, CLAIM, false), "Deposit demo collateral");
    assert.equal((await claimTokens(settings, faucet, trader.address, send)).alreadyClaimed, true);
  }

  await send(bob, [await placeInstruction(settings, bob, Side.Sell, 120n * UNIT, 1n)], "Post ask at 120");
  const [offer] = (await readMarket(rpc, settings)).book.orders;
  await send(alice, [await takeInstruction(settings, alice, offer, 120n * UNIT, 1n)], "Take ask at 120");
  await send(bob, [await placeInstruction(settings, bob, Side.Sell, 152n * UNIT, 1n)], "Leave an ask for the book reset");

  await replay("jan-assert");
  const january = await readAssertion(rpc, settings, 1n);
  assert(january);
  await waitForClock(rpc, settings, january.challengeUntil);
  await replay("jan-finalise");

  const first = await readMarket(rpc, settings, alice.address);
  assert.equal(first.book.mark, 149_946_197n);
  assert.equal(first.book.orders.length, 0);
  assert.equal(first.book.openInterest, 1n);
  assert(first.margin);
  assert.equal(first.margin.realisedPnl, 0n);
  assert.equal(pnlAtMark(first.margin.size, first.book.mark, first.margin.costBasis), 29_946_197n);
  for (const [trader, size] of [[alice, 1n], [bob, -1n]] as const) {
    await send(trader, [await settleInstruction(settings, trader.address)], "Settle January");
    await checkPosition(rpc, settings, trader, size, size * 29_946_197n);
  }

  await send(bob, [await placeInstruction(settings, bob, Side.Sell, 152n * UNIT, 1n)], "Post a new ask during post-only");
  const [postOnlyOffer] = (await readMarket(rpc, settings)).book.orders;
  const takeAfterPrint = await takeInstruction(settings, alice, postOnlyOffer, 152n * UNIT, 1n);
  await assert.rejects(prepare(rpc, alice, [takeAfterPrint]), /PostOnlyWindow/);
  await waitForClock(rpc, settings, first.book.postOnlyUntil);
  // A successful simulation proves matching has resumed without changing the demo positions.
  await prepare(rpc, alice, [takeAfterPrint]);

  await replay("feb-assert");
  await replay("feb-challenge");
  await replay("feb-resolve");
  await replay("feb-finalise");
  assert.equal(await replay("feb-finalise"), undefined);

  const final = await readMarket(rpc, settings);
  assert.equal(final.book.mark, 149_154_611n);
  assert.equal(final.book.orders.length, 0);
  assert.equal(final.book.openInterest, 1n);
  for (const [trader, size] of [[alice, 1n], [bob, -1n]] as const) {
    await send(trader, [await settleInstruction(settings, trader.address)], "Settle February");
    await checkPosition(rpc, settings, trader, size, size * 29_154_611n);
  }

  const confirmed = { commitment: "confirmed" } as const;
  const collateralVault = await fetchToken(rpc, (await marketAccounts(settings)).vault, confirmed);
  assert.equal(collateralVault.data.amount, 2n * CLAIM);
  const winner = await fetchToken(rpc, await tokenAddress(settings.mint, challenger.address), confirmed);
  assert.equal(winner.programAddress, TOKEN_PROGRAM_ADDRESS);
  assert.equal(winner.data.amount, 2n * BOND);
  for (const seq of [1n, 2n]) {
    const { bondVault } = await printAccounts(settings, seq);
    assert.equal((await fetchToken(rpc, bondVault, confirmed)).data.amount, 0n);
  }
  // Removed orders cannot be cancelled against the cleared book.
  await assert.rejects(prepare(rpc, bob, [getCancelOrderInstruction({
    ...await traderAccounts(settings, bob.address), owner: bob, orderId: postOnlyOffer.id,
  })]), /OrderNotFound/);

  console.log(`Verified both prints, position sizes, post-only matching, collateral conservation, and the 10,000 test USDC payout on ${settings.cluster}.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
