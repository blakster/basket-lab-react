import type { BacktestResult, Basket, NavPoint } from "../types";

// NAV arrays entering lib are fetch-normalized ascending, so endpoints are min/max.
export function firstIso(points: NavPoint[]): string {
  return points[0].date;
}

// NAV arrays are never mutated after they are built, so the answer is kept per array.
const ascendingByArray = new WeakMap<NavPoint[], boolean>();

export function isAscending(points: NavPoint[]): boolean {
  const known = ascendingByArray.get(points);
  if (known !== undefined) return known;
  let ascending = true;
  for (let i = 1; i < points.length && ascending; i++) {
    ascending = points[i - 1]!.date < points[i]!.date;
  }
  ascendingByArray.set(points, ascending);
  return ascending;
}

function unionDatesUnordered(
  funds: { schemeCode: string; weight: number }[],
  navs: Record<string, NavPoint[]>,
  startIso: string,
  endIso: string,
): string[] {
  const days = new Set<string>();
  for (const fund of funds) {
    if (fund.weight <= 0) continue;
    for (const point of navs[fund.schemeCode] ?? []) {
      if (point.date >= startIso && point.date <= endIso) days.add(point.date);
    }
  }
  return [...days].sort();
}

/** Sorted in-range dates from every weighted fund. Not the first Object.values entry. */
export function navDatesInRange(
  funds: { schemeCode: string; weight: number }[],
  navs: Record<string, NavPoint[]>,
  startIso: string,
  endIso: string,
): string[] {
  const seriesList: NavPoint[][] = [];
  const positions: number[] = [];
  for (const fund of funds) {
    if (fund.weight <= 0) continue;
    const series = navs[fund.schemeCode] ?? [];
    if (!isAscending(series)) return unionDatesUnordered(funds, navs, startIso, endIso);
    let lo = 0;
    let hi = series.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (series[mid]!.date < startIso) lo = mid + 1;
      else hi = mid;
    }
    if (lo < series.length && series[lo]!.date <= endIso) {
      seriesList.push(series);
      positions.push(lo);
    }
  }

  const out: string[] = [];
  for (;;) {
    let min = "";
    for (let i = 0; i < seriesList.length; i++) {
      const series = seriesList[i]!;
      const index = positions[i]!;
      if (index >= series.length) continue;
      const date = series[index]!.date;
      if (date <= endIso && (!min || date < min)) min = date;
    }
    if (!min) return out;
    out.push(min);
    for (let i = 0; i < seriesList.length; i++) {
      const series = seriesList[i]!;
      while (series[positions[i]!]?.date === min) positions[i] = positions[i]! + 1;
    }
  }
}

export function lastIso(points: NavPoint[]): string {
  return points[points.length - 1].date;
}

