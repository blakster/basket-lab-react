import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import pytest
from hypothesis import HealthCheck, example, given, settings, strategies as st

import app.ingest.cas as cas_module
import app.main as main_module
from app.cas_routes import CAS_MAX_BYTES
from app.db import init_db
from app.ingest.cas import map_demat_statement, map_statement, write_statement
from app.ingest.upload import MAX_BYTES
from app.portfolio import add_manual_transaction

PROP = settings(
    max_examples=8,
    deadline=None,
    derandomize=True,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
TEXT = st.text(alphabet=st.characters(whitelist_categories=("Ll", "Lu", "Nd")), min_size=1, max_size=12)


def memory_db():
    return init_db(":memory:")


def rta_statement(txns, *, amfi="123456", isin="INFABC123456", close=10.0, value=100.0):
    return {
        "statement_period": {"from": "2024-01-01", "to": "2024-12-31"},
        "folios": [{
            "amc": "Property AMC",
            "folio": "12345678",
            "schemes": [{
                "rta": "CAMS",
                "amfi": amfi,
                "isin": isin,
                "scheme": "Property Fund Direct Growth",
                "close": close,
                "valuation": {"date": "2024-12-31", "value": value},
                "transactions": txns,
            }],
        }],
    }


def txn(kind="PURCHASE", units=10.0, amount=100.0, day="2024-06-03"):
    return {"type": kind, "units": units, "amount": amount, "date": day}


@PROP
@example(kind="DIVIDEND_REINVEST", sign=-1, units=1.0, amount=10.0)
@example(kind="REVERSAL", sign=-1, units=1.0, amount=10.0)
@given(
    kind=st.sampled_from(["DIVIDEND_REINVEST", "REVERSAL"]),
    sign=st.sampled_from([-1, 1]),
    units=st.floats(min_value=0.01, max_value=10000, allow_nan=False),
    amount=st.floats(min_value=0.01, max_value=100000, allow_nan=False),
)
def test_1eaf13d_reinvest_and_reversal_rows_keep_cash_direction(kind, sign, units, amount):
    signed_units = sign * units
    signed_amount = sign * amount
    rows = map_statement(rta_statement([txn(kind, signed_units, signed_amount)]))
    assert rows["skipped"] == 0
    assert len(rows["transactions"]) == 1
    _identity, _account, _instrument, _day, mapped_kind, mapped_units, mapped_amount = rows["transactions"][0]
    assert mapped_kind == "dividend" if kind == "DIVIDEND_REINVEST" else mapped_kind == "sell"
    assert mapped_units == pytest.approx(units)
    assert mapped_amount == pytest.approx(amount)


@PROP
@given(
    txn_count=st.integers(min_value=1, max_value=5),
    amount=st.floats(min_value=0.01, max_value=100000, allow_nan=False),
)
def test_fc0c578_failed_import_writes_nothing_atomically(txn_count, amount):
    conn = memory_db()
    txns = [txn(amount=amount + index) for index in range(txn_count)]
    rows = map_statement(rta_statement(txns))
    rows["snapshots"].append(("2024-12-31", "missing-account", "missing-instrument", 1.0, 1.0))
    try:
        with pytest.raises(Exception):
            write_statement(conn, rows, "atomic-prop")
        for table in ("accounts", "instruments", "transactions", "snapshots"):
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
    finally:
        conn.close()


@PROP
@example(warnings=["partial parse"])
@given(warnings=st.lists(st.text(min_size=0, max_size=30), min_size=0, max_size=4))
def test_fc0c578_parser_warnings_survive_import_result(warnings):
    conn = memory_db()
    rows = map_statement(rta_statement([txn()]))
    rows["warnings"] = warnings
    try:
        result = write_statement(conn, rows, "warning-prop")
        assert result["warnings"] == warnings
    finally:
        conn.close()


@PROP
@given(
    repeat=st.integers(min_value=1, max_value=3),
    include_amfi=st.booleans(),
    units=st.floats(min_value=0.1, max_value=500, allow_nan=False),
    amount=st.floats(min_value=1, max_value=100000, allow_nan=False),
)
def test_3e5894f_statement_supersedes_manual_duplicate_but_preserves_repeats(
    repeat, include_amfi, units, amount
):
    conn = memory_db()
    day = "2024-06-03"
    manual = {
        "scheme": {
            "schemeCode": "999999",
            "isin": "INFABC123456",
            "name": "Property Fund Direct Growth",
        },
        "date": day,
        "kind": "buy",
        "units": units,
        "amount": amount,
    }
    try:
        hand = add_manual_transaction(conn, manual)
        assert hand["instrumentId"] == "amfi:999999"
        movements = [txn("PURCHASE", units, amount, day) for _ in range(repeat)]
        rows = map_statement(rta_statement(movements, amfi="123456" if include_amfi else None))
        write_statement(conn, rows, "statement-prop")
        total = conn.execute(
            "SELECT COUNT(*) FROM transactions WHERE date=? AND kind='buy' AND units=? AND amount=?",
            (day, units, amount),
        ).fetchone()[0]
        manual_left = conn.execute(
            "SELECT COUNT(*) FROM transactions WHERE import_id = 'manual'"
        ).fetchone()[0]
        assert total == repeat
        assert manual_left == 0
    finally:
        conn.close()


@PROP
@example(kind="REDEMPTION", sign=-1, units=1.0, amount=10.0)
@example(kind="PURCHASE", sign=-1, units=1.0, amount=10.0)
@given(
    kind=st.sampled_from(["PURCHASE", "PURCHASE_SIP", "REDEMPTION", "SWITCH_OUT"]),
    sign=st.sampled_from([-1, 1]),
    units=st.floats(min_value=0.01, max_value=10000, allow_nan=False),
    amount=st.floats(min_value=0.01, max_value=100000, allow_nan=False),
)
def test_b69f3bd_signed_statement_units_and_amounts_are_magnitudes(kind, sign, units, amount):
    rows = map_statement(rta_statement([txn(kind, sign * units, sign * amount)]))
    assert len(rows["transactions"]) == 1
    assert rows["transactions"][0][5] == pytest.approx(units)
    assert rows["transactions"][0][6] == pytest.approx(amount)


@PROP
@example(workers=3)
@given(workers=st.integers(min_value=2, max_value=4))
def test_fc0c578_cas_import_lock_serializes_pdf_parser(monkeypatch, workers):
    active = 0
    peak = 0
    guard = threading.Lock()

    def parse(*_args, **_kwargs):
        nonlocal active, peak
        with guard:
            active += 1
            peak = max(peak, active)
        time.sleep(0.01)
        with guard:
            active -= 1
        return rta_statement([])

    monkeypatch.setattr(cas_module.casparser, "read_cas_pdf", parse)
    conns = [memory_db() for _ in range(workers)]
    try:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            list(pool.map(lambda conn: cas_module.import_cas(conn, b"pdf", "pw"), conns))
        assert peak == 1
    finally:
        for conn in conns:
            conn.close()


@PROP
@given(content_type=st.sampled_from([
    "text/plain", "application/octet-stream", "text/json", "application/xml", ""
]))
def test_3e5894f_manual_entry_refuses_non_json_content_type(client, content_type):
    headers = {"content-type": content_type} if content_type else {}
    response = client.post("/api/portfolio/transactions", content="{}", headers=headers)
    assert response.status_code == 415


@PROP
@given(
    units=st.floats(min_value=0.1, max_value=500, allow_nan=False),
    amount=st.floats(min_value=1, max_value=100000, allow_nan=False),
)
def test_51ec002_manual_entry_waits_for_import_lock_off_event_loop(client, monkeypatch, units, amount):
    calls = []

    async def fake_threadpool(func, *args, **kwargs):
        calls.append(func)
        return func(*args, **kwargs)

    monkeypatch.setattr(main_module, "run_in_threadpool", fake_threadpool)
    body = {
        "scheme": {"schemeCode": "123456"},
        "date": "2024-06-03",
        "kind": "buy",
        "units": units,
        "amount": amount,
    }
    response = client.post("/api/portfolio/transactions", json=body)
    assert response.status_code in {200, 409}
    assert calls == [main_module._create_manual_transaction]


@PROP
@example(content_type="Application/JSON; charset=utf-8")
@example(content_type="application/json")
@given(content_type=st.sampled_from([
    "application/json", "Application/JSON", "APPLICATION/JSON; charset=utf-8",
    "application/json; charset=UTF-8",
]))
def test_51ec002_json_content_type_is_case_insensitive(client, content_type):
    response = client.post("/api/portfolio/transactions", content="{}", headers={"content-type": content_type})
    assert response.status_code != 415


@PROP
@example(units=True, amount=10.0)
@example(units=1.0, amount=False)
@given(
    units=st.one_of(st.booleans(), st.floats(min_value=0.1, max_value=1000, allow_nan=False)),
    amount=st.one_of(st.booleans(), st.floats(min_value=1, max_value=100000, allow_nan=False)),
)
def test_51ec002_manual_numbers_reject_booleans(units, amount):
    conn = memory_db()
    body = {
        "scheme": {"schemeCode": "123456"},
        "date": "2024-06-03",
        "kind": "buy",
        "units": units,
        "amount": amount,
    }
    try:
        if isinstance(units, bool) or isinstance(amount, bool):
            with pytest.raises(ValueError, match="must be a number"):
                add_manual_transaction(conn, body)
        else:
            assert add_manual_transaction(conn, body)["units"] == pytest.approx(units)
    finally:
        conn.close()


@PROP
@example(amfi_first=True)
@example(amfi_first=False)
@given(amfi_first=st.booleans())
def test_51ec002_manual_entry_prefers_amfi_instrument_for_shared_isin(amfi_first):
    conn = memory_db()
    pair = [
        ("amfi:123456", "mf", "Fund", "INFABC123456", None),
        ("isin:INFABC123456", "mf", "Fund", "INFABC123456", None),
    ]
    if not amfi_first:
        pair.reverse()
    try:
        conn.executemany("INSERT INTO instruments VALUES (?,?,?,?,?)", pair)
        conn.commit()
        row = add_manual_transaction(conn, {
            "scheme": {"schemeCode": "123456", "isin": "INFABC123456"}, "date": "2024-06-03",
            "kind": "buy", "units": 1, "amount": 10,
        })
        assert row["instrumentId"] == "amfi:123456"
    finally:
        conn.close()


@PROP
@example(cap=8, extra=1)
@example(cap=8, extra=0)
@given(cap=st.integers(min_value=8, max_value=30), extra=st.integers(min_value=-4, max_value=6))
def test_fce3d1e_cas_upload_cap_is_enforced_before_parsing(client, monkeypatch, cap, extra):
    monkeypatch.setattr("app.cas_routes.CAS_MAX_BYTES", cap)
    size = max(0, cap + extra)
    response = client.post(
        "/api/portfolio/import/cas",
        data={"password": "pw"},
        files={"file": ("statement.pdf", b"x" * size, "application/pdf")},
    )
    assert response.status_code == 413 if size > cap else response.status_code == 400


def test_c7267dc_cas_cap_is_four_times_the_filing_cap():
    assert CAS_MAX_BYTES == MAX_BYTES * 4


def demat_account(
    dp="DP1",
    client="C1",
    equities=None,
    mutual_funds=None,
    balance="0",
    nps_schemes=None,
):
    return {
        "dp_id": dp,
        "client_id": client,
        "name": "Property Investor",
        "balance": balance,
        "equities": equities or [],
        "mutual_funds": mutual_funds or [],
        "bonds": [],
        "nps_schemes": nps_schemes or [],
    }


def demat_data(accounts, day="31-Oct-2026", issuer="cdsl"):
    return {"statement_period": {"from": "01-Oct-2026", "to": day}, "file_type": issuer, "accounts": accounts}


def stock(isin="INEPROP01010", units=5.0, value=500.0, symbol="PROP", name="Prop Equity"):
    return {"isin": isin, "name": name, "symbol": symbol, "num_shares": units, "value": value}


def mf(isin="INFPROP01010", amfi="123456", folio="", units=5.0, value=500.0, name="Prop MF"):
    return {"isin": isin, "amfi": amfi, "folio": folio, "name": name, "balance": units, "value": value}


def replacement_data(flags, day):
    include_stock, include_demat_mf, include_folio_mf = flags
    first = demat_account(
        equities=[stock()] if include_stock else [],
        mutual_funds=[mf()] if include_demat_mf else [],
    )
    second = demat_account(
        dp="",
        client="",
        mutual_funds=[mf(isin="INFPROP02020", amfi="654321", folio="F9", name="Folio MF")] if include_folio_mf else [],
    )
    return demat_data([first, second], day=day)


def latest_snapshots(conn):
    return conn.execute(
        """
        SELECT s.account_id, s.instrument_id, s.date, s.units
        FROM snapshots s
        JOIN (SELECT account_id, instrument_id, MAX(date) AS max_date
              FROM snapshots GROUP BY account_id, instrument_id) latest
          ON latest.account_id=s.account_id AND latest.instrument_id=s.instrument_id
         AND latest.max_date=s.date
        """
    ).fetchall()


@st.composite
def replacement_flags(draw):
    flags = draw(st.lists(st.booleans(), min_size=3, max_size=3))
    if not any(flags):
        flags[draw(st.integers(min_value=0, max_value=2))] = True
    return tuple(flags)


@PROP
@example(first_flags=(True, True, False), second_flags=(True, False, False))
@given(first_flags=replacement_flags(), second_flags=replacement_flags())
def test_ad8628e_full_account_snapshots_drop_missing_instruments(first_flags, second_flags):
    conn = memory_db()
    try:
        write_statement(conn, map_demat_statement(replacement_data(first_flags, "31-Oct-2025")), "full-old")
        write_statement(conn, map_demat_statement(replacement_data(second_flags, "31-Oct-2026")), "full-new")
        latest = {(row[0], row[1]): row[3] for row in latest_snapshots(conn)}
        position_index = {
            ("cdsl:demat:DP1C1", "isin:INEPROP01010"): 0,
            ("cdsl:demat:DP1C1", "amfi:123456"): 1,
            ("cdsl:folio:F9", "amfi:654321"): 2,
        }
        for position, index in position_index.items():
            if first_flags[index]:
                assert position in latest
                assert latest[position] == pytest.approx(5.0 if second_flags[index] else 0.0)
    finally:
        conn.close()


@PROP
@example(first_flags=(True, True, True), second_flags=(False, False, False))
@example(first_flags=(False, False, True), second_flags=(True, True, False))
@given(first_flags=replacement_flags(), second_flags=replacement_flags())
def test_58ea808_reimport_replaces_dropped_depository_holdings(first_flags, second_flags):
    conn = memory_db()
    try:
        rows1 = map_demat_statement(replacement_data(first_flags, "31-Oct-2025"))
        write_statement(conn, rows1, "demat-old")
        first_positions = {
            (row["account_id"], row["instrument_id"])
            for row in conn.execute("SELECT account_id, instrument_id FROM snapshots")
        }
        rows2 = map_demat_statement(replacement_data(second_flags, "31-Oct-2026"))
        write_statement(conn, rows2, "demat-new")
        latest = {(row[0], row[1]): (row[2], row[3]) for row in latest_snapshots(conn)}
        position_index = {
            ("cdsl:demat:DP1C1", "isin:INEPROP01010"): 0,
            ("cdsl:demat:DP1C1", "amfi:123456"): 1,
            ("cdsl:folio:F9", "amfi:654321"): 2,
        }
        current = {
            position for position, index in position_index.items() if first_flags[index]
        }
        assert first_positions == current
        for position in first_positions:
            assert position in latest
            index = position_index[position]
            expected_units = 5.0 if second_flags[index] else 0.0
            assert latest[position][0] == "2026-10-31"
            assert latest[position][1] == pytest.approx(expected_units)
    finally:
        conn.close()


@PROP
@example(first_flags=(False, False, True), second_flags=(True, True, False))
@example(first_flags=(True, True, True), second_flags=(False, False, False))
@given(first_flags=replacement_flags(), second_flags=replacement_flags())
def test_72beade_older_statements_never_resurrect_tombstones(first_flags, second_flags):
    conn = memory_db()
    try:
        write_statement(conn, map_demat_statement(replacement_data(first_flags, "31-Oct-2025")), "demat-old")
        write_statement(conn, map_demat_statement(replacement_data(second_flags, "31-Oct-2026")), "demat-new")
        write_statement(conn, map_demat_statement(replacement_data(first_flags, "31-Oct-2025")), "demat-stale")
        for _account, _instrument, day, _units in latest_snapshots(conn):
            assert day == "2026-10-31"
    finally:
        conn.close()


@PROP
@given(noise=st.text(alphabet=st.sampled_from(["\x00", "\x01", "\x07", " ", "\t"]), min_size=1, max_size=4),
       word=TEXT)
def test_85913d0_depository_names_strip_controls_and_separators(noise, word):
    raw = f"9645 - {noise}{word}#EQ {noise}"
    data = demat_data([demat_account(equities=[stock(name=raw)])])
    rows = map_demat_statement(data)
    name = rows["instruments"][0][2]
    assert "#" not in name
    assert all(ch.isprintable() for ch in name)
    assert "  " not in name
    assert re.search(r"[A-Za-z0-9]", name)


@PROP
@example(symbol_first=True, symbol="PROP")
@example(symbol_first=False, symbol="PROP")
@given(symbol_first=st.booleans(), symbol=TEXT.map(lambda s: s.upper()))
def test_b340f88_stock_symbols_survive_across_accounts(symbol_first, symbol):
    first = stock(symbol=symbol if symbol_first else "", name="One")
    second = stock(symbol="" if symbol_first else symbol, name="Two")
    data = demat_data([
        demat_account(dp="DPA", client="A", equities=[first]),
        demat_account(dp="DPB", client="B", equities=[second]),
    ])
    rows = map_demat_statement(data)
    assert rows["instruments"][0][4] == symbol.upper()


@PROP
@given(import_id=TEXT)
def test_496fbaf_accountless_depository_parse_preserves_existing_snapshots(import_id):
    conn = memory_db()
    try:
        write_statement(conn, map_demat_statement(replacement_data((True, False, False), "31-Oct-2025")), "seed")
        before = conn.execute("SELECT COUNT(*) FROM snapshots").fetchone()[0]
        with pytest.raises(ValueError, match="no accounts"):
            write_statement(conn, map_demat_statement(demat_data([])), import_id)
        assert conn.execute("SELECT COUNT(*) FROM snapshots").fetchone()[0] == before
    finally:
        conn.close()


@PROP
@given(name=TEXT)
def test_ed84f77_parsed_empty_accounts_are_genuine_liquidation(name):
    rows = map_demat_statement(demat_data([demat_account(dp="", client="", equities=[], mutual_funds=[], nps_schemes=[{"name": name}])]))
    assert rows["accounts"] == []
    assert rows["snapshots"] == []
    assert rows["replace_snapshots"] is True


@PROP
@given(
    name=TEXT,
    balance=st.floats(min_value=0.01, max_value=1000, allow_nan=False),
    value=st.floats(min_value=0.01, max_value=100000, allow_nan=False),
)
def test_20877c3_degraded_depository_parse_never_wipes_holdings(name, balance, value):
    holding = mf(isin="", amfi="", name=name, units=balance, value=value)
    data = demat_data([demat_account(mutual_funds=[holding])])
    with pytest.raises(ValueError, match="could not be read"):
        map_demat_statement(data)


@PROP
@example(balance="10")
@example(balance="0")
@given(balance=st.one_of(
    st.floats(min_value=0.01, max_value=1000000, allow_nan=False).map(str),
    st.just("0"),
    st.sampled_from(["not-a-number", "NaN", "Infinity", "", " "]),
))
def test_80425d9_positive_balance_without_holdings_is_not_liquidation(balance):
    rows_or_error = demat_data([demat_account(balance=balance)])
    raw = "" if balance is None else str(balance)
    try:
        number = float(raw) if raw else 0.0
    except ValueError:
        number = float("nan")
    if not number == number or number > 0:
        with pytest.raises(ValueError, match="balances could not be read"):
            map_demat_statement(rows_or_error)
    else:
        mapped = map_demat_statement(rows_or_error)
        assert mapped["snapshots"] == []


@PROP
@given(nps_count=st.integers(min_value=0, max_value=3))
def test_6596ec9_nps_without_investment_accounts_is_rejected(nps_count):
    data = demat_data([])
    data["nps"] = {"schemes": [{"name": f"NPS {index}"} for index in range(nps_count)]}
    with pytest.raises(ValueError, match="no accounts"):
        map_demat_statement(data)


@PROP
@example(nps_count=1, has_dp_id=True)
@example(nps_count=1, has_dp_id=False)
@given(nps_count=st.integers(min_value=0, max_value=3), has_dp_id=st.booleans())
def test_f94d31c_liquidation_with_nps_rows_still_imports(nps_count, has_dp_id):
    schemes = [{"name": f"NPS {index}"} for index in range(nps_count)]
    account = demat_account(
        dp="DPN" if has_dp_id else "",
        client="CN" if has_dp_id else "",
        nps_schemes=schemes,
    )
    data = demat_data([account])
    data["nps"] = {"schemes": schemes}
    rows = map_demat_statement(data)
    assert rows["snapshots"] == []
    assert rows["replace_snapshots"] is True
