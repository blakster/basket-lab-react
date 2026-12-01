from __future__ import annotations

import json
import os
import uuid
from dataclasses import asdict
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

import app.ingest.ensure as ensure_module
import app.ingest.upload as upload_module
import app.main as main_module
import app.portfolio as portfolio_module
import app.portfolio_commission as commission_module
from app.ingest.cas import map_demat_statement, map_statement
from app.ingest.excel import extract_sheet_metrics
from app.ingest.foliyo import rpc_result
from app.ingest.parse import parse_holdings_csv
from app.ingest.run import rows_from_path
from app.ingest.scheme_master import SchemeMaster, join_scheme_codes
from app.main import app
from app.portfolio_commission import ExpenseRatio

GOLDEN_DIR = Path(__file__).parent / "golden"
FIXED_NOW = datetime(2026, 7, 31, 12, 0, tzinfo=timezone.utc)


class FixedDatetime(datetime):
    @classmethod
    def now(cls, tz=None):
        if tz is None:
            return FIXED_NOW.replace(tzinfo=None)
        return FIXED_NOW.astimezone(tz)


class FixedDate(date):
    @classmethod
    def today(cls):
        return cls(2026, 7, 31)


def canonical(value):
    if isinstance(value, dict):
        return {str(key): canonical(value[key]) for key in sorted(value)}
    if isinstance(value, (list, tuple)):
        return [canonical(item) for item in value]
    return value


def assert_golden(name: str, value) -> None:
    path = GOLDEN_DIR / name
    rendered = json.dumps(canonical(value), indent=2, sort_keys=True) + "\n"
    if os.environ.get("UPDATE_GOLDEN") == "1":
        path.write_text(rendered, encoding="utf-8")
    assert rendered == path.read_text(encoding="utf-8")


