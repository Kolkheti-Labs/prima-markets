import { loadSettings } from "../lib/local-run";
import { devnetRehearsal } from "../lib/devnet-rehearsal";
import { DEVNET_RPC, parseSettings } from "../lib/settings";
import { TradingPage } from "./trading";
import { Logo } from "./logo";

export const dynamic = "force-dynamic";
const APP_BASE_PATH = process.env.NEXT_PUBLIC_APP_BASE_PATH ?? "";

export default async function Page() {
  if (process.env.PRIMA_DEMO_MODE === "judge" || process.env.PRIMA_DEMO_MARKET) {
    const settings = parseSettings({
      cluster: "devnet", rpcUrl: DEVNET_RPC,
      market: process.env.PRIMA_DEMO_MARKET ?? devnetRehearsal.market,
      mint: process.env.PRIMA_DEMO_MINT ?? devnetRehearsal.mint,
    });
    const links = devnetRehearsal.transactions;
    const transactions = links.flatMap(([label, value]) => value ? [{ label, signature: value }] : []);
    return <TradingPage settings={settings} demoTransactions={transactions} />;
  }
  try {
    const settings = await loadSettings();
    return <TradingPage settings={settings} />;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return <main className="shell setup">
      <span className="brand"><Logo /></span>
      <h1>Start the local market</h1>
      <p>Start the Solana validator and initialise a demo market before opening the trading page.</p>
      <code>npm run operator -- init</code>
      <a href={`${APP_BASE_PATH}/`}>Reload market</a>
    </main>;
  }
}
