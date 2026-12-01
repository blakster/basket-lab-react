import type { NavPoint, TimePoint } from "../types";
import { addMonthsClamped, formatIsoDay, parseIsoDay } from "./series";

export type CashflowSpec = {
  mode: "lumpsum" | "sip";
  amount: number;
  startIso: string;
  /** Annual installment step-up as a decimal (0.1 = +10%/year). */
  stepUp?: number;
  /** Months inside this window get no installment. */
  skipStartIso?: string;
  skipEndIso?: string;
  skipEndInclusive?: boolean;
};

export type DatedReturn = { date: string; r: number };

export type RollingWindow = { min: number; median: number; max: number };

export type AlphaBeta = { alpha: number; beta: number };

function isFinitePositive(n: number): boolean {
  return Number.isFinite(n) && n > 0;
}

function parseIsoDayMs(iso: string): number {
  if (iso.length === 10 && iso[4] === "-" && iso[7] === "-") {
    const y0 = iso.charCodeAt(0) - 48;
    const y1 = iso.charCodeAt(1) - 48;
    const y2 = iso.charCodeAt(2) - 48;
    const y3 = iso.charCodeAt(3) - 48;
    const m0 = iso.charCodeAt(5) - 48;
    const m1 = iso.charCodeAt(6) - 48;
    const d0 = iso.charCodeAt(8) - 48;
    const d1 = iso.charCodeAt(9) - 48;
    if (
      y0 < 0 || y0 > 9 || y1 < 0 || y1 > 9 ||
      y2 < 0 || y2 > 9 || y3 < 0 || y3 > 9 ||
      m0 < 0 || m0 > 9 || m1 < 0 || m1 > 9 ||
      d0 < 0 || d0 > 9 || d1 < 0 || d1 > 9
    ) {
      return parseIsoDay(iso).getTime();
    }
    const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
    const monthIndex = m0 * 10 + m1 - 1;
    const day = d0 * 10 + d1;
    // new Date(year, ...) maps years 0–99 onto 1900–1999.
    const date = new Date(0);
    date.setFullYear(year, monthIndex, day);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }
  return parseIsoDay(iso).getTime();
}

/** Daily time-weighted returns. SIP cash is stripped: `(y_t - sip_t) / y_{t-1} - 1`. */
export function dailyTwrs(
  series: TimePoint[],
  cashflow?: CashflowSpec,
): DatedReturn[] {
  if (series.length < 2) return [];

  const sip = cashflow?.mode === "sip";
  const amount = cashflow?.amount ?? 0;
  const stepUp = cashflow?.stepUp ?? 0;
  const skipStart = cashflow?.skipStartIso ?? null;
  const skipEnd = cashflow?.skipEndIso ?? null;
  const sipStart = sip && cashflow ? parseIsoDay(cashflow.startIso) : null;
  let nextSipIso = sip && cashflow ? cashflow.startIso : null;
  let sipCount = 0;
  const out: DatedReturn[] = [];

  for (let i = 0; i < series.length; i++) {
    const curr = series[i]!;
    let add = 0;
    if (nextSipIso && cashflow && sipStart) {
      if (curr.x >= nextSipIso) {
        // Mirrors runBacktest: skipped months advance the schedule but add
        // nothing; step-up applies on the installment's calendar year.
        const inSkip =
          skipStart != null &&
          skipEnd != null &&
          curr.x >= skipStart &&
          (cashflow.skipEndInclusive ? curr.x <= skipEnd : curr.x < skipEnd);
        if (!inSkip) {
          add = amount * Math.pow(1 + stepUp, Math.floor(sipCount / 12));
        }
        sipCount += 1;
        nextSipIso = formatIsoDay(addMonthsClamped(sipStart, sipCount));
      }
    }
    if (i === 0) continue;
    const prev = series[i - 1]!;
    // The installment is bought at the day's NAV, so it earns no return that
    // day: strip it from the end value. Dividing the base by it instead would
    // dilute the market return by however large the contribution was.
    const end = curr.y - add;
    if (
      !Number.isFinite(prev.y) ||
      !Number.isFinite(end) ||
      prev.y === 0
    ) {
      continue;
    }
    const r = end / prev.y - 1;
    if (!Number.isFinite(r)) continue;
    out.push({ date: curr.x, r });
  }
  return out;
}

