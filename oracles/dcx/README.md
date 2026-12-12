# DCX oracle calculator

This crate ports `component_totals` and `recompute` from the [Python reference](../../dcx/dcx_fixture.py). Its inputs are normalized economic observations for the base and requested reporting periods. The caller supplies the January 2024 base observations and selects the capex basket for the calendar year preceding each reporting period.

| Component | Weight | Inputs used by the reference |
| --- | ---: | --- |
| Data-center construction | 40% | Census private data-center construction, in billions of USD at a seasonally adjusted annual rate. The fixture pins the Federal Reserve publication of the Census observations. |
| Hyperscaler capital expenditure | 35% | Cash additions to property and equipment in millions of USD for Microsoft, Amazon, Alphabet, and Meta, from SEC disclosures. Microsoft’s calendar-year conversion preserves the signed fiscal half-year adjustments. Meta excludes finance lease repayments. |
| Commercial electricity sales | 25% | EIA monthly commercial sales for Arizona, Georgia, Ohio, Texas, and Virginia. Million kWh and thousand MWh are equivalent and can be summed directly. |

See the [pinned disclosures and construction inputs](../../dcx/dcx_sources.json) and [historical fixture with EIA series IDs and vintages](../../dcx/dcx_prints.json).

Each component total is divided by its January 2024 total. The calculator weights those three ratios and sums them for an index based at 100. It keeps the ratios exact and rounds once to six decimal places, with ties to even. The returned `u64` holds millionths of an index point, the same unit used by Truth and Clearing.

`calculate` takes construction and electricity as exact decimal text and capex as signed integer terms. It checks the basket membership, units, and positive component totals before dividing. Arbitrary-precision integers and rationals keep intermediate sums exact. Conversion to `u64` rejects a result outside the on-chain representation.

## Test the calculator

```sh
cargo test --manifest-path oracles/dcx/Cargo.toml
python3 dcx/dcx_fixture.py --verify dcx/dcx_prints.json
```

The Rust tests load the same fixture as Python and check every print, including the base. The separate crate lockfile pins the calculator dependencies independently of the Solana program workspace.

The [SEDA oracle](seda/README.md) uses this crate for historical replay. The same WASM supports a standalone Federal Reserve construction observation and local source diagnostics.
