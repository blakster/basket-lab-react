"""Portfolio health checks across mutual funds and direct stocks."""

from __future__ import annotations

import math
import re
import sqlite3
from collections import defaultdict
from dataclasses import dataclass, replace
from itertools import combinations
from typing import Any

from app.ingest.scheme_master import SchemeMaster

OVERLAP_FLAG_PCT = 30.0
STOCK_FLAG_PCT = 15.0
SECTOR_FLAG_PCT = 30.0


@dataclass(frozen=True)
class HealthPosition:
    instrument_id: str
    kind: str
    name: str
    isin: str | None
    scheme_code: str | None
    portfolio_pct: float
    name_aliases: tuple[str, ...] = ()


class SecurityRegistry:
    """Union the ISIN and display-name aliases for one security."""

    def __init__(self) -> None:
        self._parent: dict[str, str] = {}

    def add(self, isin: str | None, name: str | None) -> None:
        keys = self._alias_keys(isin, name)
        if not keys:
            return
        for key in keys:
            self._parent.setdefault(key, key)
        first = keys[0]
        for key in keys[1:]:
            self._union(first, key)

    def add_all(self, isin: str | None, names: list[str] | tuple[str, ...]) -> None:
        keys: list[str] = []
        for name in names:
            keys.extend(self._alias_keys(isin, name))
        keys = list(dict.fromkeys(keys))
        if not keys:
            return
        for key in keys:
            self._parent.setdefault(key, key)
        for key in keys[1:]:
            self._union(keys[0], key)

    def key_for(self, isin: str | None, name: str | None) -> str | None:
        keys = self._alias_keys(isin, name)
        if not keys:
            return None
        if len(keys) > 1:
            self.add(isin, name)
        return self._find(keys[0])

    @staticmethod
    def _alias_keys(isin: str | None, name: str | None) -> list[str]:
        keys: list[str] = []
        if isin:
            keys.append(f"i:{isin.strip().upper()}")
        name_key = security_name_key(name)
        if name_key:
            keys.append(f"n:{name_key}")
        return keys

    def _find(self, key: str) -> str:
        self._parent.setdefault(key, key)
        root = key
        while self._parent[root] != root:
            root = self._parent[root]
        while self._parent[key] != key:
            parent = self._parent[key]
            self._parent[key] = root
            key = parent
        return root

    def _union(self, left: str, right: str) -> None:
        a = self._find(left)
        b = self._find(right)
        if a == b:
            return
        self._parent[b] = a


def security_name_key(name: str | None) -> str:
    text = re.sub(r"[^a-z0-9]+", " ", (name or "").casefold()).strip()
    tokens = text.split()
    trailing = {
        "limited",
        "ltd",
        "equity",
        "share",
        "shares",
        "stock",
        "stocks",
        "company",
        "co",
        "corporation",
        "corp",
        "inc",
        "incorporated",
    }
    while tokens and tokens[-1] in trailing:
        tokens.pop()
    return " ".join(tokens)


def portfolio_health(
    conn: sqlite3.Connection,
    body: object,
    master: SchemeMaster | None,
) -> dict[str, Any]:
    positions = _merge_positions(_parse_positions(body))
    registry = _security_registry(positions)
    names: dict[str, str] = {}
    sectors: dict[str, str] = {}
    funds = _fund_positions(conn, positions, registry, names, sectors)
    for position in positions:
        key = registry.key_for(position.isin, position.name)
        if key is not None:
            names.setdefault(key, position.name)
    overlaps = _fund_overlaps(funds)
    stock_exposures = _stock_exposures(positions, funds, registry, names, sectors)
    sector_exposures = _sector_exposures(positions, funds, registry, sectors)
    duplicate_categories = _duplicate_categories(positions, master)
    flags = _flags(overlaps, stock_exposures, sector_exposures, duplicate_categories)

    direct_stocks = [p for p in positions if p.kind == "stock" and p.portfolio_pct > 0]
    direct_with_sector = sum(
        1
        for position in direct_stocks
        if sectors.get(registry.key_for(position.isin, position.name))
    )
    filing_as_of = max((str(fund["asOf"]) for fund in funds), default=None)
    return {
        "asOf": filing_as_of,
        "coverage": {
            "mfTotal": sum(1 for p in positions if p.kind == "mf" and p.portfolio_pct > 0),
            "mfWithFilings": len(funds),
            "directStockTotal": len(direct_stocks),
            "directStockWithSector": direct_with_sector,
        },
        "thresholds": {
            "overlap": OVERLAP_FLAG_PCT,
            "stock": STOCK_FLAG_PCT,
            "sector": SECTOR_FLAG_PCT,
        },
        "flags": flags,
        "overlaps": overlaps,
        "stockExposures": stock_exposures,
        "sectorExposures": sector_exposures,
        "duplicateCategories": duplicate_categories,
    }


