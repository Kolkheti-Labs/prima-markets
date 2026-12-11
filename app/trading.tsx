"use client";

import { address, createClient, isTransactionModifyingSigner, isTransactionPartialSigner, type Address, type Instruction, type TransactionSigner } from "@solana/kit";
import { walletSigner } from "@solana/kit-plugin-wallet";
import { useConnect, useConnectedWallet, useDisconnect, useWallets } from "@solana/kit-plugin-wallet/react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { formatAmount, parseAmount, parseSize, pnlAtMark } from "../lib/amounts";
import { prints, sources } from "../lib/fixture";
import {
  AssertionStatus, Side, cancelInstruction, depositInstructions, placeInstruction,
  readAssertion, readMarket, settleInstruction, sortedOrders, takeInstruction,
  type Assertion,
} from "../lib/market";
import type { Settings } from "../lib/settings";
import { connectRpc, prepare, submit } from "../lib/transactions";

type Snapshot = Awaited<ReturnType<typeof readMarket>> & { pending?: Assertion; latest?: Assertion };
type Review = { label: string; transaction: Awaited<ReturnType<typeof prepare>> };

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const shortAddress = (address: Address) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const periodName = (seq: bigint) => {
  const period = prints.find((print) => print.sequence === seq)?.period;
  return period ? new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${period}-01T00:00:00Z`)) : `Print ${seq}`;
};
const duration = (remaining: bigint) => `${remaining / 60n}:${String(remaining % 60n).padStart(2, "0")}`;

export function TradingPage({ settings }: { settings: Settings }) {
  const [client] = useState(() => createClient().use(walletSigner({ chain: "solana:localnet" })));
  const wallets = useWallets(client);
  const walletConnection = useConnectedWallet(client);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  // Wallets may register before hydration, while the server always renders disconnected.
  const connected = ready ? walletConnection : null;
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
    <header className="topbar">
      <a className="brand" href="/">Prima Markets</a>
      <div className="connection">
        <span className="network"><i aria-hidden="true" />Localnet</span>
        {connected ? <>
          <span className="wallet-address" title={connected.account.address}>{shortAddress(address(connected.account.address))}</span>
          <button className="button compact" onClick={() => void changeWallet(() => disconnect.dispatchAsync())}>Disconnect</button>
        </> : !ready ? <span className="muted">Finding wallets…</span> : wallets.length > 0 ? <>
          {wallets.map((wallet) => <button className="button compact" key={wallet.name} disabled={connect.isRunning}
            onClick={() => void changeWallet(() => connect.dispatchAsync(wallet))}>Connect {wallet.name}</button>)}
        </> : <span className="muted">No localnet wallet detected</span>}
      </div>
    </header>
    {walletError && <p role="alert" className="notice error">{walletError}</p>}
    {connected && !usableSigner && <p className="notice error">This account needs localnet legacy transaction signing to trade.</p>}
    <TradingDesk key={connected?.account.address ?? "read-only"} settings={settings}
      owner={owner} signer={usableSigner} />
  </main>;
}

function TradingDesk({ settings, owner, signer }: { settings: Settings; owner?: Address; signer?: TransactionSigner }) {
  const rpc = useMemo(() => connectRpc(settings.rpcUrl), [settings.rpcUrl]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [rpcError, setRpcError] = useState("");
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [review, setReview] = useState<Review>();
  const [working, setWorking] = useState(false);
  const [collateral, setCollateral] = useState("1000");
  const [side, setSide] = useState(Side.Buy);
  const [mode, setMode] = useState<"limit" | "take">("limit");
  const [price, setPrice] = useState("120");
  const [size, setSize] = useState("1");
  const request = useRef(0);
  const reviewDialog = useRef<HTMLDialogElement>(null);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    try {
      const state = await readMarket(rpc, settings, owner);
      const [latest, pending] = await Promise.all([
        state.book.printSeq > 0n ? readAssertion(rpc, settings, state.book.printSeq) : undefined,
        readAssertion(rpc, settings, state.book.printSeq + 1n),
      ]);
      if (id !== request.current) return;
      setSnapshot({ ...state, latest, pending });
      setRpcError("");
    } catch (error) {
      if (id === request.current) setRpcError(errorMessage(error));
    }
  }, [rpc, settings, owner]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 2_000);
    return () => { window.clearInterval(interval); request.current += 1; };
  }, [refresh]);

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

  function reviewAction(label: string, build: () => Promise<readonly Instruction[]>) {
    if (!signer) return;
    void perform(async () => {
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
      setNotice({ text: `Confirmed · ${signature}` });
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
      setNotice({ text: data.alreadyClaimed ? "This wallet has already claimed its test USDC." : `Claim confirmed · ${data.signature}` });
      await refresh();
    });
  }

  const book = snapshot?.book;
  const bids = sortedOrders(book?.orders ?? [], Side.Buy);
  const asks = sortedOrders(book?.orders ?? [], Side.Sell);
  const opposite = side === Side.Buy ? asks[0] : bids[0];
  const postOnly = snapshot && snapshot.book.postOnlyUntil > snapshot.now;
  const margin = snapshot?.margin;
  const unsettled = Boolean(margin && book && margin.lastSettledSeq < book.printSeq);
  const pendingPnl = unsettled && margin && book ? pnlAtMark(margin.size, book.mark, margin.costBasis) : 0n;
  const canAct = Boolean(signer && snapshot && !working && !rpcError && !review);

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
      if (mode === "limit") {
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

  return <>
    <section className="market-head" aria-label="Market overview">
      <div><h1>DCX-PERP</h1><p>US Data Center Expansion Index</p></div>
      <dl className="headline">
        <Metric label="Mark" value={book ? formatAmount(book.mark) : "—"} />
        <Metric label="Open interest" value={book?.openInterest.toString() ?? "—"} />
        <Metric label="Trading" value={postOnly && snapshot ? <span className="amber">Post-only {duration(snapshot.book.postOnlyUntil - snapshot.now)}</span> : book ? "Continuous" : "—"} />
      </dl>
    </section>
    {rpcError && <p className="notice error" role="alert">{rpcError}</p>}
    {notice && <p className={`notice${notice.error ? " error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    {working && <p className="notice" role="status">Waiting for transaction…</p>}
    <div className="desk">
      <section className="panel book">
        <header className="panel-heading"><h2>Order book</h2><span>{book ? `${book.orders.length} / 32 orders` : "Loading"}</span></header>
        <div className="book-grid">
          {([[Side.Buy, bids], [Side.Sell, asks]] as const).map(([bookSide, orders]) => (
            <div className="book-side" key={bookSide}>
              <table>
                <caption className={bookSide === Side.Buy ? "green" : "red"}>{bookSide === Side.Buy ? "Bids" : "Asks"}</caption>
                <thead><tr><th scope="col">Price</th><th scope="col">Size</th><th scope="col">Order</th></tr></thead>
                <tbody>
                  {orders.length === 0 ? <tr><td colSpan={3} className="muted">No resting orders</td></tr> : orders.map((entry) => (
                    <tr key={entry.id.toString()}>
                      <td className={bookSide === Side.Buy ? "green" : "red"}>{formatAmount(entry.price)}</td>
                      <td>{entry.size.toString()}</td><td>{entry.owner === owner && signer ?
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

      <section className="panel ticket">
        <header className="panel-heading"><h2>Trade</h2></header>
        <form onSubmit={order} className="form">
          <div role="group" aria-label="Order type" className="switch">
            <button type="button" aria-pressed={mode === "limit"} onClick={() => setMode("limit")}>Post limit</button>
            <button type="button" aria-pressed={mode === "take"} onClick={() => setMode("take")}>Take best</button>
          </div>
          <div role="group" aria-label="Order side" className="switch">
            <button className="green" type="button" aria-pressed={side === Side.Buy} onClick={() => setSide(Side.Buy)}>Buy</button>
            <button className="red" type="button" aria-pressed={side === Side.Sell} onClick={() => setSide(Side.Sell)}>Sell</button>
          </div>
          <div className="fields">
            <label>Limit price<input value={price} inputMode="decimal" onChange={(event) => setPrice(event.target.value)} required /></label>
            <label>Size<input value={size} inputMode="numeric" onChange={(event) => setSize(event.target.value)} required /></label>
          </div>
          {mode === "take" && <p className="muted">
            {postOnly ? "Matching resumes after the post-only window." :
              opposite ? `Best order #${opposite.id} at ${formatAmount(opposite.price)}` : "No match available."}
          </p>}
          <button className="button primary" disabled={!canAct || !margin || (mode === "take" && Boolean(postOnly || !opposite))}>
            {mode === "limit" ? "Review limit order" : "Review take order"}
          </button>
        </form>
      </section>

      <section className="panel print">
        <header className="panel-heading"><h2>DCX prints</h2>{book && <span>Sequence {book.printSeq.toString()}</span>}</header>
        {book && snapshot ? <div className="panel-body">
          <div className="print-value">
            <span>{book.printSeq === 0n ? "Base period" : "Latest finalised"} · {periodName(book.printSeq)}</span>
            <strong>{formatAmount(book.mark)}</strong>
            {snapshot.latest && <span>{snapshot.latest.challenger === "11111111111111111111111111111111" ? "Unchallenged" :
              snapshot.latest.assertedValue !== snapshot.latest.finalValue ? `Corrected from ${formatAmount(snapshot.latest.assertedValue)}` : "Upheld after challenge"}</span>}
          </div>
          <div className="next-print">
            <strong>{snapshot.pending ? periodName(snapshot.pending.seq) : "Next print"}</strong>
            <span>{snapshot.pending ? AssertionStatus[snapshot.pending.status] : "Awaiting assertion"}</span>
            {snapshot.pending && <dl>
              <Metric label="Proposed" value={formatAmount(snapshot.pending.assertedValue)} />
              {snapshot.pending.status === AssertionStatus.Resolved && <Metric label="Resolved value" value={formatAmount(snapshot.pending.finalValue)} />}
              {snapshot.pending.status === AssertionStatus.Pending && <Metric label="Challenge window" value={
                snapshot.pending.challengeUntil > snapshot.now ? duration(snapshot.pending.challengeUntil - snapshot.now) : "Ready to finalise"} />}
            </dl>}
          </div>
          <div className="source-links" aria-label="DCX sources">
            {sources.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.label} ↗</a>)}
          </div>
        </div> : <p className="panel-body muted">Waiting for on-chain data.</p>}
      </section>

      <section className="panel position">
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
              <button type="button" className="button" disabled={!canAct} onClick={claim}>Claim test USDC</button>
            </form>
            <p className="muted balance">Wallet balance {formatAmount(snapshot?.tokens?.amount ?? 0n)} test USDC</p>
          </> : <p className="muted">Connect a localnet wallet to fund margin and trade.</p>}
        </div>
      </section>
    </div>

    {review && <dialog className="review" ref={reviewDialog} onCancel={() => setReview(undefined)}>
      <h2>Review transaction</h2>
      <p>{review.label}</p>
      <dl>
        <Metric label="Network" value="Localnet" />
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

function PnL({ value }: { value: bigint }) {
  return <span className={value > 0n ? "green" : value < 0n ? "red" : ""}>
    {value > 0n ? "+" : ""}{formatAmount(value)}
  </span>;
}
