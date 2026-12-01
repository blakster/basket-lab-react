import { fetchNav } from "../api/nav";
import {
  isNavCacheFresh,
  mergeNavPoints,
  next2100IstAfterDate,
  readNavCacheEntry,
  writeNavCache,
  type NavCacheEntry,
} from "../navCache";
import {
  firstIso,
  lastIso,
  navPointAtOrBefore,
  navSeriesCoversRange,
  navSeriesOverlapsRange,
} from "../series";
import { nextBasketColor } from "../theme";
import type { Basket, NavPoint } from "../../types";

const PORTFOLIO_NAV_LOOKBACK_DAYS = 7;

export function localTodayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function shiftIsoDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() + days);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function cacheUsable(
  entry: NavCacheEntry,
  since: string,
  to: string,
  now: number = Date.now(),
): boolean {
  if (!navSeriesCoversRange(entry.points, since, to)) return false;
  const min = firstIso(entry.points);
  const max = lastIso(entry.points);
  // When the live endpoint `to` is missing from cache, only reuse yesterday's
  // quote before the next 21:00 IST publication cutoff; never let a historical
  // write-time TTL certify a missing live NAV after publication time.
  if (max < to && now >= next2100IstAfterDate(max)) {
    return false;
  }
  return isNavCacheFresh(
    entry.points,
    since < min ? min : since,
    to > max ? max : to,
    entry.writtenAt,
    now,
  );
}

/**
 * Load portfolio NAV history using the shared IndexedDB cache with a 7-day
 * lookback so weekend, holiday, or pre-21:00 IST transactions still price.
 */
export async function loadCachedPortfolioNav(
  codes: string[],
  since: string,
  to: string,
  sinceByCode?: Record<string, string>,
): Promise<Record<string, NavPoint[]>> {
  const unique = [...new Set(codes.filter(Boolean))];
  if (!unique.length) return {};

  const navs: Record<string, NavPoint[]> = {};
  const toFetch: string[] = [];
  const entries = new Map<string, NavCacheEntry | null>();

  await Promise.all(
    unique.map(async (code) => {
      const codeSince = sinceByCode?.[code] ?? since;
      try {
        const entry = await readNavCacheEntry(code);
        entries.set(code, entry);
        if (entry && cacheUsable(entry, codeSince, to)) {
          navs[code] = entry.points;
          return;
        }
      } catch {
        entries.set(code, null);
      }
      toFetch.push(code);
    }),
  );

  if (toFetch.length) {
    const earliestSince = toFetch.reduce((min, code) => {
      const codeSince = sinceByCode?.[code] ?? since;
      return codeSince < min ? codeSince : min;
    }, since);
    const fetchSince = shiftIsoDays(earliestSince, -PORTFOLIO_NAV_LOOKBACK_DAYS);
    let fetched: Record<string, NavPoint[]> = {};
    try {
      fetched = await fetchNav(toFetch, fetchSince, to);
    } catch {
      fetched = {};
    }
    await Promise.all(
      toFetch.map(async (code) => {
        const points = fetched[code] ?? [];
        const prev = entries.get(code);
        const codeSince = sinceByCode?.[code] ?? since;
        if (points.length) {
          const merged = mergeNavPoints(prev?.points ?? [], points);
          try {
            await writeNavCache(code, merged);
          } catch {
            // Ignore IndexedDB quota/private-mode errors.
          }
          navs[code] = merged;
        } else if (prev && navSeriesOverlapsRange(prev.points, codeSince, to)) {
          navs[code] = prev.points;
        } else {
          navs[code] = [];
        }
      }),
    );
  }

  return navs;
}

/**
 * Look up a single fund's NAV on or shortly before `isoDate` for manual entry
 * autofill. Returns an exact cached date match immediately (or a prior quote
 * only if no newer NAV publication is due yet). Otherwise fetches the 7-day
 * lookback window without writing disjoint slices into the shared cache,
 * falling back to the cached prior quote only if the provider returns nothing.
 */
export async function lookupNavOnOrBefore(
  code: string,
  isoDate: string,
  now: number = Date.now(),
): Promise<NavPoint | null> {
  if (!code || !isoDate) return null;
  const lookbackStart = shiftIsoDays(isoDate, -PORTFOLIO_NAV_LOOKBACK_DAYS);
  let cachedHit: NavPoint | null = null;
  try {
    const cached = await readNavCacheEntry(code);
    const hit = navPointOnOrBefore(cached?.points, isoDate);
    if (hit && hit.date >= lookbackStart) {
      if (hit.date === isoDate) return hit;
      if (now < next2100IstAfterDate(hit.date)) return hit;
      cachedHit = hit;
    }
  } catch {
    // Fall through to network fetch.
  }
  try {
    const fetched = await fetchNav([code], lookbackStart, isoDate);
    const hit = navPointOnOrBefore(fetched[code], isoDate);
    if (
      hit &&
      hit.date >= lookbackStart &&
      (!cachedHit || hit.date >= cachedHit.date)
    ) {
      return hit;
    }
  } catch {
    // Fall back to cached quote if network fails.
  }
  return cachedHit;
}

export function navPointOnOrBefore(
  points: NavPoint[] | undefined,
  isoDate: string,
): NavPoint | null {
  return points?.length ? navPointAtOrBefore(points, isoDate) : null;
}

export const PORTFOLIO_BASKET_ID = "portfolio-mirror";

export function buildPortfolioBasket(
  holdings: Array<{
    schemeCode: string;
    schemeName: string;
    isin: string | null;
    value: number;
  }>,
  existingBaskets: Basket[],
): Basket | null {
  const byCode = new Map<
    string,
    { schemeCode: string; schemeName: string; isin: string | null; value: number }
  >();
  for (const h of holdings) {
    if (!h.schemeCode || !(h.value > 0)) continue;
    const prev = byCode.get(h.schemeCode);
    if (prev) prev.value += h.value;
    else byCode.set(h.schemeCode, { ...h });
  }
  const items = [...byCode.values()].sort((a, b) => b.value - a.value);
  const total = items.reduce((sum, item) => sum + item.value, 0);
  if (!items.length || !(total > 0)) return null;

  const exactWeights = items.map((item) => (item.value / total) * 10000);
  const rawWeights = exactWeights.map((weight) => Math.floor(weight));
  let remainder = 10000 - rawWeights.reduce((sum, w) => sum + w, 0);
  const remainderOrder = exactWeights
    .map((weight, index) => ({ index, fraction: weight - Math.floor(weight) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of remainderOrder) {
    if (remainder <= 0) break;
    rawWeights[index] += 1;
    remainder -= 1;
  }

  const existing = existingBaskets.find((b) => b.id === PORTFOLIO_BASKET_ID);
  return {
    id: PORTFOLIO_BASKET_ID,
    name: existing?.name ?? "My Portfolio",
    color: existing?.color ?? nextBasketColor(existingBaskets),
    active: true,
    funds: items.flatMap((item, idx) =>
      rawWeights[idx]! > 0
        ? [
            {
              schemeCode: item.schemeCode,
              schemeName: item.schemeName,
              isin: item.isin,
              weight: rawWeights[idx]! / 100,
              locked: false,
            },
          ]
        : [],
    ),
  };
}
