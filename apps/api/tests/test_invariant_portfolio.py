import tempfile
from datetime import date
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.db import init_db
from app.ingest.cas import KINDS, map_statement, write_statement
from app.portfolio import (
    DuplicateTransaction,
    MANUAL_IMPORT_ID,
    add_manual_transaction,
    delete_manual_transaction,
)


def _manual_body(**overrides):
    body = {
        "scheme": {"schemeCode": "123456", "name": "Fund", "isin": "INF000000001"},
        "date": "2024-01-01",
        "kind": "buy",
        "units": 1.0,
        "amount": 100.0,
    }
    body.update(overrides)
    return body


def _statement(transactions):
    return {
        "statement_period": {},
        "folios": [
            {
                "folio": "100001",
                "amc": "AMC",
                "rta": "CAMS",
                "schemes": [
                    {
                        "scheme": "Fund",
                        "isin": "INF000000001",
                        "rta": "CAMS",
                        "amfi": "123456",
                        "close": 10,
                        "valuation": {"date": "2024-06-30", "value": 1000},
                        "transactions": transactions,
                    }
                ],
            }
        ],
    }


@pytest.mark.parametrize("value", [0, -1, float("nan"), float("inf"), -float("inf"), True, "x"])
def test_manual_units_and_amount_are_finite_positive_numbers(db, value):
    for field in ("units", "amount"):
        with pytest.raises(ValueError):
            add_manual_transaction(db, _manual_body(**{field: value}))


@given(
    day=st.dates(min_value=date(2000, 1, 1), max_value=date.today()),
    units=st.floats(min_value=0.001, max_value=100000, allow_nan=False, allow_infinity=False),
    amount=st.floats(min_value=0.01, max_value=100000000, allow_nan=False, allow_infinity=False),
    kind=st.sampled_from(["buy", "sell"]),
)
@settings(max_examples=25, deadline=None)
def test_manual_transaction_round_trips_exactly(day, units, amount, kind):
    with tempfile.TemporaryDirectory() as tmp:
        conn = init_db(Path(tmp) / "basket.sqlite")
        created = add_manual_transaction(conn, _manual_body(date=day.isoformat(), units=units, amount=amount, kind=kind))
        row = conn.execute("SELECT * FROM transactions WHERE id = ?", (created["id"],)).fetchone()
        conn.close()
    assert row["date"] == day.isoformat()
    assert row["kind"] == kind
    assert row["units"] == units
    assert row["amount"] == amount
    assert row["import_id"] == MANUAL_IMPORT_ID


def test_manual_duplicate_matches_sip_as_buy_with_documented_rounding(db):
    conn = db
    conn.execute("INSERT INTO accounts (id, provider, label) VALUES ('cams:1', 'cams', 'CAMS')")
    conn.execute(
        "INSERT INTO instruments (id, kind, name, isin) VALUES ('amfi:123456', 'mf', 'Fund', 'INF000000001')"
    )
    conn.execute(
        "INSERT INTO transactions VALUES ('cas:1', 'cams:1', 'amfi:123456', '2024-01-01', 'sip', 1.0004, 100.004, 'cas')"
    )
    conn.commit()

    with pytest.raises(DuplicateTransaction):
        add_manual_transaction(conn, _manual_body(units=1.0, amount=100.0))


def test_delete_permission_depends_only_on_manual_import_id(db):
    conn = db
    conn.execute("INSERT INTO accounts (id, provider, label) VALUES ('cams:1', 'cams', 'CAMS')")
    conn.execute("INSERT INTO instruments (id, kind, name, isin) VALUES ('amfi:123456', 'mf', 'Fund', NULL)")
    conn.execute(
        "INSERT INTO transactions VALUES ('cas:1', 'cams:1', 'amfi:123456', '2024-01-01', 'buy', 1, 100, 'cas')"
    )
    conn.commit()
    # Complete reduced domain: import_id is either manual or not manual.
    assert delete_manual_transaction(conn, "missing") is False
    with pytest.raises(ValueError):
        delete_manual_transaction(conn, "cas:1")
    created = add_manual_transaction(conn, _manual_body(units=2.0, amount=200.0))
    assert delete_manual_transaction(conn, created["id"]) is True


@pytest.mark.xfail(strict=True, reason="product decision: incomplete CAS history can make a valid sell look over-large")
def test_manual_sell_never_exceeds_units_already_held(db):
    add_manual_transaction(db, _manual_body(units=1.0, amount=100.0))
    with pytest.raises(ValueError, match="sell units"):
        add_manual_transaction(db, _manual_body(kind="sell", units=1.001, amount=100.0))


@given(
    units=st.decimals(min_value="0.001", max_value="1000", places=3),
    amount=st.decimals(min_value="0.01", max_value="1000000", places=2),
    sign=st.sampled_from([1, -1]),
)
@settings(max_examples=30, deadline=None)
def test_cas_amounts_and_units_are_always_nonnegative_magnitudes(units, amount, sign):
    rows = map_statement(_statement([
        {
            "date": "2024-04-01",
            "type": "PURCHASE",
            "units": str(units * sign),
            "amount": str(amount * sign),
        }
    ]))

    assert rows["transactions"][0][5] == float(units)
    assert rows["transactions"][0][6] == float(amount)
    assert rows["transactions"][0][5] >= 0
    assert rows["transactions"][0][6] >= 0


def test_every_supported_cas_transaction_type_maps_exhaustively():
    transactions = [
        {
            "date": "2024-04-01",
            "type": cas_type,
            "units": "-1" if cas_type == "REVERSAL" else "1",
            "amount": "100",
        }
        for cas_type in KINDS
    ]
    rows = map_statement(_statement(transactions))
    assert [row[4] for row in rows["transactions"]] == [KINDS[cas_type] for cas_type in KINDS]
    assert len(rows["transactions"]) == 10


def test_identical_cas_rows_keep_occurrence_identities_for_small_domains():
    for count in range(1, 6):
        transaction = {"date": "2024-04-01", "type": "PURCHASE", "units": "5", "amount": "500"}
        rows = map_statement(_statement([dict(transaction) for _ in range(count)]))
        identities = [row[0] for row in rows["transactions"]]
        assert len(identities) == count
        assert len(set(identities)) == count


def test_cas_reimport_is_a_fixpoint_for_domain_tables(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    rows = map_statement(_statement([
        {"date": "2024-04-01", "type": "PURCHASE", "units": "5", "amount": "500"}
    ]))
    write_statement(conn, rows, "cas-1")
    before = {
        table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY rowid")]
        for table in ("accounts", "instruments", "transactions", "snapshots")
    }
    write_statement(conn, rows, "cas-1")
    after = {
        table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY rowid")]
        for table in ("accounts", "instruments", "transactions", "snapshots")
    }
    conn.close()
    assert after == before
