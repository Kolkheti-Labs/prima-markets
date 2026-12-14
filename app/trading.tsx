"use client";

import { address, createClient, isTransactionModifyingSigner, isTransactionPartialSigner, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { walletSigner } from "@solana/kit-plugin-wallet";
import { useConnect, useConnectedWallet, useDisconnect, useWallets } from "@solana/kit-plugin-wallet/react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatAmount, parseAmount, parseSize, pnlAtMark } from "../lib/amounts";
import { prints, sources } from "../lib/fixture";
import {
  AssertionStatus, Side, cancelInstruction, depositInstructions, placeInstruction,
  readAssertion, readMarket, settleInstruction, sortedOrders, takeInstruction, withdrawInstruction,
  type Assertion,
} from "../lib/market";
import type { Settings } from "../lib/settings";
import { connectRpc, prepare, submit, verifyCluster } from "../lib/transactions";
import { Logo } from "./logo";

type Snapshot = Awaited<ReturnType<typeof readMarket>> & { pending?: Assertion; latest?: Assertion; january?: Assertion };
type Review = { label: string; transaction: Awaited<ReturnType<typeof prepare>> };
type Notice = { text: string; error?: boolean; signature?: string };

const APP_BASE_PATH = process.env.NEXT_PUBLIC_APP_BASE_PATH ?? "";
const SHOW_TRADER_LINK = process.env.NEXT_PUBLIC_SHOW_TRADER_LINK !== "false";
const appPath = (path: string) => `${APP_BASE_PATH}${path}`;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const shortAddress = (address: Address) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const periodName = (seq: bigint) => {
  const period = prints.find((print) => print.sequence === seq)?.period;
  return period ? new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${period}-01T00:00:00Z`)) : `Print ${seq}`;
};
const duration = (remaining: bigint) => `${remaining / 60n}:${String(remaining % 60n).padStart(2, "0")}`;

type DemoTransaction = { label: string; signature: string };

const replaySteps = [
  { title: "Fund the traders", text: "Three participants deposit 1,000 test USDC each as market collateral. Test tokens and this historical DCX replay are not live funds or a live economic feed.", links: ["Flat trader deposit", "Short trader deposit", "Long trader deposit"] },
  { title: "A maker posts an ask", text: "The short trader rests an ask to sell one contract at 120. The order reserves collateral while it waits in the book.", links: ["Resting ask at 120"] },
  { title: "The trade opens", text: "The long trader takes the ask. One trade creates equal and opposite positions: long +1 and short −1, with a 120 entry price.", links: ["Opening trade"] },
  { title: "January is proposed", text: "The asserter proposes the January 2025 DCX reading of 149.946197 and escrows a 5,000 test USDC bond. A proposal does not move the market mark.", links: ["January assertion"] },
  { title: "January finalises", text: "No one challenges January before its deadline, so the assertion finalises and the asserter's bond is returned. The order book resets, while the open long and short positions carry through with +29.946197 and −29.946197 unrealised P&L.", links: ["January finalization"] },
  { title: "February is proposed", text: "The asserter proposes February at 150.154611 and escrows a new 5,000 test USDC bond. The market mark remains January's final price until the assertion is finalised.", links: ["February assertion"] },
  { title: "A trader challenges", text: "A challenger disputes the proposal and escrows a matching 5,000 test USDC bond. The market waits for the dispute to be resolved.", links: ["February challenge"] },
  { title: "The assertion is corrected", text: "The resolver selects 149.154611, correcting the proposed value. Resolution records the outcome; finalisation is still needed before Clearing updates the mark.", links: ["February correction"] },
  { title: "February finalises", text: "Finalisation publishes the corrected mark to Clearing, pays the 10,000 test USDC bond pool to the successful challenger, and starts the post-only window.", links: ["February finalization"] },
  { title: "Positions settle", text: "Both sides settle against the final mark. The long realises +29.154611 and the short −29.154611 test USDC; their gains and losses offset.", links: ["Long settlement", "Short settlement"] },
] as const;

const replayPrices = [100_000_000n, 100_000_000n, 120_000_000n, 120_000_000n,
  149_946_197n, 149_946_197n, 149_946_197n, 149_946_197n, 149_154_611n, 149_154_611n];

type DisplayOrder = { id: bigint; price: bigint; size: bigint; owner?: string };

export function TradingPage({ settings, demoTransactions, mode }: {
  settings: Settings; demoTransactions?: DemoTransaction[]; mode?: "judge" | "trader";
}) {
  const readOnly = demoTransactions !== undefined;
  const network = settings.cluster === "devnet" ? "Devnet" : "Localnet";
  const [client] = useState(() => createClient().use(walletSigner({ chain: `solana:${settings.cluster}` })));
  const wallets = useWallets(client);
  const walletConnection = useConnectedWallet(client);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  // Wallets may register before hydration, while the server always renders disconnected.
  const connected = ready && !readOnly ? walletConnection : null;
  const connect = useConnect(client);
  const disconnect = useDisconnect(client);
  const [walletError, setWalletError] = useState("");
  const owner = connected ? address(connected.account.address) : undefined;
  const signer = connected?.signer;
  const usableSigner = signer && connected.supportedTransactionVersions.has("legacy") &&
    (isTransactionModifyingSigner(signer) || isTransactionPartialSigner(signer)) ? signer : undefined;

  async function changeWallet(action: () => Promise<unknown>) {
    setWalletError("");
    try { await action(); } catch (error) { setWalletError(errorMessage(error)); }
  }

  return <main className="shell">
    <header className="topbar" id="top">
      <a className="brand" href={appPath("/")}><Logo /></a>
      <div className="connection">
        <span className="network"><i aria-hidden="true" />{network}</span>
        {demoTransactions !== undefined && SHOW_TRADER_LINK ? <a className="button compact" href={appPath("/trade/")}>Try trader mode</a>
          : mode === "trader" && <a className="button compact" href={appPath("/")}>Judge walkthrough</a>}
        {readOnly ? null : connected ? <>
          <span className="wallet-address" title={connected.account.address}>{shortAddress(address(connected.account.address))}</span>
          <button className="button compact" onClick={() => void changeWallet(() => disconnect.dispatchAsync())}>Disconnect</button>
        </> : !ready ? <span className="muted">Finding wallets…</span> : wallets.length > 0 ? <>
          {wallets.map((wallet) => <button className="button compact" key={wallet.name} disabled={connect.isRunning}
            onClick={() => void changeWallet(() => connect.dispatchAsync(wallet))}>Connect {wallet.name}</button>)}
        </> : <span className="muted">No {settings.cluster} wallet detected</span>}
      </div>
    </header>
    {walletError && <p role="alert" className="notice error">{walletError}</p>}
    {connected && !usableSigner && <p className="notice error">This account needs {settings.cluster} legacy transaction signing to trade.</p>}
    <TradingDesk key={connected?.account.address ?? "read-only"} settings={settings}
      owner={owner} signer={usableSigner} demoTransactions={demoTransactions} mode={mode} />
  </main>;
}

function TradingDesk({ settings, owner, signer, demoTransactions, mode }: {
  settings: Settings; owner?: Address; signer?: TransactionSigner; demoTransactions?: DemoTransaction[]; mode?: "judge" | "trader";
}) {
  const rpc = useMemo(() => connectRpc(settings.rpcUrl, settings.cluster), [settings.rpcUrl, settings.cluster]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [rpcError, setRpcError] = useState("");
  const [liveUnavailable, setLiveUnavailable] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [review, setReview] = useState<Review>();
  const [working, setWorking] = useState(false);
  const [collateral, setCollateral] = useState("1000");
  const [withdrawAmount, setWithdrawAmount] = useState("100");
  const [side, setSide] = useState(Side.Buy);
  const [orderMode, setOrderMode] = useState<"limit" | "take">(mode === "trader" ? "take" : "limit");
  const [price, setPrice] = useState("120");
  const [size, setSize] = useState("1");
  const [replayStep, setReplayStep] = useState(0);
  const request = useRef(0);
  const reviewDialog = useRef<HTMLDialogElement>(null);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const state = await readMarket(rpc, settings, owner);
      const [latest, pending, january] = await Promise.all([
        state.book.printSeq > 0n ? readAssertion(rpc, settings, state.book.printSeq) : undefined,
        readAssertion(rpc, settings, state.book.printSeq + 1n),
        demoTransactions && state.book.printSeq === 2n ? readAssertion(rpc, settings, 1n) : undefined,
      ]);
      if (id !== request.current) return;
      setSnapshot({ ...state, latest, pending, january });
      setRpcError("");
      setLiveUnavailable(false);
    } catch (error) {
      if (id === request.current) { setRpcError(errorMessage(error)); setLiveUnavailable(true); }
    }
  }, [rpc, settings, owner, demoTransactions]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), demoTransactions ? 10_000 : 2_000);
    return () => { window.clearInterval(interval); request.current += 1; };
  }, [refresh, demoTransactions]);

  useEffect(() => {
    if (!demoTransactions) return;
    const timeout = window.setTimeout(() => setLiveUnavailable(true), 12_000);
    return () => window.clearTimeout(timeout);
  }, [demoTransactions]);

  useEffect(() => {
    if (review && !reviewDialog.current?.open) reviewDialog.current?.showModal();
  }, [review]);

  async function perform(action: () => Promise<void>) {
    setWorking(true);
    setNotice(undefined);
    try { await action(); } catch (error) {
      setNotice({ text: errorMessage(error), error: true });
      void refresh();
    } finally { setWorking(false); }
  }

  async function copyWalletAddress() {
    if (!owner) return;
    try {
      await navigator.clipboard.writeText(owner);
      setNotice({ text: "Wallet address copied. Ask the demo presenter to fund it with test USDC." });
    } catch {
      setNotice({ text: `Copy this wallet address and ask the demo presenter for test USDC: ${owner}` });
    }
  }

  function reviewAction(label: string, build: () => Promise<readonly Instruction[]>) {
    if (!signer) return;
    void perform(async () => {
      await verifyCluster(rpc, settings.cluster);
      const transaction = await prepare(rpc, signer, await build());
      setReview({ label, transaction });
    });
  }

  function confirmTrade() {
    if (!review) return;
    const selected = review;
    setReview(undefined);
    void perform(async () => {
      const signature = await submit(rpc, selected.transaction);
      setNotice({ text: "Transaction confirmed.", signature });
      await refresh();
    });
  }

  function claim() {
    if (!owner) return;
    void perform(async () => {
      const response = await fetch("/api/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: owner, market: settings.market }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setNotice({ text: data.alreadyClaimed ? "This wallet has already claimed its test USDC." : "Test USDC claim confirmed.", signature: data.alreadyClaimed ? undefined : data.signature });
      await refresh();
    });
  }

  const book = snapshot?.book;
  const bids = sortedOrders(book?.orders ?? [], Side.Buy);
  const asks = sortedOrders(book?.orders ?? [], Side.Sell);
  const opposite = side === Side.Buy ? asks[0] : bids[0];
  useEffect(() => {
    if (mode === "trader" && orderMode === "take" && opposite) setPrice(formatAmount(opposite.price));
  }, [mode, orderMode, opposite?.id, opposite?.price]);
  const postOnly = snapshot && snapshot.book.postOnlyUntil > snapshot.now;
  const margin = snapshot?.margin;
  const unsettled = Boolean(margin && book && margin.lastSettledSeq < book.printSeq);
  const pendingPnl = unsettled && margin && book ? pnlAtMark(margin.size, book.mark, margin.costBasis) : 0n;
  const canAct = Boolean(signer && snapshot && !working && !rpcError && !review);

  const isReplay = demoTransactions !== undefined;
  const replay = replaySteps[replayStep];
  const displayMark = isReplay ? replayPrices[replayStep] : book?.mark;
  const displayOrders: DisplayOrder[] = isReplay
    ? replayStep === 1 ? [{ id: 1n, price: 120_000_000n, size: 1n, owner: "Short trader" }] : []
    : (book?.orders ?? []).map((order) => ({ ...order, owner: String(order.owner) }));
  const projectedBids: DisplayOrder[] = displayOrders.filter((order) => !isReplay && book?.orders.find((entry) => entry.id === order.id)?.side === Side.Buy);
  const replayAsks: DisplayOrder[] = isReplay
    ? (replayStep === 1 ? displayOrders : [])
    : displayOrders.filter((order) => book?.orders.find((entry) => entry.id === order.id)?.side === Side.Sell);
  const bidOrders = isReplay ? projectedBids : sortedOrders(book?.orders ?? [], Side.Buy).map((order) => ({ ...order, owner: String(order.owner) }));
  const askOrders = isReplay ? replayAsks : sortedOrders(book?.orders ?? [], Side.Sell).map((order) => ({ ...order, owner: String(order.owner) }));
  const replayPositionOpen = replayStep >= 2;
  const replayFullySettled = replayStep >= 9;
  const replayCollateralLong = replayFullySettled ? 1_029_154_611n : 1_000_000_000n;
  const replayCollateralShort = replayFullySettled ? 970_845_389n : 1_000_000_000n;
  const replayPending = replayStep < 4 ? 0n : replayStep < 8 ? 29_946_197n : replayStep === 8 ? 29_154_611n : 0n;
  const replayOrderReserve = replayStep === 1 ? 40_000_000n : 0n;
  const liveMark = book?.mark;
  const liveOpenInterest = book?.openInterest;
  const currentReplayAssertion = replayStep < 3 ? "No assertion yet"
    : replayStep === 3 ? "January · pending challenge window"
    : replayStep < 5 ? "January · finalised unchallenged"
    : replayStep === 5 ? "February · proposed, challengeable"
    : replayStep === 6 ? "February · disputed"
    : replayStep === 7 ? "February · corrected, awaiting finalisation"
    : "February · finalised after correction";
  const visiblePrints = isReplay ? replayStep < 4 ? [100_000_000n] : replayStep < 8
    ? [100_000_000n, 149_946_197n] : [100_000_000n, 149_946_197n, 149_154_611n]
    : prints.map((print) => print.value);
  const replaySequence = replayStep >= 8 ? 2 : replayStep >= 4 ? 1 : 0;

  function deposit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!signer || !snapshot) return;
    try {
      const amount = parseAmount(collateral);
      reviewAction(`Deposit ${formatAmount(amount)} test USDC into margin`,
        () => depositInstructions(settings, signer, amount, Boolean(snapshot.margin)));
    } catch (error) { setNotice({ text: errorMessage(error), error: true }); }
  }

  function order(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!signer || !snapshot) return;
    try {
      const limit = parseAmount(price);
      const orderSize = parseSize(size);
      const orderSide = side === Side.Buy ? "Buy" : "Sell";
      if (limit < snapshot.market.minPrice || limit > snapshot.market.maxPrice) {
        throw new Error("Enter a price within the market bounds.");
      }
      if (orderMode === "limit") {
        reviewAction(`${orderSide} ${orderSize} at a limit of ${formatAmount(limit)}`,
          async () => [await placeInstruction(settings, signer, side, limit, orderSize)]);
      } else {
        if (postOnly) throw new Error("Matching is paused during the post-only window.");
        if (!opposite) throw new Error("There are no resting orders on the other side.");
        if (opposite.owner === signer.address) throw new Error("The best order belongs to this wallet.");
        reviewAction(`Take order #${opposite.id} for up to ${orderSize} at ${formatAmount(opposite.price)}`,
          async () => [await takeInstruction(settings, signer, opposite, limit, orderSize)]);
      }
    } catch (error) { setNotice({ text: errorMessage(error), error: true }); }
  }

  function withdraw(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!signer || !snapshot?.margin) return;
    try {
      const amount = parseAmount(withdrawAmount);
      reviewAction(`Withdraw ${formatAmount(amount)} test USDC from margin`,
        async () => [await withdrawInstruction(settings, signer, amount)]);
    } catch (error) { setNotice({ text: errorMessage(error), error: true }); }
  }

  return <>
    <section className="market-head" aria-label="Market overview">
      <div><h1>DCX-PERP</h1><p>US Data Center Expansion Index</p></div>
      <dl className="headline">
        <Metric label={isReplay ? "Replay mark" : "Mark"} value={displayMark !== undefined ? formatAmount(displayMark) : "—"} />
        <Metric label="Open interest" value={isReplay ? (replayPositionOpen ? "1" : "0") : liveOpenInterest?.toString() ?? "—"} />
        <Metric label="Trading" value={isReplay ? replayStep === 8 ? <span className="amber">Post-only window</span> : "Replay" :
          postOnly && snapshot ? <span className="amber">Post-only {duration(snapshot.book.postOnlyUntil - snapshot.now)}</span>
            : book ? "Continuous" : "—"} />
      </dl>
    </section>
    {mode === "trader" && <section className="trader-guide" aria-label="Trader mode guide">
      <div className="trader-guide-heading">
        <div><span className="eyebrow">Trader mode · devnet test market</span><h2>Trade with your wallet</h2></div>
        <span className="shared-market-label">Shared sandbox · test USDC · 5-contract cap</span>
      </div>
      <div className="trader-guide-columns">
        <article><span>01 · Connect</span><p>{owner ? `Connected ${shortAddress(owner)} on devnet.` : "Connect a wallet configured for Solana devnet."}</p></article>
        <article><span>02 · Get test collateral</span><p>{snapshot?.tokens?.amount ? `${formatAmount(snapshot.tokens.amount)} test USDC in your wallet.` : "Ask the presenter to fund your wallet once. There is no public faucet."}</p>
          {owner && !snapshot?.tokens?.amount && <><code className="wallet-copy-address">{owner}</code><button className="text-button" onClick={() => void copyWalletAddress()}>Copy wallet address</button><small>Presenter command: <code>PRIMA_RUN_DIR=.prima/devnet-trader npm run operator -- fund {owner}</code></small></>}</article>
        <article><span>03 · Deposit and trade</span><p>{margin?.collateral ? `${formatAmount(margin.collateral)} test USDC in market margin.` : "Deposit test USDC to enable orders."}</p><a href={owner ? "#position" : "#top"}>{owner ? "Go to deposit ↓" : "Connect above ↑"}</a></article>
        <article><span>04 · Settle and withdraw</span><p>{unsettled ? "Your position can settle against the latest finalised mark." : margin?.size ? "Your position is open. Settle after a new print is finalised." : "After trading, settle any position and withdraw available collateral."}</p></article>
      </div>
      <p className="trader-authority-note">Print assertions, challenges, dispute resolution and finalisation require the demo presenter. This wallet signs only its own trading, deposit, settlement and withdrawal transactions.</p>
    </section>}
    {isReplay && <section className="replay-guide" aria-label="Judge walkthrough">
      <div className="replay-guide-top">
        <div><span className="eyebrow">Judge mode · recorded devnet rehearsal</span>
          <h2>{replay.title}</h2><p>{replay.text}</p></div>
        <div className="replay-count">{replayStep + 1} <span>/ {replaySteps.length}</span></div>
      </div>
      <div className="replay-progress" aria-label={`Step ${replayStep + 1} of ${replaySteps.length}`}>
        {replaySteps.map((item, index) => <i key={item.title} className={index <= replayStep ? "complete" : ""} />)}
      </div>
      <div className="replay-controls">
        <div className="source-links" aria-label="Recorded transaction evidence">
          {replay.links.map((label) => {
            const transaction = demoTransactions?.find((item) => item.label === label);
            return transaction ? <a key={transaction.signature} target="_blank" rel="noreferrer"
              href={`https://explorer.solana.com/tx/${transaction.signature}?cluster=devnet`}>{transaction.label} ↗</a> : null;
          })}
        </div>
        <div className="replay-buttons">
          <button className="button" onClick={() => setReplayStep(0)}>Restart</button>
          <button className="button" disabled={replayStep === 0} onClick={() => setReplayStep((step) => Math.max(0, step - 1))}>Back</button>
          <button className="button primary" onClick={() => setReplayStep((step) => step === replaySteps.length - 1 ? 0 : step + 1)}>
            {replayStep === replaySteps.length - 1 ? "Replay again" : "Next step"}
          </button>
        </div>
      </div>
      <p className="replay-disclaimer">Replay controls change this walkthrough only. They do not send transactions. Live devnet state is shown separately below.</p>
    </section>}
    {isReplay && <p className="live-status" role="status">LIVE DEVNET · {liveMark !== undefined ? `mark ${formatAmount(liveMark)} · open interest ${liveOpenInterest}` : rpcError || liveUnavailable ? "current state unavailable" : "loading current market"}
      <span>Separate from the recorded state above</span></p>}
    {rpcError && <p className="notice error" role="alert">{rpcError}</p>}
    {notice && <p className={`notice${notice.error ? " error" : ""}`} role={notice.error ? "alert" : "status"}>
      {notice.text}{notice.signature && settings.cluster === "devnet" && <> · <a target="_blank" rel="noreferrer" href={`https://explorer.solana.com/tx/${notice.signature}?cluster=devnet`}>View transaction in Explorer ↗</a></>}
    </p>}
    {working && <p className="notice" role="status">Waiting for transaction…</p>}
    <div className="desk">
      <section className="panel book">
        <header className="panel-heading"><h2>Order book</h2><span>{book || isReplay ? `${displayOrders.length} / 32 orders${isReplay ? " · replay" : ""}` : "Loading"}</span></header>
        <div className="book-grid">
          {([[Side.Buy, bidOrders], [Side.Sell, askOrders]] as const).map(([bookSide, orders]) => (
            <div className="book-side" key={bookSide}>
              <table>
                <caption className={bookSide === Side.Buy ? "green" : "red"}>{bookSide === Side.Buy ? "Bids" : "Asks"}</caption>
                    <thead><tr><th scope="col">Price</th><th scope="col">Size</th><th scope="col">Order</th></tr></thead>
                <tbody>
                  {orders.length === 0 ? <tr><td colSpan={3} className="muted">No resting orders</td></tr> : orders.map((entry) => (
                    <tr key={entry.id.toString()}>
                      <td className={bookSide === Side.Buy ? "green" : "red"}>{formatAmount(entry.price)}</td>
                      <td>{entry.size.toString()}</td><td>{isReplay ? entry.owner ?? `#${entry.id}` : entry.owner === owner && signer ?
                        <button className="text-button" disabled={!canAct} onClick={() =>
                          reviewAction(`Cancel order #${entry.id}`, async () => [await cancelInstruction(settings, signer, entry.id)])}>
                          Cancel #{entry.id.toString()}
                        </button> : `#${entry.id}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </section>

      {demoTransactions === undefined && <section className="panel ticket" id="trade">
        <header className="panel-heading"><h2>Trade</h2></header>
        <form onSubmit={order} className="form">
          <div role="group" aria-label="Order type" className="switch">
            <button type="button" aria-pressed={orderMode === "limit"} onClick={() => setOrderMode("limit")}>Post limit</button>
            <button type="button" aria-pressed={orderMode === "take"} onClick={() => setOrderMode("take")}>Take best</button>
          </div>
          <div role="group" aria-label="Order side" className="switch">
            <button className="green" type="button" aria-pressed={side === Side.Buy} onClick={() => setSide(Side.Buy)}>Buy</button>
            <button className="red" type="button" aria-pressed={side === Side.Sell} onClick={() => setSide(Side.Sell)}>Sell</button>
          </div>
          <div className="fields">
            <label>Limit price<input value={price} inputMode="decimal" onChange={(event) => setPrice(event.target.value)} required /></label>
            <label>Size<input value={size} inputMode="numeric" onChange={(event) => setSize(event.target.value)} required /></label>
          </div>
          {orderMode === "take" && <p className="muted">
            {postOnly ? "Matching resumes after the post-only window." :
              opposite ? `Best order #${opposite.id} at ${formatAmount(opposite.price)}` : "No match available."}
          </p>}
          <button className="button primary" disabled={!canAct || !margin || (orderMode === "take" && Boolean(postOnly || !opposite))}>
            {orderMode === "limit" ? "Review limit order" : "Review take order"}
          </button>
        </form>
      </section>}

      <section className="panel print">
        <header className="panel-heading"><h2>{isReplay ? "DCX print history" : "Historical DCX replay"}</h2>{(book || isReplay) && <span>Sequence {isReplay ? replaySequence : book!.printSeq.toString()}</span>}</header>
        {isReplay || (book && snapshot) ? <div className="panel-body">
          <div className="print-value">
            <span>{isReplay ? replayStep < 4 ? "Base period · January 2024" : replayStep < 8 ? "Latest finalised · January 2025" : "Latest finalised · February 2025"
              : book!.printSeq === 0n ? "Base period" : `Latest finalised · ${periodName(book!.printSeq)}`}</span>
            <strong>{formatAmount(displayMark ?? book!.mark)}</strong>
            {isReplay ? <span>{currentReplayAssertion}</span> : snapshot?.latest && <span>{snapshot.latest.challenger === "11111111111111111111111111111111" ? "Unchallenged" :
              snapshot.latest.assertedValue !== snapshot.latest.finalValue ? `Corrected from ${formatAmount(snapshot.latest.finalValue)}` : "Upheld after challenge"}</span>}
          </div>
          {isReplay ? <dl className="next-print">
            {replayStep >= 3 && <Metric label={replayStep === 4 ? "January final" : replayStep < 5 ? "January proposal" : "February proposal"} value={replayStep < 5 ? "149.946197" : "150.154611"} />}
            {replayStep >= 7 && <Metric label="Corrected February value" value="149.154611" />}
            <Metric label="Bond state" value={replayStep < 3 ? "Not submitted" : replayStep === 3 ? "January asserter · 5,000 held"
              : replayStep === 4 ? "January bond returned" : replayStep === 5 ? "February asserter · 5,000 held"
                : replayStep < 8 ? "Both bonds · 10,000 test USDC held" : "Paid to challenger · 10,000 test USDC"} />
          </dl> : snapshot?.january && <dl className="next-print">
            <Metric label={`${periodName(snapshot.january.seq)} · Finalised`} value={formatAmount(snapshot.january.finalValue)} />
          </dl>}
          {!isReplay && (!demoTransactions || (book?.printSeq ?? 0n) < 2n) && <div className="next-print">
            <strong>{snapshot?.pending ? periodName(snapshot.pending.seq) : "Next print"}</strong>
            <span>{snapshot?.pending ? AssertionStatus[snapshot.pending.status] : "Awaiting assertion"}</span>
            {snapshot?.pending && <dl>
              <Metric label="Proposed" value={formatAmount(snapshot.pending.assertedValue)} />
              {snapshot.pending.status === AssertionStatus.Resolved && <Metric label="Resolved value" value={formatAmount(snapshot.pending.finalValue)} />}
              {snapshot.pending.status === AssertionStatus.Pending && <Metric label="Challenge window" value={
                snapshot.pending.challengeUntil > snapshot.now ? duration(snapshot.pending.challengeUntil - snapshot.now) : "Ready to finalise"} />}
            </dl>}
          </div>}
          <div className="source-links" aria-label="DCX sources">
            {sources.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.label} ↗</a>)}
          </div>
          <DcxChart values={visiblePrints} />
        </div> : <p className="panel-body muted">Waiting for on-chain data.</p>}
      </section>

      {demoTransactions === undefined ? <section className="panel position" id="position">
        <header className="panel-heading"><h2>Your position</h2>
          {signer && <button className="text-button" disabled={!canAct || !unsettled} onClick={() =>
            reviewAction("Settle your position at the latest DCX print", async () => [await settleInstruction(settings, signer.address)])}>
            Settle position
          </button>}
        </header>
        <div className="panel-body">
          {owner ? <>
            <dl className="position-metrics">
              <Metric label="Position" value={margin?.size ? `${margin.size > 0n ? "Long" : "Short"} ${margin.size > 0n ? margin.size : -margin.size}` : "Flat"} />
              <Metric label="Collateral · test USDC" value={formatAmount(margin?.collateral ?? 0n)} />
              <Metric label="Realised PnL" value={<PnL value={margin?.realisedPnl ?? 0n} />} />
              <Metric label="Pending settlement" value={<PnL value={pendingPnl} />} />
            </dl>
            <form onSubmit={deposit} className="funding">
              <label>Deposit · test USDC<input value={collateral} inputMode="decimal" onChange={(event) => setCollateral(event.target.value)} required /></label>
              <button className="button" disabled={!canAct || !snapshot?.tokens?.amount}>Review deposit</button>
              {settings.cluster === "localnet" && <button type="button" className="button" disabled={!canAct} onClick={claim}>Claim test USDC</button>}
            </form>
            <form onSubmit={withdraw} className="funding">
              <label>Withdraw available · test USDC<input value={withdrawAmount} inputMode="decimal" onChange={(event) => setWithdrawAmount(event.target.value)} required /></label>
              <button className="button" disabled={!canAct || !snapshot?.margin?.collateral}>Review withdrawal</button>
            </form>
            <p className="muted balance">Wallet balance {formatAmount(snapshot?.tokens?.amount ?? 0n)} test USDC</p>
          </> : <p className="muted">Connect a {settings.cluster} wallet to trade with test USDC.</p>}
        </div>
      </section> : <section className="panel position">
        <header className="panel-heading"><h2>Recorded positions · test USDC</h2><span>{replayPositionOpen ? "Open interest 1" : "No open positions"}</span></header>
        <div className="panel-body">
          <dl className="position-metrics replay-positions">
            <Metric label="Long" value={replayPositionOpen ? "+1" : "Flat"} />
            <Metric label="Short" value={replayPositionOpen ? "−1" : "Flat"} />
            <Metric label="Untraded trader collateral" value="1000.000000 test USDC" />
            <Metric label="Total market collateral" value="3000.000000 test USDC" />
            <Metric label="Long collateral" value={`${formatAmount(replayCollateralLong)} test USDC`} />
            <Metric label="Short collateral" value={`${formatAmount(replayCollateralShort)} test USDC`} />
            <Metric label="Long reserved for orders" value={`${formatAmount(0n)} test USDC`} />
            <Metric label="Short reserved for orders" value={`${formatAmount(replayOrderReserve)} test USDC`} />
            <Metric label="Long available collateral" value={`${formatAmount(replayCollateralLong)} test USDC`} />
            <Metric label="Short available collateral" value={`${formatAmount(replayCollateralShort - replayOrderReserve)} test USDC`} />
            <Metric label="Long realised P&L" value={replayFullySettled ? <PnL value={29_154_611n} /> : replayPositionOpen ? <PnL value={0n} /> : "—"} />
            <Metric label="Short realised P&L" value={replayFullySettled ? <PnL value={-29_154_611n} /> : replayPositionOpen ? <PnL value={0n} /> : "—"} />
            <Metric label="Long unrealised P&L" value={replayPositionOpen ? <PnL value={replayPending} /> : "—"} />
            <Metric label="Short unrealised P&L" value={replayPositionOpen ? <PnL value={-replayPending} /> : "—"} />
          </dl>
          <p className="muted balance">Replay projection of recorded transactions. No wallet is connected and no funds move here.</p>
        </div>
      </section>}
    </div>

    {review && <dialog className="review" ref={reviewDialog} onCancel={() => setReview(undefined)}>
      <h2>Review transaction</h2>
      <p>{review.label}</p>
      <dl>
        <Metric label="Network" value={settings.cluster === "devnet" ? "Devnet" : "Localnet"} />
        <Metric label="Fee payer" value={signer ? shortAddress(signer.address) : "—"} />
        <Metric label="Market" value={shortAddress(settings.market)} />
        <Metric label="Simulation" value="Passed" />
      </dl>
      <div className="review-actions">
        <button className="button" onClick={() => setReview(undefined)}>Cancel</button>
        <button className="button primary" onClick={confirmTrade}>Sign in wallet</button>
      </div>
    </dialog>}
  </>;
}

function Metric({ label, value }: { label: string; value: ReactNode }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function DcxChart({ values }: { values: readonly bigint[] }) {
  const points = values.map((value, index) => {
    const x = values.length === 1 ? 130 : 22 + index * (216 / (values.length - 1));
    const y = 91 - Number(value - 100_000_000n) / 55_000_000 * 60;
    return { x, y, value };
  });
  const labels = ["Jan ’24", "Jan ’25", "Feb ’25"];
  return <div className="dcx-chart">
    <div className="chart-heading"><strong>DCX index · historical replay</strong><span>test data</span></div>
    <svg viewBox="0 0 260 126" role="img" aria-label={`Historical DCX index values: ${points.map((point, index) => `${labels[index]} ${formatAmount(point.value)}`).join(", ")}`}>
      <path className="chart-gridline" d="M20 31H242 M20 61H242 M20 91H242" />
      <path className="chart-line" d={points.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" ")} />
      {points.map((point, index) => <g key={labels[index]}>
        <circle className="chart-point" cx={point.x} cy={point.y} r="3.5" />
        <text className="chart-value" x={point.x} y={Math.max(14, point.y - 9)} textAnchor="middle">{formatAmount(point.value)}</text>
        <text className="chart-label" x={point.x} y="116" textAnchor="middle">{labels[index]}</text>
      </g>)}
    </svg>
  </div>;
}

function PnL({ value }: { value: bigint }) {
  return <span className={value > 0n ? "green" : value < 0n ? "red" : ""}>
    {value > 0n ? "+" : ""}{formatAmount(value)}
  </span>;
}
