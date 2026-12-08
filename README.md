# Prima Markets

Prima Markets is a Solana demo for trading perpetual futures on real-world data. The first market, DCX-PERP, tracks US data-center buildout. The idea is to let traders go long or short on a published index and settle their gains and losses when a new reading comes out.

The current demo runs locally. It shows two traders depositing test USDC, matching orders, and withdrawing their balances.

## Build and test

Use Rust 1.97.1, Anchor CLI 0.32.1, Agave CLI 4.3.0-rc.1, and Python 3.11 or newer. Run these commands from the repository root:

```sh
anchor build --no-idl -- -- --locked
cargo test --workspace --locked
python3 -m unittest discover -s pipeline -v
```

The Rust tests include a two-wallet trading walkthrough in LiteSVM. It runs against the compiled Solana programs without needing a wallet or network connection.

## DCX fixtures

The [DCX fixture](fixtures/dcx_prints.json) contains historical inputs and their calculated index readings. DCX combines construction spending, hyperscaler capital spending, and commercial electricity sales. The fixture gives the planned print replay a repeatable set of values.

Recompute the checked-in readings from the saved inputs:

```sh
python3 pipeline/dcx_fixture.py --verify fixtures/dcx_prints.json
```
