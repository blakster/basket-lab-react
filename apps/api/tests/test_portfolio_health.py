import pytest

from app.ingest.scheme_master import SchemeMaster
from app.main import app
from app.portfolio_health import SecurityRegistry


@pytest.fixture
def master(monkeypatch):
    rows = [
        {
            "scheme_code": "FLEXA",
            "scheme_name": "Example Flexi Cap Fund A Direct Growth",
            "isin": "INF00000000A",
            "category": "Equity Scheme - Flexi Cap Fund",
            "category_sub": "Flexi Cap Fund",
        },
        {
            "scheme_code": "FLEXB",
            "scheme_name": "Example Flexi Cap Fund B Direct Growth",
            "isin": "INF00000000B",
            "category": "Equity Scheme - Flexi Cap Fund",
            "category_sub": "Flexi Cap Fund",
        },
    ]
    master = SchemeMaster.from_rows(rows)
    monkeypatch.setattr(app.state, "scheme_master", master, raising=False)
    return master


def _positions():
    return [
        {
            "instrumentId": "amfi:FLEXA",
            "kind": "mf",
            "name": "Example Flexi Cap Fund A Direct Growth",
            "isin": "INF00000000A",
            "schemeCode": "FLEXA",
            "portfolioPct": 40.0,
        },
        {
            "instrumentId": "amfi:FLEXB",
            "kind": "mf",
            "name": "Example Flexi Cap Fund B Direct Growth",
            "isin": "INF00000000B",
            "schemeCode": "FLEXB",
            "portfolioPct": 30.0,
        },
        {
            "instrumentId": "isin:INE040A01034",
            "kind": "stock",
            "name": "HDFC Bank Limited Equity Shares",
            "isin": "INE040A01034",
            "symbol": "HDFCBANK",
            "schemeCode": None,
            "portfolioPct": 20.0,
        },
    ]


def _insert_holdings(db):
    rows = [
        ("2026-09-30", "FLEXA", "INE040A01034", "HDFC Bank", "equity", "Financial", "large", 60.0),
        ("2026-09-30", "FLEXA", "INE002A01018", "Reliance Industries", "equity", "Energy", "large", 10.0),
        ("2026-09-30", "FLEXB", "INE040A01034", "HDFC Bank", "equity", "Financial", "large", 50.0),
        ("2026-09-30", "FLEXB", "INE002A01018", "Reliance Industries", "equity", "Energy", "large", 20.0),
    ]
    for as_of, scheme, isin, name, asset, sector, mcap, weight in rows:
        db.execute(
            "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
            (as_of, scheme, isin, name, asset, sector, None, mcap, weight),
        )
    db.commit()


def test_health_counts_direct_stocks_in_overlap_concentration_and_categories(
    db, client, master
):
    _insert_holdings(db)

    res = client.post("/api/portfolio/health", json={"positions": _positions()})

    assert res.status_code == 200
    body = res.json()
    assert body["asOf"] == "2026-09-30"
    assert body["coverage"] == {
        "mfTotal": 2,
        "mfWithFilings": 2,
        "directStockTotal": 1,
        "directStockWithSector": 1,
    }

    overlap = body["overlaps"][0]
    assert overlap["fundAId"] == "amfi:FLEXA"
    assert overlap["fundBId"] == "amfi:FLEXB"
    assert overlap["pct"] == pytest.approx(60.0)
    assert overlap["holdings"][0]["name"] == "HDFC Bank"
    assert overlap["holdings"][0]["minWeight"] == pytest.approx(50.0)

    hdfc = next(row for row in body["stockExposures"] if row["name"] == "HDFC Bank")
    assert hdfc["portfolioPct"] == pytest.approx(59.0)
    assert hdfc["directPct"] == pytest.approx(20.0)
    assert hdfc["fundPct"] == pytest.approx(39.0)
    assert hdfc["sector"] == "Financial"

    financial = body["sectorExposures"][0]
    assert financial["label"] == "Financial"
    assert financial["portfolioPct"] == pytest.approx(59.0)
    assert financial["directPct"] == pytest.approx(20.0)
    assert financial["fundPct"] == pytest.approx(39.0)

    category = body["duplicateCategories"][0]
    assert category["category"] == "Flexi Cap Fund"
    assert category["portfolioPct"] == pytest.approx(70.0)
    assert [fund["instrumentId"] for fund in category["funds"]] == [
        "amfi:FLEXA",
        "amfi:FLEXB",
    ]

    assert {flag["kind"] for flag in body["flags"]} == {
        "overlap",
        "stock",
        "sector",
        "category",
    }
    assert body["thresholds"] == {"overlap": 30.0, "stock": 15.0, "sector": 30.0}