def _parse_positions(body: object) -> list[HealthPosition]:
    if not isinstance(body, dict) or not isinstance(body.get("positions"), list):
        raise ValueError("positions required")
    out: list[HealthPosition] = []
    for raw in body["positions"]:
        if not isinstance(raw, dict):
            raise ValueError("positions must be objects")
        instrument_id = str(raw.get("instrumentId") or "").strip()
        kind = str(raw.get("kind") or "").strip()
        name = str(raw.get("name") or "").strip()
        pct_raw = raw.get("portfolioPct")
        if not instrument_id or not kind or not name:
            raise ValueError("instrumentId, kind and name are required")
        if isinstance(pct_raw, bool):
            raise ValueError("portfolioPct must be a number")
        try:
            pct = float(pct_raw)
        except (TypeError, ValueError):
            raise ValueError("portfolioPct must be a number") from None
        if not math.isfinite(pct) or pct < 0 or pct > 100:
            raise ValueError("portfolioPct must be between 0 and 100")
        isin = str(raw.get("isin") or "").strip().upper() or None
        scheme = str(raw.get("schemeCode") or "").strip() or None
        out.append(
            HealthPosition(
                instrument_id=instrument_id,
                kind=kind,
                name=name,
                isin=isin,
                scheme_code=scheme,
                portfolio_pct=pct,
                name_aliases=(name,),
            )
        )
    return out


def _merge_positions(positions: list[HealthPosition]) -> list[HealthPosition]:
    first: dict[str, HealthPosition] = {}
    totals: dict[str, float] = defaultdict(float)
    aliases: dict[str, list[str]] = defaultdict(list)
    for position in positions:
        if position.kind == "mf" and position.scheme_code:
            key = f"mf:{position.scheme_code}"
        elif position.kind == "stock" and position.isin:
            key = f"stock:{position.isin}"
        else:
            key = f"{position.kind}:{position.instrument_id}"
        first.setdefault(key, position)
        totals[key] += position.portfolio_pct
        aliases[key].extend(position.name_aliases or (position.name,))
    return [
        replace(
            first[key],
            portfolio_pct=totals[key],
            name_aliases=tuple(dict.fromkeys(aliases[key])),
        )
        for key in first
    ]


def _security_registry(positions: list[HealthPosition]) -> SecurityRegistry:
    registry = SecurityRegistry()
    for position in positions:
        registry.add_all(position.isin, position.name_aliases or (position.name,))
    return registry


def _is_equity_holding(row: sqlite3.Row) -> bool:
    asset = (row["asset_class"] or "").strip().lower()
    if asset:
        return asset == "equity"
    name = (row["instrument_name"] or "").casefold()
    tokens = set(re.findall(r"[a-z0-9]+", name))
    word_markers = {"bond", "bonds", "debenture", "debentures", "gilt", "gilts", "gsec", "treps"}
    phrase_markers = (
        "government security",
        "government bond",
        "treasury bill",
        "t-bill",
        "g-sec",
        "reverse repo",
        "commercial paper",
        "certificate of deposit",
    )
    return not (tokens & word_markers or any(marker in name for marker in phrase_markers))


def _sector_totals(conn: sqlite3.Connection, scheme_code: str) -> tuple[str | None, dict[str, float]]:
    as_of_row = conn.execute(
        "SELECT MAX(as_of) AS as_of FROM mixes WHERE scheme_code = ? AND kind = 'sector'",
        (scheme_code,),
    ).fetchone()
    as_of = as_of_row["as_of"] if as_of_row is not None else None
    if not as_of:
        return None, {}
    rows = conn.execute(
        "SELECT label, weight_pct FROM mixes WHERE scheme_code = ? AND kind = 'sector' AND as_of = ?",
        (scheme_code, as_of),
    ).fetchall()
    totals: dict[str, float] = defaultdict(float)
    labels: dict[str, str] = {}
    for row in rows:
        label = (row["label"] or "").strip()
        if not label:
            continue
        key = label.casefold()
        labels.setdefault(key, label)
        totals[key] += float(row["weight_pct"])
    return as_of, {labels[key]: weight for key, weight in totals.items()}


