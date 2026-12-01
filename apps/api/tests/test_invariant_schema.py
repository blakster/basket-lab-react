import sqlite3

import pytest

from app.db import init_db


def _rejected(conn, sql, params):
    try:
        conn.execute(sql, params)
    except sqlite3.IntegrityError:
        conn.rollback()
        return True
    conn.rollback()
    return False


@pytest.mark.parametrize("kind", ["etf", "stock", "gold", "epf", "cash", "ulip", "other"])
def test_instrument_kind_constraint_accepts_only_declared_kinds(tmp_path, kind):
    conn = init_db(tmp_path / "basket.sqlite")
    conn.execute("INSERT INTO instruments (id, kind, name) VALUES (?, ?, ?)", (f"i:{kind}", kind, "x"))
    assert _rejected(
        conn,
        "INSERT INTO instruments (id, kind, name) VALUES ('bad', 'derivative', 'x')",
        (),
    )
    conn.close()


@pytest.mark.parametrize("provider", ["zerodha", "cams", "kfintech", "cdsl", "nsdl", "bank", "epfo", "manual"])
def test_account_provider_constraint_accepts_only_declared_providers(tmp_path, provider):
    conn = init_db(tmp_path / "basket.sqlite")
    conn.execute("INSERT INTO accounts (id, provider, label) VALUES (?, ?, ?)", (f"a:{provider}", provider, "x"))
    assert _rejected(
        conn,
        "INSERT INTO accounts (id, provider, label) VALUES ('bad', 'broker', 'x')",
        (),
    )
    conn.close()


@pytest.mark.parametrize("kind", ["buy", "sell", "sip", "dividend", "switch-in", "switch-out"])
def test_transaction_kind_constraint_accepts_only_declared_kinds(tmp_path, kind):
    conn = init_db(tmp_path / "basket.sqlite")
    conn.execute("INSERT INTO accounts (id, provider, label) VALUES ('a', 'manual', 'x')")
    conn.execute("INSERT INTO instruments (id, kind, name) VALUES ('i', 'mf', 'x')")
    conn.execute(
        "INSERT INTO transactions VALUES (?, 'a', 'i', '2026-01-01', ?, 1, 1, 'test')",
        (f"t:{kind}", kind),
    )
    assert _rejected(
        conn,
        "INSERT INTO transactions VALUES ('bad', 'a', 'i', '2026-01-01', 'redeem', 1, 1, 'test')",
        (),
    )
    conn.close()


def test_transaction_and_snapshot_foreign_keys_reject_orphans(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    assert _rejected(
        conn,
        "INSERT INTO transactions VALUES ('t', 'missing-account', 'missing-instrument', '2026-01-01', 'buy', 1, 1, 'test')",
        (),
    )
    assert _rejected(
        conn,
        "INSERT INTO snapshots VALUES ('2026-01-01', 'missing-account', 'missing-instrument', 1, 1)",
        (),
    )
    conn.close()


def test_primary_keys_reject_duplicate_identities(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    conn.execute("INSERT INTO accounts (id, provider, label) VALUES ('a', 'manual', 'x')")
    conn.execute("INSERT INTO instruments (id, kind, name) VALUES ('i', 'mf', 'x')")
    conn.commit()
    cases = [
        (
            "INSERT INTO transactions VALUES ('same', 'a', 'i', '2026-01-01', 'buy', 1, 1, 'test')",
            "INSERT INTO transactions VALUES ('same', 'a', 'i', '2026-01-02', 'sell', 1, 1, 'test')",
        ),
        (
            "INSERT INTO snapshots VALUES ('2026-01-01', 'a', 'i', 1, 1)",
            "INSERT INTO snapshots VALUES ('2026-01-01', 'a', 'i', 2, 2)",
        ),
        (
            "INSERT INTO holdings VALUES ('2026-01-31', 's', 'INE000000001', 'n', NULL, NULL, NULL, NULL, 1)",
            "INSERT INTO holdings VALUES ('2026-01-31', 's', 'INE000000001', 'n', NULL, NULL, NULL, NULL, 2)",
        ),
        (
            "INSERT INTO fundamentals VALUES ('2026-01-31', 's', NULL, NULL, NULL, NULL)",
            "INSERT INTO fundamentals VALUES ('2026-01-31', 's', NULL, NULL, NULL, NULL)",
        ),
        (
            "INSERT INTO mixes VALUES ('2026-01-31', 's', 'sector', 'Banks', 1)",
            "INSERT INTO mixes VALUES ('2026-01-31', 's', 'sector', 'Banks', 2)",
        ),
    ]
    for first, duplicate in cases:
        conn.execute(first)
        conn.commit()
        assert _rejected(conn, duplicate, ())
    conn.close()


def test_non_finite_weight_cannot_become_a_null_weight(tmp_path):
    conn = init_db(tmp_path / "basket.sqlite")
    assert _rejected(
        conn,
        "INSERT INTO holdings VALUES ('2026-01-31', 's', 'INE000000001', 'n', NULL, NULL, NULL, NULL, ?)",
        (float("nan"),),
    )
    conn.close()


def test_init_db_is_idempotent_and_preserves_rows(tmp_path):
    path = tmp_path / "basket.sqlite"
    conn = init_db(path)
    conn.execute("INSERT INTO instruments (id, kind, name) VALUES ('i', 'mf', 'x')")
    conn.commit()
    conn.close()
    conn = init_db(path)
    conn.close()
    conn = init_db(path)
    assert conn.execute("SELECT COUNT(*) FROM instruments").fetchone()[0] == 1
    conn.close()