function coversEndWithSlack(points: NavPoint[], to: string): boolean {
  const last = lastIso(points);
  if (last >= to) return true;
  const gap =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${last}T00:00:00Z`)) /
    86_400_000;
  return gap <= 4;
}

export function navSeriesCoversRange(
  points: NavPoint[],
  since: string,
  to: string,
): boolean {
  return Boolean(points.length) && firstIso(points) <= since && coversEndWithSlack(points, to);
}

/** Stale-cache reuse: series overlaps the window and reaches `to` (with slack). */
export function navSeriesOverlapsRange(
  points: NavPoint[],
  since: string,
  to: string,
): boolean {
  if (!points.length) return false;
  if (firstIso(points) > to) return false;
  if (lastIso(points) < since) return false;
  return coversEndWithSlack(points, to);
}

export type NavFrame = {
  timeline: string[];
  prices: Record<string, number[]>;
  present: Record<string, Uint8Array>;
  codeIndex: Record<string, number>;
  presenceMask: number[] | null;
};

/** Forward-filled prices on the union calendar; `present` marks exact prints. */
export function alignNavsInRange(
  funds: { schemeCode: string; weight: number }[],
  navs: Record<string, NavPoint[]>,
  startIso: string,
  endIso: string,
): NavFrame {
  const timeline = navDatesInRange(funds, navs, startIso, endIso);
  const codes: string[] = [];
  for (const fund of funds) {
    if (fund.weight <= 0 || codes.includes(fund.schemeCode)) continue;
    codes.push(fund.schemeCode);
  }
  const prices: Record<string, number[]> = {};
  const present: Record<string, Uint8Array> = {};
  const codeIndex: Record<string, number> = {};
  const presenceMask = codes.length <= 32 ? new Array<number>(timeline.length).fill(0) : null;
  for (let codePos = 0; codePos < codes.length; codePos++) {
    const code = codes[codePos]!;
    codeIndex[code] = codePos;
    const points = navs[code] ?? [];
    const alignedPrices = new Array<number>(timeline.length);
    const exact = new Uint8Array(timeline.length);
    let index = -1;
    for (let t = 0; t < timeline.length; t++) {
      const iso = timeline[t]!;
      while (
        index + 1 < points.length &&
        points[index + 1]!.date <= iso
      ) {
        index += 1;
      }
      alignedPrices[t] = index >= 0 ? points[index]!.nav : NaN;
      if (index >= 0 && points[index]!.date === iso) {
        exact[t] = 1;
        if (presenceMask) presenceMask[t] |= 1 << codePos;
      }
    }
    prices[code] = alignedPrices;
    present[code] = exact;
  }
  return { timeline, prices, present, codeIndex, presenceMask };
}

function lastDuplicateIndex(points: NavPoint[], index: number, date: string): number {
  while (index + 1 < points.length && points[index + 1]!.date === date) {
    index += 1;
  }
  return index;
}

// Inputs are ascending; equal dates keep the last print, with `incoming` winning.
export function mergeNavSeries(existing: NavPoint[], incoming: NavPoint[]): NavPoint[] {
  const out: NavPoint[] = [];
  let i = 0;
  let j = 0;
  while (i < existing.length || j < incoming.length) {
    if (i >= existing.length) {
      j = lastDuplicateIndex(incoming, j, incoming[j]!.date);
      out.push(incoming[j]!);
      j += 1;
      continue;
    }
    if (j >= incoming.length) {
      i = lastDuplicateIndex(existing, i, existing[i]!.date);
      out.push(existing[i]!);
      i += 1;
      continue;
    }
    const existingDate = existing[i]!.date;
    const incomingDate = incoming[j]!.date;
    if (existingDate < incomingDate) {
      i = lastDuplicateIndex(existing, i, existingDate);
      out.push(existing[i]!);
      i += 1;
    } else if (incomingDate < existingDate) {
      j = lastDuplicateIndex(incoming, j, incomingDate);
      out.push(incoming[j]!);
      j += 1;
    } else {
      i = lastDuplicateIndex(existing, i, existingDate);
      j = lastDuplicateIndex(incoming, j, incomingDate);
      out.push(incoming[j]!);
      i += 1;
      j += 1;
    }
  }
  return out;
}

export function seriesKey(id: string): string {
  let encoded = "";
  for (let index = 0; index < id.length; index++) {
    const char = id[index]!;
    const code = id.charCodeAt(index);
    const alphaNumeric =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122);
    encoded += alphaNumeric ? char : `_${code.toString(16).padStart(4, "0")}`;
  }
  return `b_${encoded}`;
}

/** Sorted union of series dates across results; no-nav results add none. */
export function unionDates(results: BacktestResult[]): string[] {
  const dates = new Set<string>();
  for (const r of results) {
    if (r.error === "no-nav") continue;
    for (const p of r.series) dates.add(p.x);
  }
  return [...dates].sort();
}

/** Add `months` to `base` without overflowing month-end dates (Jan 31 + 1m -> Feb 28/29). */
export function addMonthsClamped(base: Date, months: number): Date {
  const totalMonths = base.getFullYear() * 12 + base.getMonth() + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  return new Date(targetYear, targetMonth, Math.min(base.getDate(), maxDay));
}

/** Per-basket map: only that basket's codes, empty series omitted. */
export function navsForBasket(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
): Record<string, NavPoint[]> {
  const subset: Record<string, NavPoint[]> = {};
  for (const f of basket.funds) {
    if (f.weight <= 0) continue;
    const series = navs[f.schemeCode];
    if (series?.length) subset[f.schemeCode] = series;
  }
  return subset;
}

export function parseIsoDay(iso: string): Date {
  return new Date(`${iso}T00:00:00`);
}

export function formatIsoDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function navPointAtOrBefore(points: NavPoint[], iso: string): NavPoint | null {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.date <= iso) lo = mid + 1;
    else hi = mid;
  }
  return lo ? points[lo - 1]! : null;
}
