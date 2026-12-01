from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from app.db import init_db
from app.ingest.parse import load_holdings

_text = st.text(
    alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"), whitelist_characters=" -"),
    min_size=1,
    max_size=12,
)
_weight = st.floats(min_value=0.001, max_value=100.0, allow_nan=False, allow_infinity=False)
_row = st.fixed_dictionaries({
    "as_of": st.sampled_from(["2026-06-30", "2026-07-31"]),
    "scheme_code": st.sampled_from(["100001", "100002"]),
    "isin": st.one_of(st.none(), st.sampled_from(["INE000000001", "INE000000002"])),
    "instrument_name": _text,
    "asset_class": st.sampled_from(["equity", "debt", "cash"]),
    "sector": st.one_of(st.none(), st.sampled_from(["Energy", "Financial"])),
    "rating": st.one_of(st.none(), st.sampled_from(["AAA", "AA"])),
    "market_cap_bucket": st.sampled_from(["large", "mid", "small"]),
    "weight_pct": _weight,
})


def reference_merge(rows: list[dict]) -> list[dict]:
    merged = {}
    for row in rows:
        key = (row["as_of"], row["scheme_code"], row.get("isin") or "", row["instrument_name"])
        if key not in merged:
            merged[key] = dict(row)
        else:
            merged[key]["weight_pct"] += row["weight_pct"]
    return sorted(
        merged.values(),
        key=lambda row: (
            row["as_of"], row["scheme_code"], row.get("isin") or "", row["instrument_name"]
        ),
    )


def stored_holdings(conn) -> list[dict]:
    rows = conn.execute(
        """
        SELECT as_of, scheme_code, isin, instrument_name, asset_class, sector, rating,
               market_cap_bucket, weight_pct
        FROM holdings
        ORDER BY as_of, scheme_code, isin, instrument_name
        """
    ).fetchall()
    return [dict(row) for row in rows]


@given(st.lists(_row, max_size=24))
@settings(max_examples=35, derandomize=True, deadline=None)
def test_load_holdings_matches_slow_merge_oracle(rows):
    conn = init_db(":memory:")
    try:
        if rows:
            first = rows[0]
            conn.execute(
                """
                INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class,
                  sector, rating, market_cap_bucket, weight_pct)
                VALUES (?, ?, 'INEOLD', 'stale row', 'equity', 'Old', NULL, 'large', 99)
                """,
                (first["as_of"], first["scheme_code"]),
            )
            conn.commit()
        load_holdings(conn, rows)
        assert stored_holdings(conn) == reference_merge(rows)
    finally:
        conn.close()
