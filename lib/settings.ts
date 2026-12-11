import { address, type Address } from "@solana/kit";

export type Settings = { rpcUrl: string; market: Address; mint: Address };
export const DEFAULT_RPC = "http://127.0.0.1:8899";

export function localRpcUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ||
      parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error("Use a loopback HTTP Solana RPC URL.");
  }
  return parsed.origin;
}

export function parseSettings(raw: { rpcUrl: string; market: string; mint: string }): Settings {
  return { rpcUrl: localRpcUrl(raw.rpcUrl), market: address(raw.market), mint: address(raw.mint) };
}
