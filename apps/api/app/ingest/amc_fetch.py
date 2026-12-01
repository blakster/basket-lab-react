from __future__ import annotations

import re
import sqlite3

_MONTHS = (
    ("january", "jan"),
    ("february", "feb"),
    ("march", "mar"),
    ("april", "apr"),
    ("may", "may"),
    ("june", "jun"),
    ("july", "jul"),
    ("august", "aug"),
    ("september", "sep"),
    ("october", "oct"),
    ("november", "nov"),
    ("december", "dec"),
)

_FILE = re.compile(r"\.(xlsx|xlsm|xls|zip)(?:$|\?)", re.I)
_SKIP = re.compile(r"fortnight|fort-night|risk.?param|factsheet|\.pdf", re.I)
_MONTHLY = re.compile(r"monthly|portfolio|scheme_portfolio|scheme-portfolio", re.I)


def missing_scheme_codes(conn: sqlite3.Connection, codes: list[str]) -> list[str]:
    wanted = [str(c).strip() for c in codes if str(c).strip()]
    if not wanted:
        return []
    placeholders = ",".join("?" * len(wanted))
    have = {
        row[0]
        for row in conn.execute(
            f"SELECT DISTINCT scheme_code FROM holdings WHERE scheme_code IN ({placeholders})",
            wanted,
        )
    }
    return [c for c in wanted if c not in have]


def pick_latest_monthly_url(urls: list[str], *, month: str | None = None) -> str | None:
    cands = [u for u in urls if _FILE.search(u) and not _SKIP.search(u)]
    if not cands:
        return None
    monthly = [u for u in cands if _MONTHLY.search(u)]
    pool = monthly or cands
    if month:
        requested = _requested_year_month(month)
        if requested:
            dated = [u for u in pool if _url_year_month(u) is not None]
            matching = [u for u in dated if _url_year_month(u) == requested]
            if dated and not matching:
                return None
            if matching:
                pool = matching
    return max(pool, key=_url_recency)


def _requested_year_month(month: str) -> tuple[int, int] | None:
    try:
        year_s, month_s = month.split("-", 1)
        year, mon = int(year_s), int(month_s)
    except (AttributeError, ValueError):
        return None
    return (year, mon) if 1 <= mon <= 12 else None


def _url_year_month(url: str) -> tuple[int, int] | None:
    year, month, _, _ = _url_recency(url)
    return (year, month) if year and month else None


def _url_recency(url: str) -> tuple[int, int, int, str]:
    text = url.lower()
    year = 0
    month = 0
    day = 0
    y = re.search(r"(20\d{2})", text)
    if y:
        year = int(y.group(1))
    for number, names in enumerate(_MONTHS, start=1):
        if any(
            re.search(rf"\b{name}\b", text) or f"-{name}" in text or f"_{name}" in text
            for name in names
        ):
            month = number
            break
    d = re.search(r"\b(\d{1,2})[-_.](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)", text)
    if d:
        day = int(d.group(1))
    ym = re.search(r"(20\d{2})[-_.](\d{1,2})", text)
    if ym and year == 0:
        year, month = int(ym.group(1)), int(ym.group(2))
    # 31-July-26
    short = re.search(r"(20)?(\d{2})(?=\.xls)", text)
    if year == 0 and short:
        year = 2000 + int(short.group(2))
    return (year, month, day, url)

