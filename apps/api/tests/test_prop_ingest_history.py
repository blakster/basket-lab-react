import calendar
import csv
import io
import sqlite3
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from hypothesis import HealthCheck, example, given, settings, strategies as st
from openpyxl import Workbook

import app.ingest.ensure as ensure_module
import app.main as main_module
from app.db import connect_db, init_db
from app.filing_status import FilingStatus, record_filing_status
from app.ingest.amc_fetch import pick_latest_monthly_url
from app.ingest.ensure import ensure_filings
from app.ingest.excel import extract_sheet_metrics
from app.ingest.parse import REQUIRED_HEADERS, load_holdings, parse_holdings_csv
from app.ingest.scheme_master import SchemeMaster, join_scheme_codes
from app.ingest.upload import REJECT_MESSAGE, reject_filing
from app.insights import _rating_bucket

PROP = settings(
    max_examples=8,
    deadline=None,
    derandomize=True,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
TEXT = st.text(alphabet=st.characters(whitelist_categories=("Ll", "Lu", "Nd")), min_size=1, max_size=12)


def memory_db():
    return init_db(":memory:")


@st.composite
def holdings_rows(draw):
    row_count = draw(st.integers(min_value=1, max_value=6))
    rows = []
    for index in range(row_count):
        rows.append({
            "as_of": draw(st.dates(min_value=date(2020, 1, 1), max_value=date(2027, 12, 31))).isoformat(),
            "scheme_code": draw(st.integers(min_value=100000, max_value=999999).map(str)),
            "isin": draw(st.one_of(st.none(), TEXT.map(lambda s: "IN" + s.upper()))),
            "instrument_name": draw(TEXT),
            "asset_class": draw(st.one_of(st.none(), st.sampled_from(["equity", "debt", "cash"]))),
            "sector": draw(st.one_of(st.none(), TEXT)),
            "rating": draw(st.one_of(st.none(), TEXT)),
            "market_cap_bucket": draw(st.one_of(st.none(), st.sampled_from(["large", "mid", "small"]))),
            "weight_pct": draw(st.floats(min_value=0.01, max_value=100, allow_nan=False, allow_infinity=False)),
        })
    repeated = rows + draw(st.lists(st.sampled_from(rows), min_size=0, max_size=4))
    draw(st.randoms()).shuffle(repeated)
    return repeated


@PROP
@given(rows=holdings_rows())
def test_08d9901_reloading_holdings_replaces_same_month(rows):
    conn = memory_db()
    try:
        first = load_holdings(conn, rows)
        second = load_holdings(conn, rows)
        count = conn.execute("SELECT COUNT(*) FROM holdings").fetchone()[0]
        assert first == second == count
        grouped = conn.execute(
            "SELECT as_of, scheme_code, COUNT(*) FROM holdings GROUP BY as_of, scheme_code"
        ).fetchall()
        expected_weights = {}
        for row in rows:
            key = (
                row["as_of"], row["scheme_code"], str(row.get("isin") or ""), str(row.get("instrument_name") or "")
            )
            expected_weights[key] = expected_weights.get(key, 0.0) + row["weight_pct"]
        for as_of, scheme, n in grouped:
            expected = len({
                (str(r.get("isin") or ""), str(r.get("instrument_name") or ""))
                for r in rows if r["as_of"] == as_of and r["scheme_code"] == scheme
            })
            assert n == expected
        stored = conn.execute(
            "SELECT as_of, scheme_code, isin, instrument_name, weight_pct FROM holdings"
        )
        for row in stored:
            key = (row["as_of"], row["scheme_code"], str(row["isin"] or ""), str(row["instrument_name"] or ""))
            assert row["weight_pct"] == pytest.approx(expected_weights[key])
    finally:
        conn.close()


@PROP
@example(
    order=list(REQUIRED_HEADERS), pad_headers=True, extra_cell=True, weight=1.0, scheme="123456"
)
@given(
    order=st.permutations(list(REQUIRED_HEADERS)),
    pad_headers=st.booleans(),
    extra_cell=st.booleans(),
    weight=st.floats(min_value=0.01, max_value=100, allow_nan=False),
    scheme=st.integers(min_value=100000, max_value=999999).map(str),
)
def test_08d9901_csv_headers_ragged_rows_and_empty_values_normalize(
    order, pad_headers, extra_cell, weight, scheme
):
    headers = [(f" {h} " if pad_headers else h) for h in order]
    values = {
        "as_of": "2026-09-30",
        "scheme_code": scheme,
        "isin": "",
        "instrument_name": "Prop Holding",
        "asset_class": "",
        "sector": "",
        "rating": "",
        "market_cap_bucket": "",
        "weight_pct": str(weight),
    }
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(headers)
    row = [values[header.strip()] for header in headers]
    if extra_cell:
        row.append("ignored")
    writer.writerow(row)
    parsed = parse_holdings_csv(output.getvalue())
    assert len(parsed) == 1
    assert parsed[0]["scheme_code"] == scheme
    assert parsed[0]["weight_pct"] == pytest.approx(weight)
    assert parsed[0]["isin"] is None
    assert parsed[0]["asset_class"] is None
    assert parsed[0]["sector"] is None
    assert parsed[0]["rating"] is None
    assert parsed[0]["market_cap_bucket"] is None


@PROP
@example(prefix="CRISIL", separator="/", grade="AAA")
@example(prefix="ICRA", separator=" ", grade="BB+")
@given(
    prefix=st.sampled_from(["CRISIL", "ICRA", "CARE", "IND", ""]),
    separator=st.sampled_from([" ", "/", "|", "  "]),
    grade=st.sampled_from(["AAA", "AA+", "A1", "BBB-", "BB", "CCC", "D", "SOV"]),
)
def test_08d9901_rating_bucket_uses_rating_suffix(prefix, separator, grade):
    rating = f"{prefix}{separator}{grade}" if prefix else grade
    token = grade.upper()
    if token.startswith("AAA"):
        expected = "AAA"
    elif token.startswith("AA"):
        expected = "AA"
    elif token.startswith("BBB"):
        expected = "BBB"
    elif token.startswith("A"):
        expected = "A"
    elif token.startswith(("BB", "B", "CCC", "CC", "C", "D")):
        expected = "Below BBB"
    else:
        expected = "Unrated"
    assert _rating_bucket(rating) == expected


@PROP
@example(prepopulate=False)
@example(prepopulate=True)
@given(prepopulate=st.booleans())
def test_82ebba9_empty_database_seeds_fixture(monkeypatch, prepopulate):
    with tempfile.TemporaryDirectory() as directory:
        path = main_module.Path(directory) / "startup.sqlite"
        if prepopulate:
            seed = init_db(path)
            seed.execute(
                "INSERT INTO holdings VALUES ('2026-01-31','1',NULL,'Existing',NULL,NULL,NULL,NULL,1.0)"
            )
            seed.commit()
            seed.close()
        monkeypatch.setattr(main_module, "DB_PATH", path)
        with TestClient(main_module.app):
            pass
        conn = connect_db(path)
        try:
            count = conn.execute("SELECT COUNT(*) FROM holdings").fetchone()[0]
            assert count == 1 if prepopulate else count > 1
        finally:
            conn.close()


@st.composite
def monthly_urls(draw):
    year = draw(st.integers(min_value=2020, max_value=2030))
    month = draw(st.integers(min_value=1, max_value=12))
    other = draw(st.integers(min_value=1, max_value=12))
    if other == month:
        other = other % 12 + 1
    names = list(calendar.month_name)

    def url(m):
        return f"https://amc.example/files/Monthly-Portfolio-{names[m]}-{year}.xlsx"

    urls = [url(other)]
    if draw(st.booleans()):
        urls.append(url(month))
    urls.extend([
        "https://amc.example/files/RiskParameter.xlsx",
        "https://amc.example/files/fortnightly-portfolio.xlsx",
    ])
    draw(st.randoms()).shuffle(urls)
    return year, month, urls


@PROP
@example(data=(2026, 8, ["https://amc.example/files/Monthly-Portfolio-July-2026.xlsx"]))
@given(data=monthly_urls())
def test_b5bb339_filing_month_selects_only_requested_month(data):
    year, month, urls = data
    picked = pick_latest_monthly_url(urls, month=f"{year}-{month:02d}")
    has_match = any(calendar.month_name[month].lower() in url.lower() for url in urls)
    if has_match:
        assert picked is not None
        assert calendar.month_name[month].lower() in picked.lower()
    else:
        assert picked is None


@PROP
@given(
    codes=st.lists(st.integers(min_value=100000, max_value=999999).map(str), min_size=1, max_size=4, unique=True),
    weights=st.lists(st.floats(min_value=0, max_value=100, allow_nan=False), min_size=1, max_size=4),
)
def test_e624264_insights_never_blocks_on_ensure(client, monkeypatch, codes, weights):
    calls = []
    monkeypatch.setattr(main_module, "ensure_filings", lambda *args, **kwargs: calls.append(args))
    funds = [
        {"schemeCode": code, "weight": weights[index % len(weights)]}
        for index, code in enumerate(codes)
    ]
    response = client.post("/api/insights", json={"baskets": [{"id": "b", "funds": funds}]})
    assert response.status_code == 200
    assert calls == []


def payload(as_of="2026-09-30"):
    return {
        "overview": {"fund_house": "Prop AMC"},
        "holdings": {
            "as_of": as_of,
            "items": [{"name": "Prop Holding", "weight_pct": 10.0, "sector": "Financial"}],
        },
    }


@PROP
@given(extra_codes=st.lists(st.integers(min_value=200000, max_value=999999).map(str), min_size=0, max_size=3, unique=True))
def test_e624264_ensure_endpoint_does_not_skip_schemes_with_holdings(client, monkeypatch, extra_codes):
    calls = []

    def fake_locked(conn, codes, *, incoming):
        calls.append(list(codes))
        return {"fetched": 0, "missing": [], "amcs": [], "filings": []}

    monkeypatch.setattr(main_module, "_locked_ensure_filings", fake_locked)
    codes = ["122639", *extra_codes]
    response = client.post("/api/ingest/ensure", json={"schemeCodes": codes})
    assert response.status_code == 200
    assert calls == [codes]


@PROP
@given(code=st.integers(min_value=100000, max_value=999999).map(str))
def test_6af3114_fresh_status_provenance_is_preserved(code):
    conn = memory_db()
    try:
        month = "2026-09"
        original = FilingStatus(code, "fresh", month, "old-attempt", "old-finish", "2026-09-30", "Old AMC", "old-url", "already current")
        record_filing_status(conn, original)

        def fetch(_code):
            raise AssertionError("fresh filing must not be fetched")

        result = ensure_filings(conn, [code], month=month, fetch=fetch)
        filing = result["filings"][0]
        assert filing["state"] == "fresh"
        assert filing["amc"] == "Old AMC"
        assert filing["sourceUrl"] == "old-url"
        assert filing["reason"] == "already current"
    finally:
        conn.close()


@PROP
@given(
    scheme_isin=TEXT.map(lambda s: "INF" + s.upper()),
    weight=st.floats(min_value=0.01, max_value=100, allow_nan=False),
)
def test_3f8baaf_holding_isin_is_never_a_scheme_identifier(scheme_isin, weight):
    master = SchemeMaster.from_rows([{
        "scheme_code": "123456",
        "scheme_name": "Prop Fund Direct Growth",
        "isin": scheme_isin,
    }])
    rows = [{"isin": scheme_isin, "instrument_name": "Holding", "weight_pct": weight}]
    assert join_scheme_codes(rows, master, month="2026-09") == []


@PROP
@given(family=TEXT, suffix=st.sampled_from(["", " Index", " Opportunities"]))
def test_3f8baaf_scheme_lookup_prefers_direct_growth(family, suffix):
    base = f"{family} Fund{suffix}"
    master = SchemeMaster.from_rows([
        {"scheme_code": "R", "scheme_name": f"{base} Regular Plan Growth", "isin": "INF1"},
        {"scheme_code": "D", "scheme_name": f"{base} Direct Plan Growth", "isin": "INF2"},
        {"scheme_code": "B", "scheme_name": f"{base} Direct Plan Bonus", "isin": "INF3"},
    ])
    assert master.lookup(scheme_name=base) == "D"


@PROP
@given(
    leading_blanks=st.integers(min_value=1, max_value=3),
    aum=st.floats(min_value=1000, max_value=999999, allow_nan=False),
    turnover=st.floats(min_value=0.01, max_value=5, allow_nan=False),
    order=st.permutations(["date", "aum", "turnover"]),
)
def test_f498e91_metrics_ignore_blank_columns_before_labels(leading_blanks, aum, turnover, order):
    wb = Workbook()
    ws = wb.active
    label_col = leading_blanks + 1
    rows = {
        "date": ("Portfolio as on Jul 31,2026",),
        "aum": ("Total Net Assets", aum),
        "turnover": ("Portfolio turnover Ratio", f"{turnover} times"),
    }
    for row_index, key in enumerate(order, start=1):
        values = rows[key]
        ws.cell(row_index, label_col, values[0])
        if len(values) > 1:
            ws.cell(row_index, label_col + 1, values[1])
    metrics = extract_sheet_metrics(ws)
    assert metrics["as_of"] == "2026-07-31"
    assert metrics["aum_cr"] == pytest.approx(aum / 100.0)
    assert metrics["turnover"] == pytest.approx(turnover)


@PROP
@given(
    stem=TEXT,
    suffix=st.sampled_from([".csv", ".xlsx", ".xlsm", ".xls", ".pdf", ".txt", "", ".CSV", ".XLSX"]),
    size=st.integers(min_value=0, max_value=80),
)
def test_9fd7df2_http_upload_uses_one_reject_rule(client, monkeypatch, stem, suffix, size):
    monkeypatch.setattr("app.ingest.upload.MAX_BYTES", 32)
    name = stem + suffix
    data = b"x" * size
    response = client.post(
        "/api/ingest/upload",
        data={"schemeCode": "122639"},
        files={"file": (name, data, "application/octet-stream")},
    )
    assert reject_filing(name, size) is None or response.json()["message"] == REJECT_MESSAGE
    if reject_filing(name, size) is None:
        assert response.json()["error"] == "parse-failed"
    else:
        assert response.status_code == 422
        assert response.json()["error"] == "bad_request"


def test_238be5a_filing_uploads_declare_multipart_dependency():
    pyproject = main_module.Path(__file__).resolve().parents[1] / "pyproject.toml"
    assert "python-multipart" in pyproject.read_text()


@PROP
@given(
    orphan_account=TEXT.map(lambda s: "missing:" + s),
    orphan_instrument=TEXT.map(lambda s: "missing:" + s),
    amount=st.floats(min_value=0.01, max_value=10000, allow_nan=False),
)
def test_9075bb0_foreign_keys_reject_orphan_transactions(orphan_account, orphan_instrument, amount):
    conn = memory_db()
    try:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO transactions VALUES ('tx',?,?, '2026-01-01','buy',1,?, 'import')",
                (orphan_account, orphan_instrument, amount),
            )
        assert conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] == 0
    finally:
        conn.close()


