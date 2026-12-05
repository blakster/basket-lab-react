import type {
  BacktestResult,
  Basket,
  LabSettings,
  NavPoint,
  RebalanceFreq,
  TimePoint,
} from "../../types";
import { calculateXirr } from "./xirr";
import {
  addMonthsClamped,
  alignNavsInRange,
  firstIso,
  formatIsoDay,
  navPointAtOrBefore,
  parseIsoDay,
  type NavFrame,
} from "../series";

export function cagr(initial: number, final: number, years: number): number {
  if (initial <= 0 || years <= 0) return 0;
  return (Math.pow(final / initial, 1 / years) - 1) * 100;
}

/** NAV series are sorted ascending by ISO date (normalized at fetch time). */
function weightedFunds(basket: Basket): Basket["funds"] {
  return basket.funds.filter((fund) => fund.weight > 0);
}

const emptyStats = { initial: 0, final: 0, abs: 0, cagr: 0, mdd: 0 };

function noNav(basketId: string): BacktestResult {
  return {
    basketId,
    series: [],
    stats: { ...emptyStats },
    error: "no-nav",
  };
}

function planWithRebalance(
  mode: "lumpsum" | "sip",
  rebalance?: RebalanceFreq,
): CashflowPlan {
  const rebal = rebalance && rebalance !== "none" ? rebalance : undefined;
  if (mode === "lumpsum") {
    return rebal ? { kind: "lumpsum", rebalance: rebal } : { kind: "lumpsum" };
  }
  return rebal ? { kind: "sip", stepUp: 0, rebalance: rebal } : { kind: "sip", stepUp: 0 };
}

export function backtestBasket(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
  settings: LabSettings,
): BacktestResult {
  return backtestPlan(
    basket,
    navs,
    settings,
    planWithRebalance(settings.mode, settings.rebalance),
  );
}

export function backtestBasketInFrame(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
  frame: NavFrame,
  settings: LabSettings,
): BacktestResult {
  return backtestPlanInFrame(
    basket,
    navs,
    frame,
    settings,
    planWithRebalance(settings.mode, settings.rebalance),
  );
}

export type CashflowPlan =
  | { kind: "lumpsum"; rebalance?: RebalanceFreq }
  | {
      kind: "sip";
      stepUp: number;
      skipStartIso?: string;
      skipEndIso?: string;
      /** Skip SIPs on `skipEndIso` too (window was clipped to the run's end). */
      skipEndInclusive?: boolean;
      rebalance?: RebalanceFreq;
    };

export type SkipWindow = {
  skipStartIso: string;
  skipEndIso: string;
  skipEndInclusive: boolean;
};

/**
 * Year `year` of a SIP that starts on `startIso`. The next anniversary is
 * exclusive; when that falls after `endIso` the window is clipped to the
 * (inclusive) last day of the run so no SIP lands inside the skip year.
 */
export function skipYearWindow(
  startIso: string,
  endIso: string,
  year = 2,
): SkipWindow | null {
  const start = parseIsoDay(startIso);
  const end = parseIsoDay(endIso);
  const skipStart = new Date(start);
  skipStart.setFullYear(skipStart.getFullYear() + year - 1);
  const skipEnd = new Date(skipStart);
  skipEnd.setFullYear(skipEnd.getFullYear() + 1);
  if (skipStart >= end) return null;
  if (skipEnd <= end) {
    return {
      skipStartIso: formatIsoDay(skipStart),
      skipEndIso: formatIsoDay(skipEnd),
      skipEndInclusive: false,
    };
  }
  return {
    skipStartIso: formatIsoDay(skipStart),
    skipEndIso: endIso,
    skipEndInclusive: true,
  };
}

type ResolvedWindow = {
  startIso: string;
  requestedStartIso: string;
  endIso: string;
  startDate: Date;
};

function resolveBacktestWindow(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
  settings: LabSettings,
): ResolvedWindow | null {
  const requestedStartIso = settings.customStart!;
  const endIso = settings.customEnd!;
  let startIso = requestedStartIso;
  for (const f of basket.funds) {
    if (f.weight <= 0) continue;
    const series = navs[f.schemeCode];
    if (!series?.length) return null;
    const first = firstIso(series);
    if (first > startIso) startIso = first;
  }
  if (startIso > endIso) return null;
  return {
    startIso,
    requestedStartIso,
    endIso,
    startDate: parseIsoDay(startIso),
  };
}