def test_health_matches_direct_stock_names_to_filing_names(db, client, master):
    db.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
        ("2026-09-30", "FLEXA", None, "HDFC Bank Ltd", "equity", "Financial Services", None, "large", 50.0),
    )
    db.commit()
    positions = _positions()[:1] + [
        {
            "instrumentId": "isin:INE040A01034",
            "kind": "stock",
            "name": "HDFC Bank Limited",
            "isin": "INE040A01034",
            "symbol": "HDFCBANK",
            "schemeCode": None,
            "portfolioPct": 10.0,
        }
    ]

    body = client.post("/api/portfolio/health", json={"positions": positions}).json()

    hdfc = body["stockExposures"][0]
    assert hdfc["portfolioPct"] == pytest.approx(30.0)
    assert hdfc["directPct"] == pytest.approx(10.0)
    assert hdfc["fundPct"] == pytest.approx(20.0)
    assert hdfc["sector"] == "Financial Services"


def test_health_reports_missing_filings_without_inventing_overlap(db, client, master):
    res = client.post(
        "/api/portfolio/health",
        json={"positions": _positions()[:2]},
    )

    assert res.status_code == 200
    body = res.json()
    assert body["coverage"]["mfWithFilings"] == 0
    assert body["overlaps"] == []
    assert body["duplicateCategories"][0]["category"] == "Flexi Cap Fund"
    assert not any(flag["kind"] == "overlap" for flag in body["flags"])


def test_health_rejects_invalid_positions(client):
    res = client.post("/api/portfolio/health", json={"positions": [{"kind": "mf"}]})

    assert res.status_code == 422
    assert res.json()["detail"]


def test_health_uses_reported_sector_totals(db, client, master):
    _insert_holdings(db)
    db.execute(
        "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES (?,?,?,?,?)",
        ("2026-09-30", "FLEXA", "sector", "Financial", 80.0),
    )
    db.commit()

    body = client.post("/api/portfolio/health", json={"positions": _positions()}).json()

    financial = next(row for row in body["sectorExposures"] if row["label"] == "Financial")
    assert financial["portfolioPct"] == pytest.approx(20.0 + 32.0 + 15.0)


def test_health_excludes_government_bonds_from_stock_exposure(db, client, master):
    db.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
        ("2026-09-30", "FLEXA", None, "7.10% Government Bond 2034", None, None, None, None, 90.0),
    )
    db.commit()

    body = client.post("/api/portfolio/health", json={"positions": _positions()[:1]}).json()

    assert body["stockExposures"] == []


def test_health_merges_duplicate_ids_for_one_scheme(db, client, master):
    _insert_holdings(db)
    positions = _positions()[:1] + [
        {
            "instrumentId": "isin:INF00000000A",
            "kind": "mf",
            "name": "Example Flexi Cap Fund A Direct Growth",
            "isin": "INF00000000A",
            "schemeCode": "FLEXA",
            "portfolioPct": 10.0,
        }
    ]

    body = client.post("/api/portfolio/health", json={"positions": positions}).json()

    assert body["overlaps"] == []
    assert body["duplicateCategories"] == []
    assert body["coverage"]["mfTotal"] == 1
    assert body["stockExposures"][0]["fundPct"] == pytest.approx(30.0)


def test_health_uses_one_sector_per_stock_when_labels_differ(db, client, master):
    rows = [
        ("FLEXA", "INE040A01034", "HDFC Bank", "Financial", 50.0),
        ("FLEXB", "INE040A01034", "HDFC Bank", "Banks", 50.0),
    ]
    for scheme, isin, name, sector, weight in rows:
        db.execute(
            "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
            ("2026-09-30", scheme, isin, name, "equity", sector, None, "large", weight),
        )
    db.commit()

    body = client.post("/api/portfolio/health", json={"positions": _positions()[:2]}).json()

    assert len(body["sectorExposures"]) == 1
    assert body["sectorExposures"][0]["portfolioPct"] == pytest.approx(35.0)


def test_health_rekeys_weights_after_later_alias_rows(db, client, master):
    rows = [
        (None, "HDFC Bk", 50.0),
        ("INE040A01034", "HDFC Bk", 0.0),
    ]
    for isin, name, weight in rows:
        db.execute(
            "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
            ("2026-09-30", "FLEXA", isin, name, None, "Financial", None, None, weight),
        )
    db.commit()
    positions = [_positions()[0], _positions()[2]]

    body = client.post("/api/portfolio/health", json={"positions": positions}).json()

    assert len(body["stockExposures"]) == 1
    assert body["stockExposures"][0]["portfolioPct"] == pytest.approx(40.0)


def test_health_keeps_stock_names_containing_bond(db, client, master):
    db.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
        ("2026-09-30", "FLEXA", None, "Bondada Engineering", None, "Industrials", None, None, 50.0),
    )
    db.commit()

    body = client.post("/api/portfolio/health", json={"positions": _positions()[:1]}).json()

    assert body["stockExposures"][0]["name"] == "Bondada Engineering"


