import {
  fetchEncodedAccount, fetchEncodedAccounts, type Address,
  type MaybeEncodedAccount, type ReadonlyUint8Array, type TransactionSigner,
} from "@solana/kit";
import { fetchSysvarClock } from "@solana/sysvars";
import { findAssociatedTokenPda, getTokenDecoder, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import * as clearing from "./generated/clearing";
import * as truth from "./generated/truth";
import * as venue from "./generated/venue";
import type { Settings } from "./settings";
import type { Rpc } from "./transactions";

export { Side } from "./generated/clearing";
export { AssertionStatus } from "./generated/truth";
export type { Assertion } from "./generated/truth";
type Order = clearing.Order;
const confirmed = { commitment: "confirmed" } as const;

export function decodeChecked<T>(
  account: MaybeEncodedAccount, program: Address, discriminator: ReadonlyUint8Array,
  decoder: { decode(data: ReadonlyUint8Array): T },
): T | undefined {
  if (!account.exists) return undefined;
  if (account.programAddress !== program || account.executable ||
      account.data.length < discriminator.length ||
      discriminator.some((value, index) => account.data[index] !== value)) {
    throw new Error(`Invalid account data at ${account.address}.`);
  }
  return decoder.decode(account.data);
}

export const tokenAddress = async (mint: Address, owner: Address) =>
  (await findAssociatedTokenPda({ mint, owner, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
export const marginAddress = async (market: Address, owner: Address) =>
  (await clearing.findMarginPda({ market, owner }))[0];

export async function marketAccounts(settings: Settings) {
  const { market, mint } = settings;
  const [[book], [vault]] = await Promise.all([
    clearing.findBookPda({ market }), clearing.findVaultPda({ market }),
  ]);
  return { market, mint, book, vault };
}

export async function traderAccounts(settings: Settings, owner: Address) {
  const [accounts, margin, traderTokens] = await Promise.all([
    marketAccounts(settings), marginAddress(settings.market, owner), tokenAddress(settings.mint, owner),
  ]);
  return { ...accounts, margin, traderTokens };
}

export async function printAccounts(settings: Settings, seq: bigint) {
  const [accounts, [assertion]] = await Promise.all([
    marketAccounts(settings), truth.findAssertionPda({ market: settings.market, seq }),
  ]);
  const [bondVault] = await truth.findBondVaultPda({ assertion });
  return { ...accounts, assertion, bondVault };
}

export async function readAssertion(rpc: Rpc, settings: Settings, seq: bigint) {
  const { assertion } = await printAccounts(settings, seq);
  const account = await fetchEncodedAccount(rpc, assertion, confirmed);
  const data = decodeChecked(account, truth.TRUTH_PROGRAM_ADDRESS, truth.ASSERTION_DISCRIMINATOR, truth.getAssertionDecoder());
  if (data && (data.market !== settings.market || data.seq !== seq)) throw new Error("Assertion does not match this market.");
  return data;
}

export async function readMarket(rpc: Rpc, settings: Settings, owner?: Address) {
  const accounts = await marketAccounts(settings);
  const trader = owner ? await traderAccounts(settings, owner) : undefined;
  const addresses = trader
    ? [accounts.market, accounts.book, trader.margin, trader.traderTokens]
    : [accounts.market, accounts.book];
  const [encoded, clock] = await Promise.all([
    fetchEncodedAccounts(rpc, addresses, confirmed), fetchSysvarClock(rpc, confirmed),
  ]);
  const market = decodeChecked(encoded[0], venue.VENUE_PROGRAM_ADDRESS, venue.MARKET_DISCRIMINATOR, venue.getMarketDecoder());
  const book = decodeChecked(encoded[1], clearing.CLEARING_PROGRAM_ADDRESS, clearing.BOOK_DISCRIMINATOR, clearing.getBookDecoder());
  if (!market || !book || market.mint !== settings.mint || book.market !== settings.market || book.orders.length > 32) {
    throw new Error("The configured DCX market is unavailable on this validator.");
  }
  const margin = trader
    ? decodeChecked(encoded[2], clearing.CLEARING_PROGRAM_ADDRESS, clearing.MARGIN_DISCRIMINATOR, clearing.getMarginDecoder())
    : undefined;
  if (margin && (margin.owner !== owner || margin.market !== settings.market)) throw new Error("Margin does not match this wallet.");
  const tokens = trader ? decodeChecked(encoded[3], TOKEN_PROGRAM_ADDRESS, new Uint8Array(), getTokenDecoder()) : undefined;
  if (tokens && (tokens.owner !== owner || tokens.mint !== settings.mint)) throw new Error("Token account does not match this wallet.");
  return { market, book, margin, tokens, now: clock.unixTimestamp };
}

export function sortedOrders(orders: readonly Order[], side: clearing.Side): Order[] {
  return orders.filter((order) => order.side === side).sort((a, b) => {
    if (a.price === b.price) return a.id < b.id ? -1 : a.id === b.id ? 0 : 1;
    return (side === clearing.Side.Buy ? a.price > b.price : a.price < b.price) ? -1 : 1;
  });
}

export async function depositInstructions(settings: Settings, owner: TransactionSigner, amount: bigint, hasMargin: boolean) {
  const accounts = { ...await traderAccounts(settings, owner.address), owner };
  const deposit = clearing.getDepositInstruction({ ...accounts, amount });
  return hasMargin ? [deposit] : [clearing.getInitializeMarginInstruction(accounts), deposit];
}

export async function withdrawInstruction(settings: Settings, owner: TransactionSigner, amount: bigint) {
  const accounts = await traderAccounts(settings, owner.address);
  return clearing.getWithdrawInstruction({ ...accounts, owner, amount });
}

export async function placeInstruction(settings: Settings, owner: TransactionSigner, side: clearing.Side, price: bigint, size: bigint) {
  return clearing.getPlaceLimitInstruction({ ...await traderAccounts(settings, owner.address), owner, side, price, size });
}

export async function takeInstruction(settings: Settings, owner: TransactionSigner, order: Order, limitPrice: bigint, size: bigint) {
  const accounts = await traderAccounts(settings, owner.address);
  return clearing.getTakeOrderInstruction({
    ...accounts, owner, maker: await marginAddress(settings.market, order.owner),
    taker: accounts.margin, side: order.side === clearing.Side.Buy ? clearing.Side.Sell : clearing.Side.Buy,
    limitPrice, size, expectedOrderId: order.id,
  });
}

export async function cancelInstruction(settings: Settings, owner: TransactionSigner, orderId: bigint) {
  return clearing.getCancelOrderInstruction({ ...await traderAccounts(settings, owner.address), owner, orderId });
}

export async function settleInstruction(settings: Settings, owner: Address) {
  return clearing.getSettlePositionInstruction(await traderAccounts(settings, owner));
}