@PROP
@given(rounds=st.integers(min_value=1, max_value=5))
def test_00cba57_connection_crosses_threads_with_foreign_keys(rounds):
    conn = memory_db()
    errors = []

    def worker():
        try:
            for _ in range(rounds):
                conn.execute("SELECT 1").fetchone()
                assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        except Exception as exc:
            errors.append(exc)

    thread = threading.Thread(target=worker)
    thread.start()
    thread.join()
    conn.close()
    assert errors == []


@PROP
@example(endpoint="ingest")
@example(endpoint="ensure")
@example(endpoint="upload")
@given(endpoint=st.sampled_from(["ingest", "ensure", "upload"]))
def test_f2cc20c_ingest_endpoints_offload_blocking_writes(client, monkeypatch, endpoint):
    calls = []

    def fake_run(*args, **kwargs):
        return {"files_ok": 1, "files_failed": 0, "notes": None}

    def fake_ensure(*args, **kwargs):
        return {"fetched": 0, "missing": [], "amcs": [], "filings": []}

    def fake_upload(*args, **kwargs):
        return FilingStatus("1", "parse-failed", "2026-09", "now", "now", None, None, None, "fixture")

    async def fake_threadpool(func, *args, **kwargs):
        calls.append(func)
        return func(*args, **kwargs)

    monkeypatch.setattr(main_module, "_locked_run_ingest", fake_run)
    monkeypatch.setattr(main_module, "_locked_ensure_filings", fake_ensure)
    monkeypatch.setattr(main_module, "_locked_upload_filing", fake_upload)
    monkeypatch.setattr(main_module, "run_in_threadpool", fake_threadpool)
    if endpoint == "ingest":
        response = client.post("/api/ingest", json={"source": "fixture"})
        expected = fake_run
    elif endpoint == "ensure":
        response = client.post("/api/ingest/ensure", json={"schemeCodes": ["122639"]})
        expected = fake_ensure
    else:
        response = client.post(
            "/api/ingest/upload",
            data={"schemeCode": "122639"},
            files={"file": ("upload.csv", b"x", "text/csv")},
        )
        expected = fake_upload
    assert response.status_code == 200
    assert calls == [expected]


