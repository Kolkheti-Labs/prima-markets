import io
import json
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from dcx_fixture import FIXTURES, STATES, build, read_electricity, verify


class FixtureTests(unittest.TestCase):
    def test_extract_and_recompute(self):
        raw = json.loads((FIXTURES / "dcx_sources.json").read_text())
        raw["construction_billions_usd_saar"] = {"2024-01": "10", "2025-01": "20"}
        raw["capex_trailing_year"]["2024"] = raw["capex_trailing_year"]["2023"]
        series = [
            {
                "series_id": f"ELEC.SALES.{state}-COM.M",
                "units": "Million Kilowatthours",
                "last_updated": "test",
                "data": [["202401", 200.5], ["202501", 100.25]],
            }
            for state in STATES
        ]
        with TemporaryDirectory() as directory:
            archive = Path(directory) / "ELEC.zip"
            with ZipFile(archive, "w") as bundle:
                bundle.writestr("ELEC.txt", "\n".join(map(json.dumps, series)))
            readings = read_electricity(archive, raw["construction_billions_usd_saar"])
            with self.assertRaisesRegex(ValueError, "missing AZ sales for 2025-02"):
                read_electricity(archive, ("2025-02",))

        fixture = build(raw, readings)
        output = io.StringIO()
        with redirect_stdout(output):
            verify(fixture)
        self.assertEqual(output.getvalue().splitlines(), [
            "2024-01  100.000000",
            "2025-01  127.500000",
        ])
        fixture["prints"][1]["value"] += 1
        with redirect_stdout(io.StringIO()), self.assertRaisesRegex(ValueError, "recomputed"):
            verify(fixture)

    def test_round_half_to_even_at_final_precision(self):
        raw = json.loads((FIXTURES / "dcx_sources.json").read_text())
        raw["capex_trailing_year"]["2024"] = raw["capex_trailing_year"]["2023"]
        raw["construction_billions_usd_saar"] = {
            "2024-01": "80",
            "2025-01": "80.000001",
            "2025-02": "80.000003",
        }
        observations = {
            state: {
                "series_id": f"ELEC.SALES.{state}-COM.M",
                "updated": "test",
                "values": dict.fromkeys(raw["construction_billions_usd_saar"], 200),
            }
            for state in STATES
        }
        self.assertEqual(
            [row["value"] for row in build(raw, observations)["prints"]],
            [100_000_000, 100_000_000, 100_000_002],
        )
