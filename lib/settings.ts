import { address, type Address } from "@solana/kit";

export type Cluster = "localnet" | "devnet";
export type Settings = { cluster: Cluster; rpcUrl: string; market: Address; mint: Address };
export const DEFAULT_RPC = "http://127.0.0.1:8899";
export const DEVNET_RPC = "https://api.devnet.solana.com";
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

export function localRpcUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ||
      parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error("Use a loopback HTTP Solana RPC URL.");
  }
  return parsed.origin;
}

export function clusterRpcUrl(url: string, cluster: Cluster): string {
  if (cluster === "localnet") return localRpcUrl(url);
  if (url !== DEVNET_RPC && url !== `${DEVNET_RPC}/`) throw new Error("Use the public Solana devnet RPC URL.");
  return DEVNET_RPC;
}

export function parseSettings(raw: { cluster?: unknown; rpcUrl: string; market: string; mint: string }): Settings {
  const cluster = raw.cluster ?? "localnet";
  if (cluster !== "localnet" && cluster !== "devnet") throw new Error("Use localnet or devnet.");
  return { cluster, rpcUrl: clusterRpcUrl(raw.rpcUrl, cluster), market: address(raw.market), mint: address(raw.mint) };
}
