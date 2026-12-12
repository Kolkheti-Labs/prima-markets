import assert from "node:assert/strict";
import { test } from "node:test";
import { address, generateKeyPairSigner, lamports, type MaybeEncodedAccount } from "@solana/kit";
import { formatAmount, parseAmount, parseSize, pnlAtMark } from "../lib/amounts";
import { BOOK_DISCRIMINATOR, CLEARING_PROGRAM_ADDRESS, getBookDecoder, getBookEncoder, getTakeOrderInstructionDataDecoder } from "../lib/generated/clearing";
import { VENUE_PROGRAM_ADDRESS } from "../lib/generated/venue";
import { decodeChecked, printAccounts, Side, sortedOrders, takeInstruction } from "../lib/market";
import { DEVNET_RPC, localRpcUrl, parseSettings } from "../lib/settings";

const market = address("11111111111111111111111111111111");
const settings = parseSettings({ market, mint: CLEARING_PROGRAM_ADDRESS, rpcUrl: "http://127.0.0.1:8899" });

test("keeps old run files on localnet and requires an explicit devnet RPC", () => {
  assert.equal(settings.cluster, "localnet");
  assert.equal(parseSettings({ ...settings, cluster: "devnet", rpcUrl: DEVNET_RPC }).cluster, "devnet");
  assert.throws(() => parseSettings({ ...settings, rpcUrl: DEVNET_RPC }));
  assert.throws(() => parseSettings({ ...settings, cluster: "devnet", rpcUrl: "https://api.mainnet-beta.solana.com" }));
});

test("keeps fixed-point values exact and rejects values outside the wire format", () => {
  assert.equal(parseAmount("149.946197"), 149_946_197n);
  assert.equal(formatAmount(-29_154_611n), "−29.154611");
  for (const invalid of ["1.0000001", "1e3", "-10", "0", "18446744073710"]) {
    assert.throws(() => parseAmount(invalid));
  }
  assert.throws(() => parseSize("1.5"));
  assert.equal(pnlAtMark(-1n, 149_154_611n, -120_000_000n), -29_154_611n);
  assert.throws(() => localRpcUrl("https://api.mainnet-beta.solana.com"));
});

test("decodes a program account and rejects mismatched owners or account headers", () => {
  const data = getBookEncoder().encode({
    market, mark: 149_946_197n, printSeq: 1n, postOnlyUntil: 60n, openInterest: 1n, nextOrderId: 3n, orders: [],
  });
  const account: MaybeEncodedAccount = {
    address: market, exists: true, data: new Uint8Array(data), programAddress: CLEARING_PROGRAM_ADDRESS,
    executable: false, space: BigInt(data.length), lamports: lamports(0n),
  };
  assert.equal(decodeChecked(account, CLEARING_PROGRAM_ADDRESS, BOOK_DISCRIMINATOR, getBookDecoder())?.mark, 149_946_197n);
  assert.throws(() => decodeChecked({ ...account, programAddress: VENUE_PROGRAM_ADDRESS }, CLEARING_PROGRAM_ADDRESS, BOOK_DISCRIMINATOR, getBookDecoder()), /Invalid account/);
  assert.throws(() => decodeChecked({ ...account, data: new Uint8Array(7) }, CLEARING_PROGRAM_ADDRESS, BOOK_DISCRIMINATOR, getBookDecoder()), /Invalid account/);
});

test("a take carries the displayed best order ID and uses the maker's margin", async () => {
  const taker = await generateKeyPairSigner();
  const orders = [
    { owner: market, price: 121_000_000n, id: 1n, side: Side.Sell, size: 1n },
    { owner: market, price: 120_000_000n, id: 3n, side: Side.Sell, size: 1n },
    { owner: market, price: 120_000_000n, id: 2n, side: Side.Sell, size: 1n },
  ];
  const [best] = sortedOrders(orders, Side.Sell);
  assert.equal(best.id, 2n);
  const instruction = await takeInstruction(settings, taker, best, 120_000_000n, 1n);
  assert.equal(getTakeOrderInstructionDataDecoder().decode(instruction.data).expectedOrderId, 2n);
  assert.notEqual(instruction.accounts[3].address, instruction.accounts[4].address);
  assert.notEqual((await printAccounts(settings, 1n)).assertion, (await printAccounts(settings, 2n)).assertion);
});