@settings(max_examples=2, deadline=None, derandomize=True)
@given(count=st.integers(min_value=9, max_value=12))
def test_cf13d58_fetch_workers_stay_bounded(count):
    conn = memory_db()
    active = 0
    peak = 0
    lock = threading.Lock()
    all_started = threading.Event()

    def fetch(_code):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
            if active == count:
                all_started.set()
        all_started.wait(0.2)
        with lock:
            active -= 1
        return payload()

    codes = [f"8{index:05d}" for index in range(count)]
    try:
        result = ensure_filings(conn, codes, month="2026-09", fetch=fetch)
        assert result["fetched"] == count
        assert 2 <= peak <= 8
    finally:
        conn.close()


@PROP
@given(
    fail_index=st.integers(min_value=0, max_value=3),
    extra=st.integers(min_value=0, max_value=2),
)
def test_cf13d58_unexpected_fetch_errors_keep_sequential_abort_order(fail_index, extra):
    conn = memory_db()
    codes = [f"9{index:05d}" for index in range(4 + extra)]
    fail_index = fail_index % len(codes)

    def fetch(code):
        if code == codes[fail_index]:
            raise RuntimeError("boom")
        return payload()

    try:
        with pytest.raises(RuntimeError, match="boom"):
            ensure_filings(conn, codes, month="2026-09", fetch=fetch)
        for code in codes[:fail_index]:
            assert conn.execute("SELECT COUNT(*) FROM holdings WHERE scheme_code=?", (code,)).fetchone()[0] > 0
        for code in codes[fail_index:]:
            assert conn.execute("SELECT COUNT(*) FROM holdings WHERE scheme_code=?", (code,)).fetchone()[0] == 0
    finally:
        conn.close()


