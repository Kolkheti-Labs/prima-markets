import { address } from "@solana/kit";
import { claimTokens, loadSettings, loadSigner } from "../../../lib/local-run";
import { localRpcUrl } from "../../../lib/settings";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (process.env.PRIMA_DEMO_MARKET) return Response.json({ error: "The hosted market is read-only." }, { status: 403 });
  try {
    // Next may canonicalise Request.url to localhost even when the browser used 127.0.0.1.
    const host = request.headers.get("host");
    if (request.headers.get("origin") !== localRpcUrl(`http://${host}`)) throw new Error("Origin mismatch");
  } catch {
    return Response.json({ error: "The faucet is only available from the local trading page." }, { status: 403 });
  }

  let owner;
  let market: unknown;
  try {
    const body = await request.json();
    if (typeof body.wallet !== "string") throw new Error("Missing wallet");
    owner = address(body.wallet);
    market = body.market;
  } catch {
    return Response.json({ error: "Enter a valid Solana wallet address." }, { status: 400 });
  }

  try {
    const [settings, faucet] = await Promise.all([loadSettings(), loadSigner("faucet")]);
    if (settings.market !== market) {
      return Response.json({ error: "The local market changed. Reload the trading page." }, { status: 409 });
    }
    return Response.json(await claimTokens(settings, faucet, owner));
  } catch (error) {
    console.error("Local faucet request failed", error);
    return Response.json({ error: "The local faucet could not confirm this claim. Check the local validator and try again." }, { status: 503 });
  }
}