export function backtestPlan(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
  settings: LabSettings,
  plan: CashflowPlan,
): BacktestResult {
  const window = resolveBacktestWindow(basket, navs, settings);
  if (!window) return noNav(basket.id);
  const frame = alignNavsInRange(
    basket.funds,
    navs,
    window.startIso,
    window.endIso,
  );
  return runBacktestInFrame(basket, navs, frame, settings, window, plan, true);
}

export function backtestPlanInFrame(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
  frame: NavFrame,
  settings: LabSettings,
  plan: CashflowPlan,
): BacktestResult {
  const window = resolveBacktestWindow(basket, navs, settings);
  if (!window) return noNav(basket.id);
  return runBacktestInFrame(basket, navs, frame, settings, window, plan);
}

function sipInstallment(amount: number, sipIndex: number, stepUp: number): number {
  if (!(stepUp > 0)) return amount;
  const years = Math.floor(sipIndex / 12);
  return amount * Math.pow(1 + stepUp, years);
}

function exactFrameDateIndices(frame: NavFrame, startIso: string): number[] | null {
  if (!frame.timeline.length) return null;
  const indices: number[] = [];
  for (let t = 0; t < frame.timeline.length; t++) {
    if (frame.timeline[t] !== startIso) indices.push(t);
  }
  return indices;
}

function frameDateIndices(
  frame: NavFrame,
  funds: Basket["funds"],
  startIso: string,
): number[] | null {
  let lo = 0;
  let hi = frame.timeline.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (frame.timeline[mid]! < startIso) lo = mid + 1;
    else hi = mid;
  }
  const indices: number[] = [];
  let hasExact = false;
  let fundMask = 0;
  let useMask = frame.presenceMask != null;
  if (useMask) {
    for (const fund of funds) {
      const codePos = frame.codeIndex[fund.schemeCode];
      if (codePos == null) {
        useMask = false;
        break;
      }
      fundMask |= 1 << codePos;
    }
  }
  for (let t = lo; t < frame.timeline.length; t++) {
    let included = false;
    if (useMask) {
      included = (frame.presenceMask![t]! & fundMask) !== 0;
    } else {
      for (const fund of funds) {
        if (frame.present[fund.schemeCode]?.[t] === 1) {
          included = true;
          break;
        }
      }
    }
    if (!included) continue;
    hasExact = true;
    if (frame.timeline[t] !== startIso) indices.push(t);
  }
  return hasExact ? indices : null;
}

function rowValue(rows: number[][], units: number[], index: number): number {
  let value = 0;
  for (let i = 0; i < rows.length; i++) {
    value += units[i]! * rows[i]![index]!;
  }
  return value;
}

function startValue(prices: number[], units: number[]): number {
  let value = 0;
  for (let i = 0; i < prices.length; i++) value += units[i]! * prices[i]!;
  return value;
}

function pushValuedPoint(
  series: TimePoint[],
  iso: string,
  value: number,
  state: { peak: number; mdd: number },
): void {
  if (!Number.isFinite(value)) return;
  if (value > state.peak) state.peak = value;
  const dd = state.peak > 0 ? ((value - state.peak) / state.peak) * 100 : 0;
  if (dd < state.mdd) state.mdd = dd;
  series.push({ x: iso, y: value, drawdown: dd });
}

const DRIFT_BAND = 0.05;

function rebalanceIntervalMonths(rebalance?: RebalanceFreq): number {
  switch (rebalance) {
    case "annual":
      return 12;
    case "semi-annual":
      return 6;
    case "quarterly":
      return 3;
    default:
      return 0;
  }
}

function targetSharesOf(funds: Basket["funds"]): number[] {
  const totalWeight = funds.reduce((sum, f) => sum + f.weight, 0);
  if (!(totalWeight > 0)) return funds.map(() => 0);
  return funds.map((f) => f.weight / totalWeight);
}

type RebalanceState = {
  freq: RebalanceFreq;
  intervalMonths: number;
  startDate: Date;
  rebalStep: number;
  nextRebalIso: string | null;
  shares: number[];
};