export function navToTwrs(navs: NavPoint[]): DatedReturn[] {
  return dailyTwrs(navs.map((p) => ({ x: p.date, y: p.nav, drawdown: 0 })));
}

function sampleStdev(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, v) => a + v, 0) / values.length;
  let sq = 0;
  for (const v of values) {
    const d = v - mean;
    sq += d * d;
  }
  const stdev = Math.sqrt(sq / (values.length - 1));
  if (stdev === 0 || !Number.isFinite(stdev)) return null;
  return stdev;
}

export function volatilityFromTwrs(twrs: number[]): number | null {
  const stdev = sampleStdev(twrs);
  if (stdev == null) return null;
  const vol = stdev * Math.sqrt(252) * 100;
  return Number.isFinite(vol) ? vol : null;
}

function meanExcess(values: number[], rfDaily: number): number {
  let sum = 0;
  for (const value of values) sum += value - rfDaily;
  return sum / values.length;
}

function stdevExcess(
  values: number[],
  rfDaily: number,
  mean: number,
): number | null {
  let sq = 0;
  for (const value of values) {
    const d = value - rfDaily - mean;
    sq += d * d;
  }
  const stdev = Math.sqrt(sq / (values.length - 1));
  if (stdev === 0 || !Number.isFinite(stdev)) return null;
  return stdev;
}

/** `rfAnnual` is a decimal: 0.065 = 6.5%. */
export function sharpeFromTwrs(twrs: number[], rfAnnual = 0): number | null {
  if (twrs.length < 2) return null;
  const rfDaily = rfAnnual / 252;
  const mean = meanExcess(twrs, rfDaily);
  const stdev = stdevExcess(twrs, rfDaily, mean);
  if (stdev == null) return null;
  const sharpe = (Math.sqrt(252) * mean) / stdev;
  return Number.isFinite(sharpe) ? sharpe : null;
}

/** Downside is `r < 0`, or `r < rfDaily` when rf is set. No downsides -> null. */
export function sortinoFromTwrs(twrs: number[], rfAnnual = 0): number | null {
  if (twrs.length < 2) return null;
  const rfDaily = rfAnnual / 252;
  const mean = meanExcess(twrs, rfDaily);
  let downSq = 0;
  let downs = 0;
  for (const r of twrs) {
    const d = Math.min(r - rfDaily, 0);
    if (d < 0) {
      downSq += d * d;
      downs += 1;
    }
  }
  if (downs === 0) return null;
  const downDev = Math.sqrt(downSq / twrs.length);
  if (downDev === 0 || !Number.isFinite(downDev)) return null;
  const sortino = (Math.sqrt(252) * mean) / downDev;
  return Number.isFinite(sortino) ? sortino : null;
}

export function calmar(cagrPct: number, mddPct: number): number | null {
  const absDd = Math.abs(mddPct);
  if (absDd === 0 || !Number.isFinite(absDd) || !Number.isFinite(cagrPct)) {
    return null;
  }
  const value = cagrPct / absDd;
  return Number.isFinite(value) ? value : null;
}

