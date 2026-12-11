export const UNIT = 1_000_000n;
export const BOND = 5_000n * UNIT;
export const CLAIM = 1_000n * UNIT;
const MAX_U64 = (1n << 64n) - 1n;

export function parseAmount(input: string): bigint {
  const value = input.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(value)) {
    throw new Error("Use a positive amount with at most six decimal places.");
  }
  const [whole, decimals = ""] = value.split(".");
  const amount = BigInt(whole) * UNIT + BigInt(decimals.padEnd(6, "0"));
  if (amount === 0n || amount > MAX_U64) throw new Error("Amount is out of range.");
  return amount;
}

export function parseSize(input: string): bigint {
  if (!/^\d+$/.test(input.trim())) throw new Error("Use a whole number of units.");
  const size = BigInt(input);
  if (size < 1n || size > (1n << 63n) - 1n) throw new Error("Size is out of range.");
  return size;
}

export function formatAmount(value: bigint): string {
  const magnitude = value < 0n ? -value : value;
  return `${value < 0n ? "−" : ""}${magnitude / UNIT}.${String(magnitude % UNIT).padStart(6, "0")}`;
}

export function pnlAtMark(size: bigint, mark: bigint, costBasis: bigint): bigint {
  return size * mark - costBasis;
}
