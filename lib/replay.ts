import type { TransactionSigner } from "@solana/kit";
import { fetchSysvarClock } from "@solana/sysvars";
import { UNIT } from "./amounts";
import { prints } from "./fixture";
import {
  getAssertPrintInstruction, getChallengeInstruction, getFinaliseInstruction, getResolveInstruction,
} from "./generated/truth";
import type { Send } from "./local-run";
import { AssertionStatus, printAccounts, readAssertion, readMarket, tokenAddress } from "./market";
import type { Settings } from "./settings";
import type { Rpc } from "./transactions";

export const replaySteps = ["jan-assert", "jan-finalise", "feb-assert", "feb-challenge", "feb-resolve", "feb-finalise"] as const;
type Step = typeof replaySteps[number];

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function replayDemo(
  rpc: Rpc, settings: Settings, admin: TransactionSigner, challenger: TransactionSigner, send: Send,
) {
  for (const step of replaySteps) {
    if (step === "jan-finalise") {
      const january = await readAssertion(rpc, settings, prints[1].sequence);
      if (january?.status === AssertionStatus.Pending) {
        let now = (await fetchSysvarClock(rpc, { commitment: "confirmed" })).unixTimestamp;
        if (now < january.challengeUntil) {
          console.log(`Waiting ${january.challengeUntil - now}s for January's challenge window.`);
          const timeout = Date.now() + 90_000;
          while (now < january.challengeUntil && Date.now() < timeout) {
            await pause(1_000);
            now = (await fetchSysvarClock(rpc, { commitment: "confirmed" })).unixTimestamp;
          }
          if (now < january.challengeUntil) throw new Error(`The validator clock did not reach January's deadline. Check ${settings.cluster} and rerun replay.`);
        }
      }
    }

    const signature = await replayStep(rpc, settings, step, admin, challenger, send);
    // Leave each transition visible across the trading page's two-second refresh interval.
    if (signature && step !== "jan-assert" && step !== "feb-finalise") await pause(4_000);
  }
}

export async function replayStep(
  rpc: Rpc, settings: Settings, step: Step, admin: TransactionSigner, challenger: TransactionSigner, send: Send,
): Promise<string | undefined> {
  const january = step.startsWith("jan");
  const { sequence: seq, value, period } = prints[january ? 1 : 2];
  const proposed = january ? value : value + UNIT;
  const [{ book, market, now }, assertion, accounts] = await Promise.all([
    readMarket(rpc, settings), readAssertion(rpc, settings, seq), printAccounts(settings, seq),
  ]);
  if (market.admin !== admin.address) throw new Error("This replay requires the market admin.");
  if (assertion && (assertion.asserter !== admin.address || assertion.assertedValue !== proposed)) {
    throw new Error(`Sequence ${seq} already has a different assertion. Start a fresh run.`);
  }
  if (assertion?.status === AssertionStatus.Finalised) {
    if (assertion.finalValue !== value || (!january && assertion.challenger !== challenger.address)) {
      throw new Error(`Sequence ${seq} finalised outside the expected replay.`);
    }
    return;
  }
  if (book.printSeq !== seq - 1n) throw new Error(`Finalise sequence ${seq - 1n} before replaying ${period}.`);

  switch (step) {
    case "jan-assert":
    case "feb-assert":
      if (assertion) return;
      return send(admin, [getAssertPrintInstruction({
        ...accounts, asserter: admin, seq, value: proposed,
        asserterTokens: await tokenAddress(settings.mint, admin.address),
      })], `Assert ${period} at ${proposed} millionths and escrow 5,000 test USDC`);

    case "jan-finalise":
      if (assertion?.status !== AssertionStatus.Pending) throw new Error("January must have an unchallenged assertion.");
      if (now < assertion.challengeUntil) throw new Error(`January can finalise in ${assertion.challengeUntil - now}s.`);
      return send(admin, [getFinaliseInstruction({
        ...accounts, winnerTokens: await tokenAddress(settings.mint, admin.address),
      })], "Finalise January and refund the asserter's 5,000 test USDC");

    case "feb-challenge":
      if (!assertion) throw new Error("Assert February first.");
      if (assertion.status !== AssertionStatus.Pending) {
        if (assertion.challenger === challenger.address) return;
        throw new Error("February already has a different challenger.");
      }
      if (now >= assertion.challengeUntil) throw new Error("February's challenge window expired. Start a fresh run.");
      return send(challenger, [getChallengeInstruction({
        ...accounts, challenger, challengerTokens: await tokenAddress(settings.mint, challenger.address),
      })], "Challenge February and escrow another 5,000 test USDC");

    case "feb-resolve":
      if (assertion?.challenger !== challenger.address) throw new Error("Challenge February with the configured challenger first.");
      if (assertion.status === AssertionStatus.Resolved) {
        if (assertion.finalValue === value) return;
        throw new Error("February was resolved at a different value.");
      }
      if (assertion.status !== AssertionStatus.Disputed) throw new Error("February must be disputed before resolution.");
      return send(admin, [getResolveInstruction({ ...accounts, admin, correctValue: value })],
        `Resolve February at ${value} millionths`);

    case "feb-finalise":
      if (assertion?.status !== AssertionStatus.Resolved || assertion.finalValue !== value ||
          assertion.challenger !== challenger.address) throw new Error("Resolve February at the fixture price first.");
      return send(admin, [getFinaliseInstruction({
        ...accounts, winnerTokens: await tokenAddress(settings.mint, challenger.address),
      })], "Finalise February and pay 10,000 test USDC to the challenger");
  }
}
