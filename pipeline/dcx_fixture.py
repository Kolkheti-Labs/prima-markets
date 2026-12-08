"""Build the DCX snapshot fixture from pinned disclosures and EIA bulk data."""

import argparse
import json
import sys
from fractions import Fraction
from pathlib import Path
from zipfile import BadZipFile, ZipFile


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
STATES = ("AZ", "GA", "OH", "TX", "VA")
WEIGHTS_BPS = {"construction": 4000, "capex": 3500, "electricity": 2500}
SCALE = 1_000_000


def read_electricity(archive, periods):
    def series_id(state):
        return f"ELEC.SALES.{state}-COM.M"

    expected = {series_id(state).encode(): state for state in STATES}
    observations = {}
    with ZipFile(archive) as bundle, bundle.open("ELEC.txt") as data:
        for line in data:
            if not any(identifier in line for identifier in expected):
                continue
            series = json.loads(line, parse_float=str)
            state = expected.get(series.get("series_id", "").encode())
            if state is None:
                continue
            units = series["units"].lower()
            if units not in {"million kilowatthours", "thousand megawatthours"}:
                raise ValueError(f"{state}: unexpected EIA units {series['units']!r}")
            values = dict(series["data"])
            observations[state] = {
                "series_id": series["series_id"],
                "updated": series.get("last_updated") or series["updated"],
                "values": {period: values.get(period.replace("-", "")) for period in periods},
            }
            if len(observations) == len(STATES):
                break

    for state in STATES:
        if state not in observations:
            raise ValueError(f"EIA archive is missing {series_id(state)}")
        for period, value in observations[state]["values"].items():
            if value is None:
                raise ValueError(f"EIA archive is missing {state} sales for {period}")
    return observations


def component_totals(row):
    inputs = row["inputs"]
    construction = Fraction(inputs["construction_billions_usd_saar"])
    companies = inputs["capex_usd_millions"]
    if companies.keys() != {"MSFT", "AMZN", "GOOGL", "META"}:
        raise ValueError(f"{row['period']}: incomplete capex basket")
    capex = sum(
        term["usd_millions"] for terms in companies.values() for term in terms
    )
    states = inputs["electricity_million_kwh"]
    if states.keys() != set(STATES):
        raise ValueError(f"{row['period']}: incomplete electricity basket")
    electricity = sum(Fraction(value) for value in states.values())
    totals = {"construction": construction, "capex": capex, "electricity": electricity}
    if any(value <= 0 for value in totals.values()):
        raise ValueError(f"{row['period']}: all component totals must be positive")
    return totals


def recompute(rows, base_period):
    base = next(row for row in rows if row["period"] == base_period)
    base_totals = component_totals(base)
    values = []
    for row in rows:
        totals = component_totals(row)
        weighted_ratios = sum(
            weight * Fraction(totals[component], base_totals[component])
            for component, weight in WEIGHTS_BPS.items()
        )
        # 100 index points per unit of the basket. Fraction rounds ties to even.
        values.append(round(weighted_ratios * SCALE / 100))
    return values


def build(raw, observations):
    rows = []
    for sequence, (period, construction) in enumerate(
        sorted(raw["construction_billions_usd_saar"].items())
    ):
        capex_year = str(int(period[:4]) - 1)
        rows.append({
            "sequence": sequence,
            "period": period,
            "flags": ["published_snapshot"],
            "inputs": {
                "construction_billions_usd_saar": construction,
                "capex_usd_millions": raw["capex_trailing_year"][capex_year],
                "electricity_million_kwh": {
                    state: observations[state]["values"][period] for state in STATES
                },
            },
        })
    for row, value in zip(rows, recompute(rows, raw["base_period"]), strict=True):
        row["value"] = value
    return {
        "market": "DCX-PERP",
        "vintage": raw["vintage"],
        "base_period": raw["base_period"],
        "price_scale": SCALE,
        "weights_bps": WEIGHTS_BPS,
        "sources": {
            **raw["sources"],
            "electricity": {
                "url": "https://www.eia.gov/opendata/bulk/ELEC.zip",
                "location": "Monthly sales to ultimate customers, commercial sector",
                "series": {
                    state: {
                        "id": series["series_id"],
                        "updated": series["updated"],
                    }
                    for state, series in observations.items()
                },
            },
        },
        "prints": rows,
    }


def verify(fixture):
    if fixture["price_scale"] != SCALE or fixture["weights_bps"] != WEIGHTS_BPS:
        raise ValueError("unexpected DCX weights or scale")
    rows = fixture["prints"]
    periods = [row["period"] for row in rows]
    if not periods or periods != sorted(set(periods)) or periods[0] != fixture["base_period"]:
        raise ValueError("expected unique chronological periods starting at the base")
    if [row["sequence"] for row in rows] != list(range(len(rows))):
        raise ValueError("expected consecutive print sequences starting at zero")
    values = recompute(rows, fixture["base_period"])
    for row, value in zip(rows, values, strict=True):
        if row["value"] != value:
            raise ValueError(f"{row['period']}: stored {row['value']}, recomputed {value}")
        print(f"{row['period']}  {value // SCALE}.{value % SCALE:06d}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--eia", type=Path, metavar="ELEC.zip")
    mode.add_argument("--verify", type=Path, metavar="FIXTURE")
    options = parser.parse_args()
    if options.verify:
        verify(json.loads(options.verify.read_text()))
        return

    raw = json.loads((FIXTURES / "dcx_sources.json").read_text())
    observations = read_electricity(options.eia, raw["construction_billions_usd_saar"])
    json.dump(build(raw, observations), sys.stdout, indent=2)
    print()


if __name__ == "__main__":
    try:
        main()
    except (BadZipFile, OSError, ValueError, KeyError) as error:
        raise SystemExit(str(error)) from error