def _fund_positions(
    conn: sqlite3.Connection,
    positions: list[HealthPosition],
    registry: SecurityRegistry,
    security_names: dict[str, str],
    security_sectors: dict[str, str],
) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    for position in positions:
        if position.kind != "mf" or position.portfolio_pct <= 0 or not position.scheme_code:
            continue
        as_of_row = conn.execute(
            "SELECT MAX(as_of) AS as_of FROM holdings WHERE scheme_code = ?",
            (position.scheme_code,),
        ).fetchone()
        holdings_as_of = as_of_row["as_of"] if as_of_row is not None else None
        mix_as_of, sector_totals = _sector_totals(conn, position.scheme_code)
        if not holdings_as_of and not mix_as_of:
            continue
        rows = []
        if holdings_as_of:
            rows = conn.execute(
                """
                SELECT isin, instrument_name, asset_class, sector, weight_pct
                FROM holdings
                WHERE scheme_code = ? AND as_of = ?
                """,
                (position.scheme_code, holdings_as_of),
            ).fetchall()
        use_sector_totals = bool(
            mix_as_of and (not holdings_as_of or mix_as_of >= holdings_as_of),
        )
        candidates.append(
            {
                "position": position,
                "rows": rows,
                "asOf": holdings_as_of or mix_as_of,
                "sectorTotals": sector_totals if use_sector_totals else {},
            }
        )

    # Aliases can be completed by a later filing, so union every row before
    # bucketing weights. Otherwise one security can survive under two keys.
    for candidate in candidates:
        for row in candidate["rows"]:
            if _is_equity_holding(row):
                registry.add(row["isin"], row["instrument_name"])

    funds: list[dict[str, Any]] = []
    for candidate in candidates:
        weights: dict[str, float] = defaultdict(float)
        names: dict[str, str] = {}
        row_sectors: dict[str, str] = {}
        for row in candidate["rows"]:
            if not _is_equity_holding(row):
                continue
            key = registry.key_for(row["isin"], row["instrument_name"])
            if key is None:
                continue
            weight = float(row["weight_pct"])
            weights[key] += weight
            names.setdefault(key, row["instrument_name"])
            security_names.setdefault(key, row["instrument_name"])
            sector = (row["sector"] or "").strip()
            if sector:
                row_sectors.setdefault(key, sector)
                security_sectors.setdefault(key, sector)
        funds.append(
            {
                "position": candidate["position"],
                "weights": dict(weights),
                "names": names,
                "sectors": row_sectors,
                "sectorTotals": candidate["sectorTotals"],
                "asOf": candidate["asOf"],
            }
        )
    return funds


def _fund_overlaps(funds: list[dict[str, Any]]) -> list[dict[str, Any]]:
    overlaps: list[dict[str, Any]] = []
    for left, right in combinations(funds, 2):
        shared = set(left["weights"]) & set(right["weights"])
        items: list[dict[str, Any]] = []
        pct = 0.0
        for key in shared:
            weight_a = left["weights"][key]
            weight_b = right["weights"][key]
            min_weight = min(weight_a, weight_b)
            if min_weight <= 0:
                continue
            pct += min_weight
            items.append(
                {
                    "name": left["names"].get(key) or right["names"].get(key) or key,
                    "weightA": _pct(weight_a),
                    "weightB": _pct(weight_b),
                    "minWeight": _pct(min_weight),
                }
            )
        if pct <= 0:
            continue
        items.sort(key=lambda item: (-item["minWeight"], item["name"]))
        pos_a: HealthPosition = left["position"]
        pos_b: HealthPosition = right["position"]
        overlaps.append(
            {
                "fundAId": pos_a.instrument_id,
                "fundAName": pos_a.name,
                "fundBId": pos_b.instrument_id,
                "fundBName": pos_b.name,
                "portfolioPct": _pct(pos_a.portfolio_pct + pos_b.portfolio_pct),
                "pct": _pct(pct),
                "holdings": items[:5],
            }
        )
    overlaps.sort(key=lambda row: (-row["pct"], row["fundAName"], row["fundBName"]))
    return overlaps


def _stock_exposures(
    positions: list[HealthPosition],
    funds: list[dict[str, Any]],
    registry: SecurityRegistry,
    names: dict[str, str],
    sectors: dict[str, str],
) -> list[dict[str, Any]]:
    acc: dict[str, dict[str, float]] = defaultdict(lambda: {"direct": 0.0, "fund": 0.0})
    for position in positions:
        if position.kind != "stock" or position.portfolio_pct <= 0:
            continue
        key = registry.key_for(position.isin, position.name)
        if key is not None:
            acc[key]["direct"] += position.portfolio_pct
    for fund in funds:
        position: HealthPosition = fund["position"]
        for key, weight in fund["weights"].items():
            acc[key]["fund"] += position.portfolio_pct * weight / 100.0

    rows: list[dict[str, Any]] = []
    for key, amounts in acc.items():
        total = amounts["direct"] + amounts["fund"]
        if total <= 0:
            continue
        rows.append(
            {
                "key": key,
                "name": names.get(key) or key,
                "portfolioPct": _pct(total),
                "directPct": _pct(amounts["direct"]),
                "fundPct": _pct(amounts["fund"]),
                "sector": sectors.get(key),
            }
        )
    rows.sort(key=lambda row: (-row["portfolioPct"], row["name"]))
    return rows


