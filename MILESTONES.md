# Milestones: Prima Markets on Percolator, from demo to mainnet

This plan takes Prima Markets from the current DCX-PERP demo to a mainnet market. Two changes run through every step:

1. **Percolator becomes the risk engine.** The Pinocchio port of Percolator replaces Prima's `venue` and `clearing` programs. That port lives in [adpthegreat/percolator](https://github.com/adpthegreat/percolator) and is based on dcccrypto's fork of [aeyakovenko/percolator](https://github.com/aeyakovenko/percolator). Percolator provides the margin, liquidation and insurance accounting. It also applies the pro-rata haircut `h`, which lets the market stay solvent without auto-deleveraging.
2. **SEDA supplies the DCX prints.** The existing DCX SEDA oracle program computes the index. On Solana, [seda-solana-fast-verifier](https://github.com/Perelyn-sama/seda-solana-fast-verifier) checks the signature on each result. A new Prima oracle program then publishes the verified value to Percolator as the market's mark. This program replaces the operator-asserted, bonded `truth` program.

Each milestone has deliverables and exit criteria. A milestone is complete only when every exit criterion is met and the evidence is linked from its checklist.

## Where we start

| Component | Today | Fate |
| --- | --- | --- |
| `programs/venue` | Anchor. `Market` account with price bounds and an open interest cap. | Retired. The Percolator market group holds this configuration. |
| `programs/clearing` | Anchor. 32-slot order book, per-trader `Margin`, lazy settlement at each print, worst-case order reserves. | Retired. Percolator portfolios and the matcher take over. A prop AMM matcher replaces the book (decision D3). |
| `programs/truth` | Anchor. Bonded `assert_print` with a 60-second challenge window and admin `resolve`, then a CPI to `clearing::on_print`. | Replaced by `programs/prima-oracle`. Its bonded challenge window returns in a later stage (decision D2). |
| `oracles/dcx` | Exact rational DCX calculator. It matches the Python reference on every fixture print. | **Kept.** It becomes the methodology source of truth. |
| `oracles/dcx/seda` | SEDA WASM with three modes: `historical_replay`, `fed_construction` and `source_probe`. | **Kept and extended** with a production `live_print` mode (M3). |
| `dcx/` | Python reference, fixture and pinned sources. | Kept as the test oracle for every DCX value. |
| `app/`, `lib/`, `scripts/` | Next.js judge and trader modes, the operator CLI and the smoke tests. | Ported to Percolator accounts (M5). |

Percolator's starting state is a faithful Pinocchio port: the engine is vendored verbatim, and the wrapper ported all 72 tags. It also includes the matcher, NFT, stake and buyback programs, a Rust SDK and a TypeScript CLI. It is **unaudited**. Its Kani proofs have not been run in that workspace, and it has never been deployed to devnet. It has a pinned list of known-failing tests. See its `README.md` "Status and limits" and `PORT_CHECKLIST.md`.

## Target architecture

```mermaid
flowchart LR
  subgraph SEDA
    W[DCX WASM<br/>execute + tally] --> F[SEDA Fast signer]
  end
  F -- signed DataResult --> K[Prima keeper]
  K -- post_print --> O[prima-oracle<br/>verify sig, bind dr_id,<br/>parse DCX result]
  O -- PushAuthMark tag 63<br/>signed by oracle PDA --> P[Percolator market group<br/>asset 0 = DCX-PERP, AUTH_MARK]
  T[Traders] -- deposit / trade / withdraw --> P
  P -- matcher CPI --> M[Prima prop AMM matcher<br/>oracle-anchored levels,<br/>inventory skew]
  C[Crank keeper] -- tag 5 cranks, tag 48 fees --> P
  G[Governance] -- marketauth, roles,<br/>SEDA signer set --> P & O
```

The integration does not change the Percolator wrapper. DCX-PERP is asset 0 of a market group configured in `AUTH_MARK` mode, through tag 62 `ConfigureAuthMark`. The asset's `oracle_authority` role is rotated by tag 65 to a PDA of `prima-oracle`, so only a SEDA-verified print can move the mark. A pushed mark only stages a target. The effective price then walks toward it under `max_price_move_bps_per_slot`, so a large print cannot gap the book in one slot.

## Decisions

These decisions were made on 2026-12-16. Changing one later means updating this table and every milestone that depends on it.

| ID | Question | Decision | Why and what follows | Affects |
| --- | --- | --- | --- | --- |
| D1 | How does Percolator code enter this repo? | **Vendor a copy** under `percolator/` with a pinned-commit manifest. | The source repo is private to `adpthegreat`. Prima needs a reviewable, buildable copy, and the auditors need one tree. The port's `PORT_CHECKLIST.md` and deviations log come with it. | M0 |
| D2 | What is the trust model for a print? | **For now, a verified SEDA Fast signature is final.** **Later, a bonded challenge window** with a SEDA Core or governance fallback. | Getting live is simpler, but one SEDA Fast signer key is the whole trust model until stage two ships. Until then, the controls are the `dr_id` binding, governance pause and signer rotation, freshness and period checks, and the price-move cap on the walk to a new print. The challenge window is scheduled in M7, before mainnet. | M2, M7 |
| D3 | Who provides liquidity, and how is it matched? | **A prop AMM matcher.** It quotes discrete price levels in a CLOB-like ladder around the last print and skews them by the LP's inventory. | It gives traders order-book-style depth without an on-chain book. Each trade is a taker against the LP portfolio, which is the model Percolator's matcher ABI already uses. The LP operator updates the ladder with small, cheap transactions. The ported vAMM matcher is only a test stand-in until M4. | M1, M4 |
| D4 | What marks positions between prints? | **The last print only** (pure `AUTH_MARK`). | PnL moves when a reading comes out, which matches the product. A trade far from the last print opens with an immediate mark-to-print loss that must be margined. The parameter sheet and the app must make that visible. | M1, M5 |
| D5 | What happens while the price walks to a new print? | **The prop AMM pauses or widens its levels** until the effective price equals the target. | A staged target is public, so trading against the stale effective price is a free option. Percolator's "lagged" state already blocks withdraw and convert. | M4 |
| D6 | Which data vintage does the index use? | **First release only.** | Each print is final and reproducible from its pinned sources. Revisions affect later prints only through a new methodology version. | M3 |
| D7 | Who holds `marketauth`, the asset roles and the upgrade keys? | **A Squads multisig at launch, then a MetaDAO DAO** through tags 100–102. | The port's DAO binding is verified only against MetaDAO source and a mock. Moving to the DAO waits until the binding is proven against a live DAO. | M6, M8 |
| D8 | Are the buyback and stake programs in scope? | **No.** | Revisit after M9. | — |

## M0 — Groundwork and toolchain

**Goal:** Prima and Percolator build and test together in one workspace, with one toolchain.

- [ ] Vendor Percolator according to D1. Include the `crates/engine`, `crates/futarchy`, `programs/percolator` and `programs/matcher` crates and `sdk/rust`. Add `percolator/UPSTREAM.md` with source commits, the deviations log and the known-failing list.
- [ ] Move Percolator from Solana CLI 2.1.1 (platform-tools v1.43, SBF rustc 1.79) to this repo's toolchain: Rust 1.97.1 and Agave 4.3. Build **SBPF v3**, because devnet no longer accepts new v0–v2 deployments. Record every change needed to compile as a new deviation row.
- [ ] Check that `seda-solana-fast-verifier` compiles for SBF. Its dependencies are `solana-keccak-hasher` 3.1 and `solana-secp256k1-recover` 3.3. Check that it can live next to Pinocchio 0.9. If it can't, wrap the two syscalls behind a Pinocchio shim and run its conformance tests against both.
- [ ] Make the Percolator `.so` build reproducible. Use one `build-sbf` invocation per program, as in the port's `scripts/build.sh`. Record artifact hashes.
- [ ] CI runs the following in GitHub Actions:
  - `cargo test` for the engine, wrapper, matcher and verifier
  - the DCX Rust and Python fixture checks
  - the SEDA WASM tests
  - the existing JS tests

  The port's known-failing list is enforced by name.
- [ ] Remove nothing from the demo yet. The judge and trader modes keep working from `main` until M5 replaces them.

**Exit criteria:** a clean checkout runs CI green. The wrapper `.so` is SBPF v3 and fits the deploy limits. Its size and CU budgets are recorded.

## M1 — DCX-PERP as a Percolator market (localnet)

**Goal:** reproduce today's demo economics on Percolator, with a keypair still acting as the oracle authority.

- [ ] Write the DCX-PERP parameter sheet: collateral mint (6-decimal test USDC), initial mark `149.946197` ×1e6, initial and maintenance margin, `max_price_move_bps_per_slot`, `h_min`/`h_max` warmup, trade, liquidation and maintenance fees, OI caps and staleness timers. Justify each value against DCX's historical month-to-month moves in `dcx/dcx_prints.json`.
- [ ] Add `scripts/percolator-init` with tag 0 `InitMarket`, tag 62 `ConfigureAuthMark` and the insurance top-up, plus LP portfolio and matcher setup. The ported vAMM matcher stands in for the prop AMM until M4.
- [ ] Write a LiteSVM walkthrough test against the real `.so` files. Alice and Bob open one-unit positions, and the two historical prints are pushed with tag 63. Cranks run to convergence, and the final PnL is checked against the clearing demo: `+29.154611` and `−29.154611`. Document any difference that D4 or the engine's fees and warmup explain.
- [ ] Shock tests:
  - a print at the range edge
  - a print that liquidates one side
  - a side reset (tag 45)
  - a stale oracle beyond the permissionless-resolve timer (tag 39)
  - market resolution and `close_resolved` payouts

**Exit criteria:** the walkthrough and shock tests pass in CI. The parameter sheet is reviewed.

## M2 — `prima-oracle`: SEDA-verified prints on chain

**Goal:** no human key can set the DCX mark.

- [ ] New Pinocchio program, `programs/prima-oracle`:
  - [ ] **Config PDA**: Percolator market and asset index, allowed SEDA Fast signer addresses (20-byte Ethereum addresses, rotatable by governance), pinned DCX exec and tally program IDs, methodology version, the next expected reporting period and a `paused` flag.
  - [ ] **`post_print`** (permissionless): takes the SEDA `DataResult` fields and the 65-byte signature, then:
    - verifies them with `verify_and_get_result`
    - requires `consensus == true` and `exit_code == 0`
    - **binds the result to Prima's request** by recomputing `dr_id` from the pinned exec and tally program IDs and the canonical request inputs. Without this binding, any SEDA request that emits DCX-shaped JSON would pass.
    - parses the canonical DCX result, the same shape the tally enforces
    - checks the methodology version and that the reporting period is the next expected one
    - checks the value range and the freshness of `block_timestamp`
    - stores a `Print` PDA keyed by period
  - [ ] **Push** in the same instruction (D2, stage one): CPI to Percolator tag 63 `PushAuthMark`, signed by the program's `oracle_authority` PDA. Keep the `Print` record separate from the push, so the stage-two challenge window (M7) can sit between them without changing the account layout.
  - [ ] **Governance controls**: `set_signers`, plus `pause` and `unpause`, which block `post_print` while a signer is suspected.
- [ ] Rotate asset 0's `oracle_authority` to the `prima-oracle` PDA with tag 65. Add a test that the old key can no longer push.
- [ ] Tests:
  - the verifier conformance fixtures
  - a recorded DCX SEDA testnet result end to end
  - wrong signer, high-S signature, tampered payload, wrong `dr_id`, replayed period, skipped period, out-of-range value, stale timestamp
  - pause, signer rotation, and a print from a removed signer
  - a CU budget for `post_print`, where secp256k1 recovery alone costs about 25k CU
- [ ] Generate an IDL with Shank or Codama for the TS client.

**Exit criteria:** M1's walkthrough runs with prints delivered only through `prima-oracle`, from real SEDA testnet results. Every negative test fails closed.

## M3 — Live DCX on SEDA

**Goal:** a print can be produced from live sources, not only replayed from the fixture.

- [ ] Write `docs/METHODOLOGY.md` (v1): the components, weights, base period, capex basket rules, units, rounding, release calendar, vintage policy (D6), and how a missing or delayed source is handled.
- [ ] Add a `live_print` mode to the SEDA WASM. It retrieves the following and feeds them through the existing calculator:
  - Census or Fed construction
  - SEC capex, through EDGAR with fair-access headers or a data proxy
  - EIA electricity sales, through a SEDA Data Proxy route with the API key kept off-chain

  The base row stays pinned in the request.
- [ ] Data Proxy: deploy the EIA route (and SEC if needed). Verify secret redaction as described in `oracles/dcx/seda/SOURCE-RETRIEVAL.md`. Record each proxy's public key in the request.
- [ ] Gas and replication: run three or more executors with the mode filter on `$.value`. Fit the gas limits from the construction testnet run, and check fees at mainnet prices.
- [ ] A cross-check job recomputes every live print with `dcx/dcx_fixture.py` from the same retrieved inputs, then appends the inputs and result to a published print archive.
- [ ] Add a print schedule and runbook covering who requests, when, and what happens on a SEDA failure or a source outage. Set the staleness timer so that a missed print moves the market toward permissionless resolution.

**Exit criteria:** three consecutive live prints have been produced on SEDA testnet. Each matches the Python reference exactly and is accepted by `prima-oracle` on localnet.

## M4 — Trading and liquidity

**Goal:** a market a trader would use, and an LP can run without losing money to the print.

- [ ] New Pinocchio matcher, `programs/prop-amm` (D3). It implements matcher ABI v3 (tags 0, 2 and 3):
  - **Context**: the reference price (the last print, read from the market's oracle profile), a level ladder (offset in bps and size per level, both sides), an inventory skew coefficient, a maximum inventory, a fee, and the operator key.
  - **Fill**: walks the levels like a CLOB, from the best level outward, up to the taker's limit. Shifts the ladder against the LP's current inventory, and returns the size-weighted execution price. Supports partial fills (`FLAG_PARTIAL_OK`).
  - **Ladder updates**: a cheap `update_quote` instruction, signed by the operator, sets levels, sizes and skew. It carries a sequence number or expiry, so an old quote cannot be replayed.
  - **Safety**: rejects fills when the quote is stale, when inventory would exceed its maximum, and while the market is lagged after a print (D5). Sets the backing-fee-cap flag bits, which the ported matcher never sets, so the wrapper accepts its fills.
  - **Tests**: ABI conformance against the wrapper's checks, fills across several levels, inventory skew, quote expiry, the post-print pause, and a CU budget for an eleven-leg batch.
- [ ] Quoting service for the LP operator. It sets the ladder from the last print, inventory and the parameter sheet, and widens or pulls the ladder ahead of scheduled releases.
- [ ] Write an LP risk model: the expected loss at a print, given DCX's move distribution and the margin parameters. Size the insurance fund and the initial LP capital from it.
- [ ] Keepers: a crank loop (tag 5), a maintenance-fee sync (tag 48), print posting and liquidations, each under a supervisor with alerting. Start from `percolator-cli crank run --loop`.

**Exit criteria:** a 30-day simulated history (replayed prints plus randomized order flow) leaves the LP and insurance solvent within the risk model's bounds, with no stuck cranks.

## M5 — Client, app and operator tooling

**Goal:** the product runs on the new stack, with the judge mode intact.

- [ ] TS client: reuse the Percolator CLI's `@percolator/core`. Its encoders and PDAs are generated from the SDK parity fixtures. Add a Codama client for `prima-oracle`. Drop the Anchor IDLs for `venue`, `clearing` and `truth`.
- [ ] App trader flow: deposit, open and close, the position with mark and print history, liquidation price, the haircut `h` and warmup status, withdraw. The "Settle position" step goes away, because settlement is continuous at each print.
- [ ] App print view: the current print, its SEDA request ID and signer (and the challenge-window countdown once stage two of D2 ships), the target versus effective price during the walk, and links to the print archive.
- [ ] Operator CLI: `init`, `fund`, `seed` and `replay` re-implemented over Percolator and `prima-oracle`. `replay` posts recorded SEDA results instead of operator assertions.
- [ ] Re-record the judge mode against the new devnet rehearsal (M6).
- [ ] Retire `programs/venue`, `programs/clearing` and `programs/truth` and their IDLs once nothing references them.

**Exit criteria:** `npm test`, `npm run typecheck`, `npm run build` and `npm run test:local` pass against the Percolator stack.

## M6 — Public devnet beta

**Goal:** the full stack runs unattended on devnet, with outside users.

- [ ] Deploy the wrapper, matcher and `prima-oracle` as SBPF v3. Upgrade authority sits with a devnet Squads multisig.
- [ ] Run the full print cycle from SEDA testnet: request, Fast signature, `post_print` with its `PushAuthMark` CPI, then cranks.
- [ ] Run each of these game days once and write up the results:
  - a large print move
  - a compromised SEDA signer, handled by pause and rotation (stage one of D2)
  - a missed print and a stale market
  - a liquidation cascade
  - a side reset
  - the keeper down for 24 hours
  - market resolution
- [ ] Add monitoring and alerts on:
  - the vault versus engine totals and the haircut `h`
  - insurance per domain and LP equity
  - target versus effective price, crank lag, staleness timers
  - signer rotation events and failed `post_print` attempts
- [ ] Gate the faucet. The trader-mode isolation from the judge market stays as it is now.

**Exit criteria:** four or more consecutive monthly print cycles (or accelerated equivalents) run with no manual intervention outside the runbook, and every game day is closed out.

## M7 — Security

**Goal:** independent assurance on everything that holds funds or sets prices.

- [ ] Run the engine's Kani harnesses with Kani 0.67.0 on Linux, plus the wrapper's 58 harnesses (currently type-checked only). Triage every failure.
- [ ] Fuzzing:
  - `prima-oracle` instruction decoding and DCX result parsing
  - Percolator ix decoding
  - matcher return handling
  - property tests on print sequences
- [ ] Fix or explicitly accept each inherited finding in the port's checklist, for example F1, where tag 69 zeroes the creator-fee counter. Report them to dcccrypto.
- [ ] External audits, in scope order:
  1. the Percolator wrapper port and its deviations
  2. `prima-oracle` with the verifier crate and the `dr_id` binding
  3. the prop AMM matcher
  4. the SEDA WASM and the tally

  The engine is vendored verbatim, but it still needs audit coverage or a reliance letter for this build.
- [ ] **D2 stage two, before mainnet:** add the challenge window to `prima-oracle`. `post_print` records the print. A permissionless bonded `challenge` can be filed within the window. `resolve` uses a second SEDA Core result or governance. A permissionless `finalize` pushes the mark and pays out the bonds. Reuse `truth`'s bond accounting and tests, and add the game day for a compromised signer.
- [ ] Decide whether SEDA Core batch-proof verification on Solana should replace the single-signer Fast path or back it up.
- [ ] Bug bounty published before mainnet, with scope and payout tiers.

**Exit criteria:** every audit finding is fixed or accepted with a written rationale, and fixes are re-reviewed. The Kani and fuzz results are archived.

## M8 — Mainnet readiness

**Goal:** everything outside the code is ready for real money.

- [ ] Legal and compliance: get a legal view on offering perpetuals on an economic index to US and other persons, with geofencing and terms to match. Check that DCX's sources (Census, Fed, SEC EDGAR, EIA) allow commercial use and redistribution of derived index values.
- [ ] Collateral: native USDC mint, with decimals checked at init.
- [ ] Keys and governance (D7):
  - mainnet multisig for `marketauth`, the per-asset roles and every upgrade authority
  - the SEDA signer-set rotation procedure
  - a timelock policy
  - a written plan for moving to DAO governance
- [ ] Capital: seed the insurance and LP capital from the M4 risk model. Set launch OI caps conservatively.
- [ ] Ops: an on-call rota, incident-response runbooks (oracle halt, market resolve, key compromise), status page and a public print archive.
- [ ] Deployment rehearsal: deploy to a mainnet-equivalent fork (Surfpool or a cloned validator) with the exact artifacts. Verify the hashes against the audited commits.

**Exit criteria:** the go/no-go review signs off every item above.

## M9 — Guarded mainnet launch and growth

- [ ] Launch DCX-PERP with low OI caps and per-account limits. The first print cycle is watched live.
- [ ] Raise the caps in steps after clean print cycles. Each step is a recorded governance action.
- [ ] Post-launch review after three prints: compare realized LP and insurance PnL with the model, check the prop AMM's spreads and inventory, and revisit D4.
- [ ] Next markets reuse the stack, each as a new asset slot or market group, with its own methodology and SEDA program.

## Risks to watch

- **Thin prints.** A monthly print means long periods with no new information, followed by large jumps. Margin, the price-move cap and LP spreads must all be set for the jump, not for daily volatility.
- **Single-signer oracle.** SEDA Fast verification trusts one key per allowed signer. Until the challenge window ships in M7, the controls are the `dr_id` binding, pause, signer rotation and the price-move cap.
- **Port maturity.** The Percolator port has known-failing tests, unrun proofs and no deployment history. M0–M1 will surface toolchain breaks, and M7 is not optional.
- **Source availability.** EIA needs an API key, SEC throttles automated clients, and Census and Fed publication dates move. The print schedule must allow for a delay without leaving the market stale.
- **Methodology changes.** Any change to weights, basket or vintage policy is a new methodology version, which needs governance approval and a SEDA program update. Prints from before and after the change must never mix.