function median(sorted: number[]): number {
  const n = sorted.length;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function returnsAlignWithSeries(series: TimePoint[], twrs: DatedReturn[]): boolean {
  if (twrs.length !== series.length - 1) return false;
  for (let i = 0; i < twrs.length; i++) {
    if (i > 0 && twrs[i]!.date <= twrs[i - 1]!.date) return false;
    if (twrs[i]!.date !== series[i + 1]!.x) return false;
  }
  return true;
}

/** `windowDays` counts daily returns in each window, not calendar days. */
export function rollingCagr(
  series: TimePoint[],
  twrs: DatedReturn[],
  windowDays: number,
): RollingWindow | null {
  if (windowDays < 1 || series.length < windowDays + 1 || twrs.length < windowDays) {
    return null;
  }

  const aligned = returnsAlignWithSeries(series, twrs);
  const byDate = aligned ? null : new Map(twrs.map((t) => [t.date, t.r]));
  const wealthW: number[] = [1];
  const wealthMs: number[] = [parseIsoDayMs(series[0]!.x)];
  let w = 1;
  for (let i = 1; i < series.length; i++) {
    const r = aligned ? twrs[i - 1]!.r : byDate!.get(series[i]!.x);
    if (r == null || !Number.isFinite(r)) continue;
    w *= 1 + r;
    if (!Number.isFinite(w) || w <= 0) return null;
    wealthW.push(w);
    wealthMs.push(parseIsoDayMs(series[i]!.x));
  }
  if (wealthW.length < windowDays + 1) return null;

  const cagrs: number[] = [];
  for (let i = 0; i + windowDays < wealthW.length; i++) {
    const startW = wealthW[i]!;
    const endW = wealthW[i + windowDays]!;
    const years = (wealthMs[i + windowDays]! - wealthMs[i]!) / (365.25 * 86_400_000);
    if (years <= 0 || !isFinitePositive(startW)) continue;
    const cagr = (Math.pow(endW / startW, 1 / years) - 1) * 100;
    if (Number.isFinite(cagr)) cagrs.push(cagr);
  }
  if (!cagrs.length) return null;
  const sorted = [...cagrs].sort((a, b) => a - b);
  return {
    min: sorted[0]!,
    median: median(sorted),
    max: sorted[sorted.length - 1]!,
  };
}

function align(
  a: DatedReturn[],
  b: DatedReturn[],
): { xa: number[]; xb: number[] } | null {
  if (a.length === b.length) {
    const xa: number[] = [];
    const xb: number[] = [];
    let positional = true;
    for (let i = 0; i < a.length; i++) {
      if (
        a[i]!.date !== b[i]!.date ||
        (i > 0 && (a[i]!.date <= a[i - 1]!.date || b[i]!.date <= b[i - 1]!.date))
      ) {
        positional = false;
        break;
      }
      xa.push(a[i]!.r);
      xb.push(b[i]!.r);
    }
    if (positional) return xa.length >= 2 ? { xa, xb } : null;
  }
  const bMap = new Map(b.map((p) => [p.date, p.r]));
  const xa: number[] = [];
  const xb: number[] = [];
  for (const p of a) {
    const br = bMap.get(p.date);
    if (br == null) continue;
    xa.push(p.r);
    xb.push(br);
  }
  if (xa.length < 2) return null;
  return { xa, xb };
}

function pairedStats(
  xa: number[],
  xb: number[],
): { meanA: number; meanB: number; sa: number | null; sb: number | null; cov: number } {
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < xa.length; i++) {
    sumA += xa[i]!;
    sumB += xb[i]!;
  }
  const meanA = sumA / xa.length;
  const meanB = sumB / xb.length;
  let sqA = 0;
  let sqB = 0;
  let covSum = 0;
  for (let i = 0; i < xa.length; i++) {
    const da = xa[i]! - meanA;
    const db = xb[i]! - meanB;
    sqA += da * da;
    sqB += db * db;
    covSum += da * db;
  }
  const stdev = (sq: number) => {
    const value = Math.sqrt(sq / (xa.length - 1));
    return value === 0 || !Number.isFinite(value) ? null : value;
  };
  return {
    meanA,
    meanB,
    sa: stdev(sqA),
    sb: stdev(sqB),
    cov: covSum / (xa.length - 1),
  };
}

/** Jensen alpha (annualized %, rf = 0) and beta vs a benchmark TWR series. */
export function alphaBeta(
  basket: DatedReturn[],
  bench: DatedReturn[],
): AlphaBeta | null {
  const aligned = align(basket, bench);
  if (!aligned) return null;
  const { xa, xb } = aligned;
  const stats = pairedStats(xa, xb);
  if (stats.sb == null) return null;
  const varBench = stats.sb * stats.sb;
  if (varBench === 0) return null;
  const beta = stats.cov / varBench;
  const alpha = (stats.meanA - beta * stats.meanB) * 252 * 100;
  if (!Number.isFinite(alpha) || !Number.isFinite(beta)) return null;
  return { alpha, beta };
}

export function correlation(
  a: DatedReturn[],
  b: DatedReturn[],
): number | null {
  const aligned = align(a, b);
  if (!aligned) return null;
  const { xa, xb } = aligned;
  const stats = pairedStats(xa, xb);
  if (stats.sa == null || stats.sb == null) return null;
  const corr = stats.cov / (stats.sa * stats.sb);
  if (!Number.isFinite(corr)) return null;
  // Cancellation can put a mathematically exact ±1 a few ulp outside the bound.
  return Math.max(-1, Math.min(1, corr));
}
