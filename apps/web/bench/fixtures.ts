import type {
  BacktestResult,
  Basket,
  FundLine,
  LabSettings,
  NavPoint,
} from "../src/types";
import type {
  CommissionCheckRow,
  PortfolioSnapshot,
  PortfolioTransaction,
} from "../src/lib/api/portfolio";

export const BENCH_FAST = {
  time: 100,
  iterations: 5,
  warmupTime: 20,
  warmupIterations: 1,
} as const;

export const BENCH_HEAVY = {
  time: 50,
  iterations: 3,
  warmupTime: 10,
  warmupIterations: 1,
} as const;

export function mulberry32(seed: number): () => number {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = x;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function isoDay(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Weekday dates: mutual-fund NAVs are daily end-of-day trading prints. */
export function tradingDates(startIso: string, years: number): string[] {
  const count = Math.round(years * 252);
  const out: string[] = [];
  const d = new Date(`${startIso}T00:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(isoDay(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function calendarDates(startIso: string, years: number): string[] {
  const count = Math.round(years * 365.25);
  const out: string[] = [];
  const d = new Date(`${startIso}T00:00:00Z`);
  for (let i = 0; i < count; i++) {
    out.push(isoDay(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function navSeriesFromDates(
  seed: number,
  dates: string[],
  omitRate = 0.01,
): NavPoint[] {
  const rand = mulberry32(seed);
  let nav = 20 + (seed % 89);
  const out: NavPoint[] = [];
  for (let i = 0; i < dates.length; i++) {
    nav *= 1 + 0.00018 + (rand() - 0.5) * 0.018;
    const edge = i === 0 || i === dates.length - 1;
    if (!edge && rand() < omitRate) continue;
    out.push({ date: dates[i]!, nav: Number(nav.toFixed(4)) });
  }
  return out;
}

export function weightsFor(count: number): number[] {
  const cents = Math.floor(10000 / count);
  const weights = Array.from({ length: count }, () => cents / 100);
  let remainder = 10000 - cents * count;
  for (let i = 0; remainder > 0; i = (i + 1) % count) {
    weights[i] = Number((weights[i]! + 0.01).toFixed(2));
    remainder -= 1;
  }
  return weights;
}

export type Universe = {
  dates: string[];
  baskets: Basket[];
  navs: Record<string, NavPoint[]>;
  settings: LabSettings;
  startIso: string;
  endIso: string;
};

export function makeUniverse(input: {
  basketCount: number;
  fundsPerBasket: number;
  fundCount: number;
  years: number;
  seed?: number;
}): Universe {
  const seed = input.seed ?? 1729;
  const startIso = "2010-01-04";
  const dates = tradingDates(startIso, input.years);
  const endIso = dates.at(-1)!;
  const navs: Record<string, NavPoint[]> = {};
  for (let i = 0; i < input.fundCount; i++) {
    navs[`F${i}`] = navSeriesFromDates(seed + i * 101, dates);
  }
  const weights = weightsFor(input.fundsPerBasket);
  const baskets: Basket[] = [];
  for (let b = 0; b < input.basketCount; b++) {
    const funds: FundLine[] = [];
    for (let j = 0; j < input.fundsPerBasket; j++) {
      const code = `F${(b + j) % input.fundCount}`;
      funds.push({
        schemeCode: code,
        schemeName: `Benchmark fund ${code}`,
        isin: null,
        weight: weights[j]!,
        locked: false,
      });
    }
    baskets.push({
      id: `bench-basket-${b}`,
      name: `Benchmark basket ${b}`,
      color: "#18181b",
      active: true,
      funds,
    });
  }
  return {
    dates,
    baskets,
    navs,
    startIso,
    endIso,
    settings: {
      mode: "lumpsum",
      amount: 100000,
      period: "Custom",
      customStart: startIso,
      customEnd: endIso,
    },
  };
}

export const REALISTIC = {
  basketCount: 5,
  fundsPerBasket: 10,
  fundCount: 20,
  years: 15,
} as const;

export const STRESS = {
  basketCount: 50,
  fundsPerBasket: 10,
  fundCount: 20,
  years: 15,
} as const;

export function sipSettings(settings: LabSettings): LabSettings {
  return { ...settings, mode: "sip", amount: 10000 };
}

export function basketNavs(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
): Record<string, NavPoint[]> {
  const out: Record<string, NavPoint[]> = {};
  for (const fund of basket.funds) out[fund.schemeCode] = navs[fund.schemeCode]!;
  return out;
}

export function runBasketBatch(
  baskets: Basket[],
  navs: Record<string, NavPoint[]>,
  settings: LabSettings,
  backtest: (
    basket: Basket,
    navs: Record<string, NavPoint[]>,
    settings: LabSettings,
  ) => BacktestResult,
): BacktestResult[] {
  const out: BacktestResult[] = [];
  for (const basket of baskets) {
    out.push(backtest(basket, basketNavs(basket, navs), settings));
  }
  return out;
}

export type PortfolioFixture = {
  transactions: PortfolioTransaction[];
  snapshots: PortfolioSnapshot[];
  values: Map<string, number>;
  codeByInstrument: Map<string, string>;
  navByCode: Map<string, NavPoint[]>;
  snapshotValue: Map<string, { date: string; value: number }>;
  firstTxDateByInstrument: Map<string, string>;
  asOf: string;
};

export function makePortfolioFixture(input: {
  instrumentCount: number;
  years: number;
  seed?: number;
}): PortfolioFixture {
  const seed = input.seed ?? 941;
  const dates = tradingDates("2010-01-04", input.years);
  const asOf = dates.at(-1)!;
  const transactions: PortfolioTransaction[] = [];
  const snapshots: PortfolioSnapshot[] = [];
  const values = new Map<string, number>();
  const codeByInstrument = new Map<string, string>();
  const navByCode = new Map<string, NavPoint[]>();
  const snapshotValue = new Map<string, { date: string; value: number }>();
  const firstTxDateByInstrument = new Map<string, string>();
  const monthStep = Math.max(1, Math.floor(dates.length / (input.years * 12)));
  for (let instrument = 0; instrument < input.instrumentCount; instrument++) {
    const id = `inst-${instrument}`;
    const code = `PF${instrument}`;
    codeByInstrument.set(id, code);
    navByCode.set(code, navSeriesFromDates(seed + instrument * 37, dates, 0));
    let units = 0;
    let invested = 0;
    for (let m = 0; m < input.years * 12; m++) {
      const date = dates[(m * monthStep + instrument) % dates.length]!;
      const amount = 2500 + ((instrument * 17 + m * 13) % 900);
      const nav = 25 + instrument + m * 0.03;
      const delta = amount / nav;
      units += delta;
      invested += amount;
      transactions.push({
        id: `tx-${instrument}-${m}`,
        accountId: `cams:${instrument % 4}`,
        instrumentId: id,
        date,
        kind: m % 37 === 36 ? "sell" : "sip",
        units: m % 37 === 36 ? -delta / 10 : delta,
        amount: m % 37 === 36 ? amount / 10 : amount,
      });
      if (m % 37 === 36) units -= delta / 10;
    }
    firstTxDateByInstrument.set(id, transactions.find((t) => t.instrumentId === id)!.date);
    const value = units * (25 + instrument + input.years * 12 * 0.03);
    values.set(id, value);
    snapshots.push({
      date: asOf,
      accountId: `cams:${instrument % 4}`,
      instrumentId: id,
      units,
      value,
    });
    snapshotValue.set(id, { date: asOf, value });
    void invested;
  }
  transactions.sort((a, b) => a.date.localeCompare(b.date));
  return {
    transactions,
    snapshots,
    values,
    codeByInstrument,
    navByCode,
    snapshotValue,
    firstTxDateByInstrument,
    asOf,
  };
}

export function makeCommissionRows(count: number): CommissionCheckRow[] {
  return Array.from({ length: count }, (_, i) => ({
    instrumentId: `inst-${i}`,
    schemeCode: `R${i}`,
    schemeName: `Regular ${i}`,
    directSchemeCode: `D${i}`,
    directSchemeName: `Direct ${i}`,
    status: "ready" as const,
    regularExpenseRatio: 1.6 + (i % 7) * 0.03,
    directExpenseRatio: 0.7 + (i % 5) * 0.02,
    expenseGapPct: 0.8 + (i % 11) * 0.04,
    regularExpenseRatioAsOf: "2024-12-31",
    directExpenseRatioAsOf: "2024-12-31",
  }));
}

export function makeTigzigPayload(input: {
  schemeCount: number;
  years: number;
  seed?: number;
}): {
  schemes: Record<string, { data: { date: string; nav: string }[] }>;
} {
  const dates = tradingDates("2010-01-04", input.years);
  const rows = navSeriesFromDates(input.seed ?? 377, dates, 0).map((p) => ({
    date: p.date,
    nav: p.nav.toFixed(4),
  }));
  const schemes: Record<string, { data: { date: string; nav: string }[] }> = {};
  for (let i = 0; i < input.schemeCount; i++) schemes[`S${i}`] = { data: rows };
  return { schemes };
}

export function consume(value: unknown): void {
  if (value === null) throw new Error("unexpected null benchmark result");
}
