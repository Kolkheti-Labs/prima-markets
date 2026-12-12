# Prima Markets

Prima Markets is a Solana demo for trading perpetual futures on real-world data. The first market, DCX-PERP, tracks US data-center buildout. The idea is to let traders go long or short on a published index and settle their gains and losses when a new reading comes out.

The local demo lets two wallets trade DCX-PERP and replay two historical index prints. Traders can see the order book, print disputes, and settlement in the browser.

## Build and test

Use Rust 1.97.1, Anchor CLI 0.32.1, Agave CLI 4.3.0-rc.1, and Python 3.11 or newer. Run these commands from the repository root:

```sh
anchor build --no-idl
cargo test --workspace
python3 -m unittest discover -s dcx -v
```

The Rust tests include trading and bonded-print walkthroughs in LiteSVM. They run against the compiled Solana programs without needing a browser wallet or network connection.

## Run the local demo

Use Node.js 24 and npm with the Solana toolchain above. Build the SBF programs, run `npm ci`, and start a validator with a fresh ledger in a separate terminal:

```sh
solana-test-validator --bind-address 127.0.0.1 \
  --bpf-program BNTEX4ge2qDwGprCTX6cXZbwbLUTWCcxSfmBzscKYg4X target/deploy/venue.so \
  --bpf-program PC3gAwrkeMUhQh546zhg9N6u8oMm7q4s3MNhhadASDe target/deploy/clearing.so \
  --bpf-program DtE92GnoWZoCywkvTLqZn6jT41hVauLyrN3dKaXRF7CX target/deploy/truth.so
```

The validator creates `test-ledger/` on first launch. Use a fresh ledger and run directory if you previously ran a build with different program IDs. In another terminal, initialise the local demo accounts and launch the UI:

```sh
export PRIMA_RUN_DIR=.prima/run-1
npm run operator -- init
npm run dev
```

Open `http://127.0.0.1:3000` with a Wallet Standard wallet that advertises `solana:localnet` and supports signing legacy transactions. Use two distinct wallet addresses, either in separate browser profiles or by disconnecting and switching accounts. The claim button funds each wallet with 1,000 test USDC and 0.05 local SOL. Demo operator keys and the selected market config live under `PRIMA_RUN_DIR`.

To open the walletless judge walkthrough locally, run `npm run dev:judge` and visit `http://127.0.0.1:3000`. It does not need a local validator or wallet. Its buttons advance a replay of the recorded devnet rehearsal; they do not send transactions. The guide, chart, book and position panels show the selected replay state, with current devnet state identified separately.

1. Claim and deposit the test USDC from each wallet. Have Bob post a one-unit sell limit at `120` and Alice take it. Leave a further order on the book, for example a one-unit ask at `152`.
2. Keep the trading page visible. In a separate terminal, the presenter runs both prints with one command:

   ```sh
   PRIMA_RUN_DIR=.prima/run-1 npm run operator -- replay --yes
   ```

   The replay waits through January's 60-second challenge window, finalises it at `149.946197`, then posts, challenges, and corrects February from `150.154611` to `149.154611`. The page shows those transitions automatically. Use the same run directory you used for `init`.
3. Select **Settle position** in each wallet and sign. The positions remain one unit long and short, with cumulative PnL of `+29.154611` and `−29.154611` test USDC. The challenger receives 10,000 test USDC and both bond vaults end empty.

For individual replay steps, run `npm run operator -- replay --help`. The CLI simulates each transaction. It asks for confirmation unless you pass `--yes`.

Verify the JavaScript client and run the same trading and replay path against the local validator using disposable signers:

```sh
npm test
npm run typecheck
npm run build
npm run test:local
```

### Regenerate the program clients

After changing an on-chain interface, regenerate its Anchor IDL and the TypeScript client. The Token-2022 feature below is needed for Anchor SPL's IDL compilation. The runtime SBF build uses the SPL Token configuration from the manifests.

```sh
anchor idl build -p venue -o idl/venue.json
anchor idl build -p clearing -o idl/clearing.json -- --features anchor-spl/token_2022
anchor idl build -p truth -o idl/truth.json -- --features anchor-spl/token_2022
npm run generate
```

## DCX fixtures

The [DCX fixture](dcx/dcx_prints.json) contains historical inputs and their calculated index readings. DCX combines construction spending, hyperscaler capital spending, and commercial electricity sales. The fixture gives the print replay a repeatable set of values.

Recompute the checked-in readings from the saved inputs:

```sh
python3 dcx/dcx_fixture.py --verify dcx/dcx_prints.json
```

## Devnet rehearsal

Use the devnet deployment addresses in `Anchor.toml`. Build SBPF v3 artifacts for devnet, where new v0–v2 deployments are disabled:

```sh
anchor build --no-idl -- --arch v3 --sbf-out-dir "$PWD/target/deploy-v3"
```

The operator checks the public devnet RPC before preparing transactions. Use a separate local run directory and choose a fresh run ID to create a different demo market and mint. If the operator wallets are new, `init` prints their public addresses and minimum balances so you can fund them and retry.

```sh
export PRIMA_RUN_DIR=.prima/devnet-demo
npm run operator -- init --cluster devnet --run-id 1
npm run operator -- fund <alice-wallet>
npm run operator -- fund <bob-wallet>
npm run dev
```

Use two browser wallets configured for devnet. Deposit the test USDC, open the one-unit positions at `120`, and leave another order in the book. Run `npm run operator -- replay` from the same run directory and approve the simulated transactions. Settle both positions from the trading page and record the opening trade, February challenge and finalization, and both settlement signatures.

For a scripted rehearsal on a fresh, initialized devnet market, run `npm run test:devnet` with the same `PRIMA_RUN_DIR`. It uses two disposable wallets, simulates and sends real devnet transactions, and prints the signatures and reconciliation result.

For the judge view, `lib/devnet-rehearsal.ts` contains the public market addresses and confirmed transaction signatures from this rehearsal. `npm run dev:judge` opens the interactive replay without a wallet. The replay is historical and uses test USDC; its buttons do not broadcast. Current devnet state is shown separately when the RPC is reachable. A host can override the market and mint with `PRIMA_DEMO_MARKET` and `PRIMA_DEMO_MINT`.

Trader mode lives at `/trade` and only enables wallet actions after `PRIMA_TRADER_MARKET` and `PRIMA_TRADER_MINT` point to a separate devnet market. The presenter prepares liquidity with `npm run operator -- seed` and funds each visitor manually with `npm run operator -- fund <wallet>` from that market's run directory. This keeps the recorded judge market isolated and avoids a public faucet or hosted signer.