function createRebalanceState(
  funds: Basket["funds"],
  startDate: Date,
  rebalance?: RebalanceFreq,
): RebalanceState | null {
  if (!rebalance || rebalance === "none" || funds.length <= 1) return null;
  const intervalMonths = rebalanceIntervalMonths(rebalance);
  return {
    freq: rebalance,
    intervalMonths,
    startDate,
    rebalStep: 1,
    nextRebalIso:
      intervalMonths > 0
        ? formatIsoDay(addMonthsClamped(startDate, intervalMonths))
        : null,
    shares: targetSharesOf(funds),
  };
}

function maybeRebalanceAt(
  state: RebalanceState | null,
  iso: string,
  index: number,
  rows: number[][],
  units: number[],
): void {
  if (!state || index < 0) return;
  let totalValue = 0;
  for (let i = 0; i < rows.length; i++) {
    const px = rows[i]![index]!;
    if (!(px > 0) || !Number.isFinite(px)) return;
    totalValue += units[i]! * px;
  }
  if (!(totalValue > 0) || !Number.isFinite(totalValue)) return;

  let shouldRebalance = false;
  if (state.intervalMonths > 0 && state.nextRebalIso != null) {
    if (iso >= state.nextRebalIso) {
      shouldRebalance = true;
      while (state.nextRebalIso <= iso) {
        state.rebalStep += 1;
        state.nextRebalIso = formatIsoDay(
          addMonthsClamped(state.startDate, state.rebalStep * state.intervalMonths),
        );
      }
    }
  } else if (state.freq === "drift-5") {
    for (let i = 0; i < rows.length; i++) {
      const actualShare = (units[i]! * rows[i]![index]!) / totalValue;
      if (Math.abs(actualShare - state.shares[i]!) >= DRIFT_BAND - 1e-12) {
        shouldRebalance = true;
        break;
      }
    }
  }

  if (!shouldRebalance) return;
  for (let i = 0; i < rows.length; i++) {
    units[i] = (totalValue * state.shares[i]!) / rows[i]![index]!;
  }
}

function runLumpsum(
  basket: Basket,
  funds: Basket["funds"],
  settings: LabSettings,
  window: ResolvedWindow,
  frame: NavFrame,
  rows: number[][],
  startPrices: number[],
  dateIndices: number[],
  rebalance?: RebalanceFreq,
): BacktestResult {
  const units: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    units.push((settings.amount * funds[i]!.weight) / 100 / startPrices[i]!);
  }
  const rebal =
    rebalance && rebalance !== "none" ? rebalance : undefined;
  const rebalState = createRebalanceState(funds, window.startDate, rebal);
  const series: TimePoint[] = [];
  const state = { peak: 0, mdd: 0 };
  pushValuedPoint(series, window.startIso, startValue(startPrices, units), state);
  for (const index of dateIndices) {
    const iso = frame.timeline[index]!;
    pushValuedPoint(series, iso, rowValue(rows, units, index), state);
    maybeRebalanceAt(rebalState, iso, index, rows, units);
  }
  if (series.length === 0) return noNav(basket.id);
  const final = series.at(-1)?.y ?? 0;
  const lastDate = parseIsoDay(series.at(-1)!.x);
  // Day-count / 365 using the last priced NAV date (matches SIP's final date).
  const years = (lastDate.getTime() - window.startDate.getTime()) / (365 * 86400000);
  return {
    basketId: basket.id,
    series,
    cashflow: {
      mode: "lumpsum",
      amount: settings.amount,
      startIso: window.startIso,
      requestedStartIso: window.requestedStartIso,
      ...(rebal ? { rebalance: rebal } : {}),
    },
    stats: {
      initial: settings.amount,
      final,
      abs: ((final - settings.amount) / settings.amount) * 100,
      cagr: cagr(settings.amount, final, years),
      mdd: state.mdd,
    },
  };
}

function buySipAt(
  funds: Basket["funds"],
  rows: number[][],
  startPrices: number[],
  units: number[],
  index: number,
  installment: number,
): boolean {
  const adds: number[] = [];
  for (let i = 0; i < funds.length; i++) {
    const px = index < 0 ? startPrices[i]! : rows[i]![index]!;
    if (!(px > 0)) return false;
    adds.push((installment * funds[i]!.weight) / 100 / px);
  }
  for (let i = 0; i < adds.length; i++) units[i] += adds[i]!;
  return true;
}