def _sector_exposures(
    positions: list[HealthPosition],
    funds: list[dict[str, Any]],
    registry: SecurityRegistry,
    sectors: dict[str, str],
) -> list[dict[str, Any]]:
    acc: dict[str, dict[str, float]] = defaultdict(lambda: {"direct": 0.0, "fund": 0.0})
    labels: dict[str, str] = {}

    for position in positions:
        if position.kind != "stock" or position.portfolio_pct <= 0:
            continue
        key = registry.key_for(position.isin, position.name)
        sector = sectors.get(key)
        if not sector:
            continue
        label_key = sector.casefold()
        labels.setdefault(label_key, sector)
        acc[label_key]["direct"] += position.portfolio_pct

    for fund in funds:
        position: HealthPosition = fund["position"]
        if fund["sectorTotals"]:
            weighted_sectors = fund["sectorTotals"].items()
        else:
            weighted_sectors = (
                (sectors[key], weight)
                for key, weight in fund["weights"].items()
                if key in sectors
            )
        for sector, weight in weighted_sectors:
            label_key = sector.casefold()
            labels.setdefault(label_key, sector)
            acc[label_key]["fund"] += position.portfolio_pct * weight / 100.0

    rows = [
        {
            "label": labels[key],
            "portfolioPct": _pct(amounts["direct"] + amounts["fund"]),
            "directPct": _pct(amounts["direct"]),
            "fundPct": _pct(amounts["fund"]),
        }
        for key, amounts in acc.items()
        if amounts["direct"] + amounts["fund"] > 0
    ]
    rows.sort(key=lambda row: (-row["portfolioPct"], row["label"]))
    return rows


def _duplicate_categories(
    positions: list[HealthPosition],
    master: SchemeMaster | None,
) -> list[dict[str, Any]]:
    if master is None:
        return []
    groups: dict[str, dict[str, Any]] = {}
    for position in positions:
        if position.kind != "mf" or position.portfolio_pct <= 0 or not position.scheme_code:
            continue
        row = master.by_code(position.scheme_code)
        if row is None:
            continue
        category = _category_label(row.category_sub, row.category)
        if not category:
            continue
        key = category.casefold()
        group = groups.setdefault(key, {"category": category, "funds": [], "portfolioPct": 0.0})
        group["funds"].append(
            {
                "instrumentId": position.instrument_id,
                "name": position.name,
                "portfolioPct": _pct(position.portfolio_pct),
            }
        )
        group["portfolioPct"] += position.portfolio_pct

    rows = []
    for group in groups.values():
        if len(group["funds"]) < 2:
            continue
        group["funds"].sort(key=lambda fund: (-fund["portfolioPct"], fund["name"]))
        rows.append(
            {
                "category": group["category"],
                "portfolioPct": _pct(group["portfolioPct"]),
                "funds": group["funds"],
            }
        )
    rows.sort(key=lambda row: (-row["portfolioPct"], row["category"]))
    return rows


def _category_label(category_sub: str, category: str) -> str:
    if category_sub.strip():
        return " ".join(category_sub.split())
    text = " ".join((category or "").split())
    if " - " in text:
        return text.rsplit(" - ", 1)[1]
    return text


def _flags(
    overlaps: list[dict[str, Any]],
    stocks: list[dict[str, Any]],
    sectors: list[dict[str, Any]],
    categories: list[dict[str, Any]],
) -> list[dict[str, str]]:
    flags: list[dict[str, str]] = []
    for row in overlaps:
        if row["pct"] >= OVERLAP_FLAG_PCT:
            flags.append(
                {
                    "kind": "overlap",
                    "text": (
                        f"{row['pct']:.1f}% overlap between {row['fundAName']} "
                        f"and {row['fundBName']}"
                    ),
                }
            )
    for row in stocks:
        if row["portfolioPct"] >= STOCK_FLAG_PCT:
            flags.append(
                {
                    "kind": "stock",
                    "text": f"{row['name']} is {row['portfolioPct']:.1f}% of the portfolio",
                }
            )
    for row in sectors:
        if row["portfolioPct"] >= SECTOR_FLAG_PCT:
            flags.append(
                {
                    "kind": "sector",
                    "text": f"{row['label']} is {row['portfolioPct']:.1f}% of the portfolio",
                }
            )
    for row in categories:
        noun = "schemes" if row["category"].casefold().endswith("fund") else "funds"
        flags.append(
            {
                "kind": "category",
                "text": (
                    f"{len(row['funds'])} {row['category']} {noun} hold "
                    f"{row['portfolioPct']:.1f}% of the portfolio"
                ),
            }
        )
    return flags


def _pct(value: float) -> float:
    return round(value, 4)
