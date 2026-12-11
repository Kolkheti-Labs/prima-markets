import { loadSettings } from "../lib/local-run";
import { TradingPage } from "./trading";

export const dynamic = "force-dynamic";

export default async function Page() {
  try {
    const settings = await loadSettings();
    return <TradingPage settings={settings} />;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return <main className="shell setup">
      <span className="brand">Prima Markets</span>
      <h1>Start the local market</h1>
      <p>Start the Solana validator and initialise a demo market before opening the trading page.</p>
      <code>npm run operator -- init</code>
      <a href="/">Reload market</a>
    </main>;
  }
}
