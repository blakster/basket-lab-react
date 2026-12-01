from __future__ import annotations

import argparse
import json
import tempfile
import time
from pathlib import Path

from bench.harness import results_json, run_benchmarks
from bench.seed import Scale, seed_database

PROFILES = {
    "full": Scale(),
    "small": Scale(schemes=30, months=4, holdings=20, transactions=300, instruments=30),
}


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark Basket Lab API hot paths.")
    parser.add_argument("--profile", choices=sorted(PROFILES), default="full")
    parser.add_argument("--reps", type=int, default=5)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    if args.reps < 1:
        parser.error("--reps must be greater than zero")

    with tempfile.TemporaryDirectory(prefix="basket-api-bench-") as tmp_s:
        tmp = Path(tmp_s)
        seed_start = time.perf_counter()
        ctx = seed_database(tmp / "bench.sqlite", PROFILES[args.profile])
        seed_ms = (time.perf_counter() - seed_start) * 1000
        try:
            results = run_benchmarks(ctx, tmp, reps=args.reps)
            rendered = json.loads(results_json(ctx, results, args.profile))
            rendered["seed_ms"] = round(seed_ms, 3)
            output = json.dumps(rendered, indent=2, sort_keys=True)
            if args.out:
                args.out.write_text(output + "\n", encoding="utf-8")
            print(output)
        finally:
            ctx.conn.close()


if __name__ == "__main__":
    main()
