import csv
import io
import sqlite3

import pytest

from app.db import init_db
from app.ingest.foliyo import _num
from app.ingest.parse import REQUIRED_HEADERS, load_holdings, load_mixes, parse_holdings_csv
from app.ingest.run import run_ingest


def _row(as_of="2026-07-31", scheme="s", isin="INE000000001", name="One", weight=1.0):
    return {
        "as_of": as_of,
        "scheme_code": scheme,
        "isin": isin,
        "instrument_name": name,
        "asset_class": "equity",
        "sector": "Banks",
        "rating": None,
        "market_cap_bucket": "large",
        "weight_pct": weight,
    }


def test_parse_requires_every_required_header_exhaustively():
    values = {
        "as_of": "2026-07-31",
        "scheme_code": "s",
        "isin": "INE000000001",
        "instrument_name": "One",
        "asset_class": "equity",
        "sector": "Banks",
        "rating": "AAA",
        "market_cap_bucket": "large",
        "weight_pct": "1.0",
    }
    failures = 0
    for mask in range(2 ** len(REQUIRED_HEADERS)):
        headers = [header for bit, header in enumerate(REQUIRED_HEADERS) if mask & (1 << bit)]
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(headers)
        writer.writerow([values[header] for header in headers])
        try:
            rows = parse_holdings_csv(buf.getvalue())
        except ValueError:
            failures += 1
            continue
        assert mask == 2 ** len(REQUIRED_HEADERS) - 1
        assert len(rows) == 1
    # 2^9 header subsets: only the complete subset parses.
    assert failures == 511


@pytest.mark.parametrize("bad", ["nan", "NaN", "inf", "-inf", "Infinity"])
def test_parse_rejects_non_finite_weights_and_metric_values(bad):
    text = (
        ",".join(REQUIRED_HEADERS) + ",pe,expense\n"
        f"2026-07-31,s,INE000000001,One,equity,Banks,AAA,large,{bad},1,1\n"
    )
    with pytest.raises(ValueError, match="finite"):
        parse_holdings_csv(text)
    text = text.replace(f"large,{bad},1,1", f"large,1,{bad},1")
    with pytest.raises(ValueError, match="finite"):
        parse_holdings_csv(text)


def test_foliyo_numbers_are_finite_or_missing():
    assert _num(float("nan")) is None
    assert _num(float("inf")) is None
    assert _num(-float("inf")) is None
    assert _num("1.25") == 1.25


def test_duplicate_holding_rows_merge_once_and_reingest_is_stable(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    rows = [_row(weight=1.25), _row(weight=2.5)]
    assert load_holdings(conn, rows) == 1
    stored = conn.execute("SELECT weight_pct FROM holdings").fetchone()["weight_pct"]
    assert stored == pytest.approx(3.75)
    before = conn.execute("SELECT * FROM holdings ORDER BY rowid").fetchall()
    assert load_holdings(conn, rows) == 1
    after = conn.execute("SELECT * FROM holdings ORDER BY rowid").fetchall()
    assert [tuple(row) for row in after] == [tuple(row) for row in before]
    conn.close()


def test_replacement_is_scoped_to_the_same_scheme_and_as_of(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    load_holdings(conn, [_row(as_of="2026-07-31", scheme="keep")])
    load_holdings(conn, [_row(as_of="2026-06-30", scheme="s")])
    load_holdings(conn, [_row(as_of="2026-07-31", scheme="s", name="New")])
    remaining = {
        (row["as_of"], row["scheme_code"], row["instrument_name"])
        for row in conn.execute("SELECT as_of, scheme_code, instrument_name FROM holdings")
    }
    assert remaining == {
        ("2026-07-31", "keep", "One"),
        ("2026-06-30", "s", "One"),
        ("2026-07-31", "s", "New"),
    }
    conn.close()


def test_duplicate_mix_rows_are_combined_and_reingest_is_stable(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    rows = [
        {"as_of": "2026-07-31", "scheme_code": "s", "kind": "sector", "label": "Banks", "weight_pct": 10.0},
        {"as_of": "2026-07-31", "scheme_code": "s", "kind": "sector", "label": "Banks", "weight_pct": 2.5},
    ]
    assert load_mixes(conn, rows) == 1
    assert conn.execute("SELECT weight_pct FROM mixes").fetchone()["weight_pct"] == pytest.approx(12.5)
    assert load_mixes(conn, rows) == 1
    assert conn.execute("SELECT COUNT(*) FROM mixes").fetchone()[0] == 1
    conn.close()


def test_failed_file_rolls_back_its_partial_write(tmp_path, monkeypatch):
    conn = init_db(tmp_path / "basket.sqlite")
    load_holdings(conn, [_row(scheme="victim")])
    path = tmp_path / "later.csv"
    path.write_text(
        ",".join(REQUIRED_HEADERS) + "\n"
        "2026-07-31,other,INE000000002,Two,equity,Banks,,large,1\n"
    )
    import app.ingest.run as ingest_run

    real_load = ingest_run.load_holdings

    def broken_load(conn_arg, rows):
        conn_arg.execute("DELETE FROM holdings WHERE scheme_code = 'victim'")
        conn_arg.execute("DELETE FROM holdings WHERE scheme_code = 'other'")
        raise sqlite3.IntegrityError("simulated write failure")

    monkeypatch.setattr(ingest_run, "load_holdings", broken_load)
    result = ingest_run.run_ingest(conn, month="2026-07", files=[path])
    monkeypatch.setattr(ingest_run, "load_holdings", real_load)

    assert result["files_failed"] == 1
    assert conn.execute("SELECT COUNT(*) FROM holdings WHERE scheme_code = 'victim'").fetchone()[0] == 1
    conn.close()
