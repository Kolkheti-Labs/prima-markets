import { devnetRehearsal } from "../../lib/devnet-rehearsal";
import { DEVNET_RPC, parseSettings } from "../../lib/settings";
import { TradingPage } from "../trading";
import { Logo } from "../logo";

export const dynamic = "force-dynamic";
const APP_BASE_PATH = process.env.NEXT_PUBLIC_APP_BASE_PATH ?? "";

export default function TradePage() {
  const market = process.env.PRIMA_TRADER_MARKET;
  const mint = process.env.PRIMA_TRADER_MINT;
  if (!market || !mint) return <main className="shell setup">
    <a className="brand" href={`${APP_BASE_PATH}/`}><Logo /></a>
    <span className="eyebrow">Trader mode · devnet</span>
    <h1>Trader sandbox is not ready</h1>
    <p>The recorded judge market is isolated from trading. A presenter must prepare a separate market before visitors can submit transactions.</p>
    <p>Test USDC is distributed by the presenter from the local operator CLI. This page has no public faucet or server-held signing key.</p>
    <a className="button" href={`${APP_BASE_PATH}/`}>Open the judge walkthrough</a>
  </main>;
  if (market === devnetRehearsal.market) return <main className="shell setup">
    <a className="brand" href={`${APP_BASE_PATH}/`}><Logo /></a>
    <span className="eyebrow">Trader mode · devnet</span>
    <h1>This market is reserved for the judge replay</h1>
    <p>Configure Trader mode with a different devnet market address so visitor orders cannot change the recorded rehearsal.</p>
    <a className="button" href={`${APP_BASE_PATH}/`}>Open the judge walkthrough</a>
  </main>;

  const settings = parseSettings({ cluster: "devnet", rpcUrl: DEVNET_RPC, market, mint });
  return <TradingPage settings={settings} mode="trader" />;
}