@pytest.fixture
def golden_portfolio(db):
    db.execute(
        "INSERT INTO accounts (id, provider, label) VALUES ('zerodha:gold', 'zerodha', 'Golden account')"
    )
    db.executemany(
        "INSERT INTO instruments (id, kind, name, isin, symbol) VALUES (?, ?, ?, ?, ?)",
        [
            ("amfi:122639", "mf", "Alpha Equity Fund Regular Growth", "INF000000101", None),
            ("isin:INE002A01018", "stock", "Reliance Industries", "INE002A01018", "RELIANCE"),
        ],
    )
    db.executemany(
        """
        INSERT INTO transactions (id, account_id, instrument_id, date, kind, units, amount, import_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            ("tx-gold-1", "zerodha:gold", "amfi:122639", "2026-01-10", "buy", 10.0, 1000.0, "golden"),
            ("tx-gold-2", "zerodha:gold", "isin:INE002A01018", "2026-01-11", "buy", 2.0, 5000.0, "golden"),
        ],
    )
    db.execute(
        "INSERT INTO snapshots (date, account_id, instrument_id, units, value) VALUES ('2026-07-31', 'zerodha:gold', 'amfi:122639', 10, 1200)"
    )
    db.commit()
    master = SchemeMaster.from_rows([
        {
            "scheme_code": "122639", "scheme_name": "Alpha Equity Fund Regular Growth",
            "isin": "INF000000101", "amc": "Alpha Mutual Fund", "scheme_plan": "regular",
            "scheme_option": "growth", "category": "Equity", "category_sub": "Large Cap",
        },
        {
            "scheme_code": "222639", "scheme_name": "Alpha Equity Fund Direct Growth",
            "isin": "INF000000102", "amc": "Alpha Mutual Fund", "scheme_plan": "direct",
            "scheme_option": "growth", "category": "Equity", "category_sub": "Large Cap",
        },
        {
            "scheme_code": "140084", "scheme_name": "Beta Equity Fund Direct Growth",
            "isin": "INF000000103", "amc": "Beta Mutual Fund", "scheme_plan": "direct",
            "scheme_option": "growth", "category": "Equity", "category_sub": "Large Cap",
        },
    ])
    return master


def freeze_time(monkeypatch) -> None:
    monkeypatch.setattr(main_module, "datetime", FixedDatetime)
    monkeypatch.setattr(ensure_module, "datetime", FixedDatetime)
    monkeypatch.setattr(upload_module, "datetime", FixedDatetime)


def expense_fetch(code: str) -> ExpenseRatio:
    value = 1.2 if code == "122639" else 0.5
    return ExpenseRatio(value, "2026-07-15")


def test_endpoint_goldens(client, db, golden_portfolio, monkeypatch):
    freeze_time(monkeypatch)
    monkeypatch.setattr(app.state, "scheme_master", golden_portfolio, raising=False)
    monkeypatch.setattr(commission_module, "fetch_expense_ratio", expense_fetch)
    monkeypatch.setattr(commission_module, "date", FixedDate)
    monkeypatch.setattr(ensure_module, "fetch_fund_details", lambda _code: ensure_payload())
    fixed_uuid = uuid.UUID("12345678-1234-5678-1234-567812345678")
    monkeypatch.setattr(portfolio_module.uuid, "uuid4", lambda: fixed_uuid)
    monkeypatch.setattr(
        "app.ingest.cas.casparser.read_cas_pdf",
        lambda *_args, **_kwargs: json.loads((Path(__file__).parent / "fixtures" / "cas.json").read_text()),
    )

    responses = {}
    responses["health"] = client.get("/api/health").json()
    responses["portfolio"] = client.get("/api/portfolio").json()
    responses["insights"] = client.post("/api/insights", json=insights_body()).json()
    responses["portfolio_health"] = client.post("/api/portfolio/health", json=health_body()).json()
    responses["commission_check"] = client.post(
        "/api/portfolio/commission-check", json={"instrumentIds": ["amfi:122639"]}
    ).json()
    responses["ingest"] = client.post("/api/ingest", json={"source": "fixture", "month": "2026-07"}).json()
    responses["ingest_ensure"] = client.post("/api/ingest/ensure", json={"schemeCodes": ["999998"]}).json()
    responses["ingest_upload"] = client.post(
        "/api/ingest/upload",
        files={"file": ("upload.csv", upload_csv(), "text/csv")},
        data={"schemeCode": "999999", "month": "2026-07"},
    ).json()
    responses["cas_import"] = client.post(
        "/api/portfolio/import/cas",
        files={"file": ("cas.pdf", b"golden cas pdf", "application/pdf")},
        data={"password": "secret"},
    ).json()
    responses["manual_transaction_create"] = client.post(
        "/api/portfolio/transactions",
        json={"instrumentId": "amfi:122639", "date": "2026-07-01", "kind": "buy", "units": 3, "amount": 300},
    ).json()
    tx_id = responses["manual_transaction_create"]["id"]
    responses["manual_transaction_delete"] = client.delete(f"/api/portfolio/transactions/{tx_id}").json()
    assert_golden("endpoints.json", responses)


def insights_body() -> dict:
    return {
        "baskets": [
            {"id": "left", "funds": [
                {"schemeCode": "122639", "weight": 60},
                {"schemeCode": "140084", "weight": 40},
            ]},
            {"id": "right", "funds": [
                {"schemeCode": "122639", "weight": 50},
                {"schemeCode": "140084", "weight": 50},
            ]},
        ]
    }


def health_body() -> dict:
    return {
        "positions": [
            {
                "instrumentId": "amfi:122639", "kind": "mf",
                "name": "Alpha Equity Fund Regular Growth", "isin": "INF000000101",
                "schemeCode": "122639", "portfolioPct": 40,
            },
            {
                "instrumentId": "isin:INE002A01018", "kind": "stock",
                "name": "Reliance Industries", "isin": "INE002A01018",
                "portfolioPct": 10,
            },
        ]
    }


def ensure_payload() -> dict:
    return {
        "overview": {"fund_house": "Alpha Mutual Fund", "expense_ratio_pct": 1.2},
        "portfolio_stats": {"as_of": "2026-07-31", "pe": 20.5},
        "holdings": {
            "as_of": "2026-07-31",
            "items": [{"name": "HDFC Bank", "weight_pct": 8.0, "sector": "Financial"}],
        },
        "asset_allocation": {"as_of": "2026-07-31", "by_asset": [{"name": "Equity", "weight_pct": 96.0}]},
        "sector_allocation": {"as_of": "2026-07-31", "items": [{"name": "Financial", "weight_pct": 30.0}]},
    }


def upload_csv() -> bytes:
    return (
        "as_of,scheme_code,isin,instrument_name,asset_class,sector,rating,market_cap_bucket,weight_pct\n"
        "2026-07-31,999999,INE040A01034,HDFC Bank,equity,Financial,,large,9.5\n"
        "2026-07-31,999999,INE002A01018,Reliance Industries,equity,Energy,,large,8.0\n"
    ).encode()


def test_cas_parser_golden():
    statement = json.loads((Path(__file__).parent / "fixtures" / "cas.json").read_text())
    assert_golden("cas_map_statement.json", map_statement(statement))


def test_csv_excel_and_join_parser_goldens(tmp_path):
    csv_text = (
        "as_of,scheme_code,isin,instrument_name,asset_class,sector,rating,market_cap_bucket,weight_pct,pe,expense\n"
        "2026-07-31,122639,INE002A01018,Reliance Industries,equity,Energy,,large,8.5,28.4,0.8\n"
        "2026-07-31,122639,,TREPS,cash,,,unclassified,4.0,,\n"
    )
    assert_golden("parse_holdings_csv.json", parse_holdings_csv(csv_text))

    workbook = tmp_path / "small.xlsx"
    write_small_workbook(workbook)
    assert_golden("rows_from_excel.json", rows_from_path(workbook))

    from openpyxl import load_workbook
    wb = load_workbook(workbook, data_only=True, read_only=True)
    try:
        metrics = extract_sheet_metrics(wb[wb.sheetnames[0]])
    finally:
        wb.close()
    assert_golden("excel_metrics.json", metrics)

    master = SchemeMaster.from_rows([
        {"scheme_code": "122639", "scheme_name": "Alpha Equity Fund Direct Growth", "isin": "INF000000101"}
    ])
    joined = join_scheme_codes(rows_from_path(workbook), master, month="2026-07")
    assert_golden("join_scheme_codes.json", joined)
    assert_golden("scheme_master_rows.json", [asdict(row) for row in master._rows])


def write_small_workbook(path: Path) -> None:
    from openpyxl import Workbook

    wb = Workbook(write_only=True)
    ws = wb.create_sheet("Alpha Equity Fund")
    ws.append(["Portfolio as on Jul 31, 2026"])
    ws.append(["Total Net Assets", 200000])
    ws.append(["Portfolio turnover", 0.26])
    ws.append(["Name", "ISIN", "Industry", "% to NAV"])
    ws.append(["Reliance Industries", "INE002A01018", "Energy", 8.5])
    ws.append(["HDFC Bank", "INE040A01034", "Financial", 7.25])
    wb.save(path)


def test_demat_and_foliyo_parser_goldens():
    demat = {
        "file_type": "CDSL",
        "statement_period": {"from": "01-Jul-2026", "to": "31-Jul-2026"},
        "accounts": [{
            "name": "Golden Demat", "dp_id": "12000000", "client_id": "12345678",
            "equities": [{
                "name": "Reliance Industries#Equity", "isin": "INE002A01018",
                "num_shares": "2", "value": "5000", "symbol": "RELIANCE",
            }],
            "mutual_funds": [], "bonds": [],
        }],
    }
    assert_golden("map_demat_statement.json", map_demat_statement(demat))

    body = json.dumps({
        "jsonrpc": "2.0", "id": 1,
        "result": {"structuredContent": {"id": "mf:golden", "overview": {"expense_ratio_pct": 0.8}}},
    })
    assert_golden("foliyo_rpc_result.json", rpc_result(body))