function runSip(
  basket: Basket,
  funds: Basket["funds"],
  settings: LabSettings,
  window: ResolvedWindow,
  frame: NavFrame,
  rows: number[][],
  startPrices: number[],
  dateIndices: number[],
  plan: Extract<CashflowPlan, { kind: "sip" }>,
): BacktestResult {
  const units = funds.map(() => 0);
  const series: TimePoint[] = [];
  const state = { peak: 0, mdd: 0 };
  const cashflows: { date: Date; amount: number }[] = [];
  const steps = [-1, ...dateIndices];
  let totalInvested = 0;
  let nextSipIso = formatIsoDay(window.startDate);
  let sipCount = 0;

  const rebal =
    plan.rebalance && plan.rebalance !== "none" ? plan.rebalance : undefined;
  const rebalState = createRebalanceState(funds, window.startDate, rebal);

  for (const index of steps) {
    const iso = index < 0 ? window.startIso : frame.timeline[index]!;
    if (iso >= nextSipIso) {
      const inSkip =
        plan.skipStartIso != null &&
        plan.skipEndIso != null &&
        iso >= plan.skipStartIso &&
        (plan.skipEndInclusive ? iso <= plan.skipEndIso : iso < plan.skipEndIso);
      if (!inSkip) {
        const installment = sipInstallment(settings.amount, sipCount, plan.stepUp);
        if (!buySipAt(funds, rows, startPrices, units, index, installment)) {
          return noNav(basket.id);
        }
        cashflows.push({ date: parseIsoDay(iso), amount: -installment });
        totalInvested += installment;
      }
      sipCount += 1;
      nextSipIso = formatIsoDay(addMonthsClamped(window.startDate, sipCount));
    }
    const value = index < 0 ? startValue(startPrices, units) : rowValue(rows, units, index);
    if (totalInvested > 0) {
      pushValuedPoint(series, iso, value, state);
      maybeRebalanceAt(rebalState, iso, index, rows, units);
    }
  }
  if (series.length === 0) return noNav(basket.id);
  const final = series.at(-1)?.y ?? 0;
  cashflows.push({ date: parseIsoDay(series.at(-1)!.x), amount: final });
  return {
    basketId: basket.id,
    series,
    cashflow: {
      mode: "sip",
      amount: settings.amount,
      startIso: window.startIso,
      requestedStartIso: window.requestedStartIso,
      stepUp: plan.stepUp,
      skipStartIso: plan.skipStartIso,
      skipEndIso: plan.skipEndIso,
      skipEndInclusive: plan.skipEndInclusive,
      ...(rebal ? { rebalance: rebal } : {}),
    },
    stats: {
      initial: totalInvested,
      final,
      abs: totalInvested > 0 ? ((final - totalInvested) / totalInvested) * 100 : 0,
      cagr: calculateXirr(cashflows),
      mdd: state.mdd,
    },
  };
}

function runBacktestInFrame(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
  frame: NavFrame,
  settings: LabSettings,
  window: ResolvedWindow,
  plan: CashflowPlan,
  exactFrame = false,
): BacktestResult {
  const funds = weightedFunds(basket);
  const rows: number[][] = [];
  const startPrices: number[] = [];
  for (const fund of funds) {
    const row = frame.prices[fund.schemeCode];
    const px = navPointAtOrBefore(navs[fund.schemeCode] ?? [], window.startIso)?.nav ?? null;
    if (!row || px == null || px === 0) return noNav(basket.id);
    rows.push(row);
    startPrices.push(px);
  }
  const dateIndices = exactFrame
    ? exactFrameDateIndices(frame, window.startIso)
    : frameDateIndices(frame, funds, window.startIso);
  if (!dateIndices) return noNav(basket.id);
  if (plan.kind === "lumpsum") {
    return runLumpsum(
      basket,
      funds,
      settings,
      window,
      frame,
      rows,
      startPrices,
      dateIndices,
      plan.rebalance,
    );
  }
  return runSip(
    basket,
    funds,
    settings,
    window,
    frame,
    rows,
    startPrices,
    dateIndices,
    plan,
  );
}