@PROP
@example(kinds=[0, 0, 0, 0])
@example(kinds=[0, 1, 2, 0, 1, 2])
@given(kinds=st.lists(st.integers(min_value=0, max_value=2), min_size=4, max_size=7))
def test_e462f46_ingest_writer_locks_never_overlap(monkeypatch, kinds):
    active = 0
    peak = 0
    lock = threading.Lock()

    def critical():
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.01)
        with lock:
            active -= 1
        return {"ok": True}

    monkeypatch.setattr(main_module, "run_ingest", lambda *args, **kwargs: critical())
    monkeypatch.setattr(main_module, "upload_filing", lambda *args, **kwargs: critical())

    def persist(*_args, **_kwargs):
        critical()
        return SimpleNamespace(amc=None, source_url=None)

    monkeypatch.setattr(ensure_module, "persist_fund_details", persist)

    def call(kind):
        if kind == 0:
            return main_module._locked_run_ingest(None, month="2026-09", files=[], notes=None, master=None)
        if kind == 1:
            # The fetch stays outside the lock. The overlap is the persist.
            with tempfile.TemporaryDirectory() as tmp:
                conn = init_db(f"{tmp}/basket.sqlite")
                try:
                    return ensure_filings(conn, ["1"], month="2026-09", fetch=lambda _code: {})
                finally:
                    conn.close()
        return main_module._locked_upload_filing(None, "1", SimpleNamespace(name="x.csv"), month="2026-09")

    with ThreadPoolExecutor(max_workers=len(kinds)) as pool:
        list(pool.map(call, kinds))
    assert peak == 1


@PROP
@given(failures=st.integers(min_value=1, max_value=3))
def test_fce3d1e_failed_scheme_master_load_is_not_cached(monkeypatch, failures):
    master = SchemeMaster.from_rows([{"scheme_code": "1", "scheme_name": "Fund", "isin": "INF"}])
    calls = 0

    def load(_path):
        nonlocal calls
        calls += 1
        if calls <= failures:
            raise OSError("cache miss")
        return master

    monkeypatch.setattr(main_module.SchemeMaster, "load_cached", classmethod(lambda cls, path: load(path)))
    fake_app = SimpleNamespace(state=SimpleNamespace(cache_db_path=":memory:"))
    empty = main_module._scheme_master(fake_app)
    assert "scheme_master" not in vars(fake_app.state)
    for _ in range(failures - 1):
        main_module._scheme_master(fake_app)
    assert main_module._scheme_master(fake_app) is master
    assert empty is not master