def test_health_uses_sector_breakdown_without_stock_rows(db, client, master):
    db.execute(
        "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES (?,?,?,?,?)",
        ("2026-09-30", "FLEXA", "sector", "Financial", 80.0),
    )
    db.commit()

    body = client.post("/api/portfolio/health", json={"positions": _positions()[:1]}).json()

    assert body["sectorExposures"][0]["portfolioPct"] == pytest.approx(32.0)


def test_health_preserves_same_isin_name_aliases(db, client, master):
    db.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
        ("2026-09-30", "FLEXA", None, "Housing Development Finance Corporation Bank", "equity", "Financial", None, None, 50.0),
    )
    db.commit()
    positions = [
        _positions()[0],
        {
            "instrumentId": "stock-a",
            "kind": "stock",
            "name": "HDFC Bank Limited",
            "isin": "INE040A01034",
            "schemeCode": None,
            "portfolioPct": 6.0,
        },
        {
            "instrumentId": "stock-b",
            "kind": "stock",
            "name": "Housing Development Finance Corporation Bank",
            "isin": "INE040A01034",
            "schemeCode": None,
            "portfolioPct": 4.0,
        },
    ]

    body = client.post("/api/portfolio/health", json={"positions": positions}).json()

    hdfc = next(row for row in body["stockExposures"] if row["directPct"] > 0)
    assert hdfc["directPct"] == pytest.approx(10.0)
    assert hdfc["fundPct"] == pytest.approx(20.0)


def test_health_accepts_large_position_lists(client):
    positions = [
        {
            "instrumentId": f"mf:{index}",
            "kind": "mf",
            "name": f"Example Fund {index}",
            "isin": None,
            "schemeCode": f"F{index}",
            "portfolioPct": 0.1,
        }
        for index in range(201)
    ]

    res = client.post("/api/portfolio/health", json={"positions": positions})

    assert res.status_code == 200
    assert res.json()["coverage"]["mfTotal"] == 201


def test_health_unions_aliases_for_isinless_stock_rows(db, client, master):
    db.execute(
        "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
        ("2026-09-30", "FLEXA", None, "Housing Development Finance Corporation Bank", "equity", "Financial", None, None, 50.0),
    )
    db.commit()
    positions = [_positions()[0]] + [
        {
            "instrumentId": "stock-a",
            "kind": "stock",
            "name": name,
            "isin": None,
            "schemeCode": None,
            "portfolioPct": 5.0,
        }
        for name in ("HDFC Bank Limited", "Housing Development Finance Corporation Bank")
    ]

    body = client.post("/api/portfolio/health", json={"positions": positions}).json()

    assert len(body["stockExposures"]) == 1
    assert body["stockExposures"][0]["portfolioPct"] == pytest.approx(30.0)


def test_health_excludes_money_market_instruments(db, client, master):
    for name in ("ABC Commercial Paper", "ABC Bank Certificate of Deposit"):
        db.execute(
            "INSERT INTO holdings (as_of, scheme_code, isin, instrument_name, asset_class, sector, rating, market_cap_bucket, weight_pct) VALUES (?,?,?,?,?,?,?,?,?)",
            ("2026-09-30", "FLEXA", None, name, None, "Financial", None, None, 40.0),
        )
    db.commit()

    body = client.post("/api/portfolio/health", json={"positions": _positions()[:1]}).json()

    assert body["stockExposures"] == []
    assert body["coverage"]["mfWithFilings"] == 1


def test_health_asof_uses_holdings_date_when_mix_is_newer(db, client, master):
    _insert_holdings(db)
    db.execute(
        "INSERT INTO mixes (as_of, scheme_code, kind, label, weight_pct) VALUES (?,?,?,?,?)",
        ("2026-10-31", "FLEXA", "sector", "Financial", 80.0),
    )
    db.commit()

    body = client.post("/api/portfolio/health", json={"positions": _positions()}).json()

    assert body["asOf"] == "2026-09-30"


def test_health_category_flag_avoids_repeated_fund_word(db, client, master):
    _insert_holdings(db)

    body = client.post("/api/portfolio/health", json={"positions": _positions()}).json()

    assert "2 Flexi Cap Fund schemes hold 70.0% of the portfolio" in {
        flag["text"] for flag in body["flags"]
    }


def test_security_registry_ignores_names_that_normalize_to_no_alias():
    registry = SecurityRegistry()

    registry.add(None, "Ltd")

    assert registry.key_for(None, "Ltd") is None


def test_security_registry_repeated_add_keeps_isin_name_union():
    registry = SecurityRegistry()

    registry.add("INF000000001", "Example Company Ltd")
    registry.add("INF000000001", "Example Company Ltd")

    assert registry.key_for("INF000000001", None) == registry.key_for(None, "Example Company")
