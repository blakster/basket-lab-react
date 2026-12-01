import { get, set } from "idb-keyval";
import type { NavPoint, SchemeCode } from "../types";
import { isAscending, mergeNavSeries } from "./series";

export type NavCacheEntry = {
  points: NavPoint[];
  /** Epoch ms when the entry was written. */
  writtenAt: number;
};

function cacheKey(code: SchemeCode): string {
  return `nav:${code}`;
}

// Cache entries are written from fetch-normalized, ascending NAV series.
function minDate(points: NavPoint[]): string {
  return points[0].date;
}

function maxDate(points: NavPoint[]): string {
  return points[points.length - 1].date;
}

// Readers of a cached series take its first and last points as min and max.
function ascending(points: NavPoint[]): NavPoint[] {
  return isAscending(points) ? points : mergeNavPoints(points, []);
}

export function mergeNavPoints(a: NavPoint[], b: NavPoint[]): NavPoint[] {
  if (isAscending(a) && isAscending(b)) return mergeNavSeries(a, b);
  const byDate = new Map<string, number>();
  for (const p of a) byDate.set(p.date, p.nav);
  for (const p of b) byDate.set(p.date, p.nav);
  return [...byDate.entries()]
    .map(([date, nav]) => ({ date, nav }))
    .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
}

/** Next calendar day 21:00 Asia/Kolkata after the IST calendar day of `fromMs`. */
export function nextCalendarDay2100Ist(fromMs: number): number {
  // Asia/Kolkata has no daylight-saving transitions, so its civil date is UTC+05:30.
  const ist = new Date(fromMs + 5.5 * 3_600_000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate();
  return Date.UTC(y, m, d + 1, 15, 30);
}

/** Next 21:00 IST after the calendar day of an ISO date `YYYY-MM-DD`. */
export function next2100IstAfterDate(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return Date.UTC(y, m - 1, d + 1, 15, 30);
}

/**
 * Fresh when points cover [since, to] and the entry has not passed its TTL.
 * Prefer the plan deadline (next 21:00 IST after lastPoint.date) while it is
 * still in the future; otherwise fall back to next calendar day 21:00 IST
 * after writtenAt so historical ranges remain usable.
 */
export function isNavCacheFresh(
  points: NavPoint[],
  since: string,
  to: string,
  writtenAt: number,
  now: number = Date.now(),
): boolean {
  if (!points.length) return false;
  const min = minDate(points);
  const max = maxDate(points);
  if (min > since || max < to) return false;

  const lastPointDeadline = next2100IstAfterDate(max);
  if (now < lastPointDeadline) {
    return writtenAt <= lastPointDeadline;
  }
  return now < nextCalendarDay2100Ist(writtenAt);
}

export async function readNavCacheEntry(
  code: SchemeCode,
): Promise<NavCacheEntry | null> {
  const value = await get(cacheKey(code));
  if (value == null) return null;
  if (Array.isArray(value)) {
    return { points: ascending(value as NavPoint[]), writtenAt: 0 };
  }
  const entry = value as NavCacheEntry;
  if (!entry?.points || !Array.isArray(entry.points)) return null;
  return { ...entry, points: ascending(entry.points) };
}

export async function readNavCache(
  code: SchemeCode,
): Promise<NavPoint[] | null> {
  const entry = await readNavCacheEntry(code);
  return entry ? entry.points : null;
}

export async function writeNavCache(
  code: SchemeCode,
  points: NavPoint[],
): Promise<void> {
  const entry: NavCacheEntry = { points, writtenAt: Date.now() };
  await set(cacheKey(code), entry);
}
