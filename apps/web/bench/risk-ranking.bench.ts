import { bench, describe } from "vitest";
import { backtestBasket } from "../src/lib/backtest/performance";
import {
  alphaBeta,
  correlation,
  dailyTwrs,
  rollingCagr,
  sharpeFromTwrs,
  sortinoFromTwrs,
  volatilityFromTwrs,
} from "../src/lib/risk";
import { yearlyRanking } from "../src/lib/ranking";
import type { BacktestResult } from "../src/types";
import {
  BENCH_FAST,
  BENCH_HEAVY,
  REALISTIC,
  basketNavs,
  consume,
  makeUniverse,
  sipSettings,
} from "./fixtures";

const universe = makeUniverse(REALISTIC);
const sip = sipSettings(universe.settings);
const realisticResults = universe.baskets.map((basket) =>
  backtestBasket(basket, basketNavs(basket, universe.navs), sip),
);
const stressResults: BacktestResult[] = Array.from({ length: 50 }, (_, i) => {
  const source = realisticResults[i % realisticResults.length]!;
  return { ...source, basketId: `stress-${i}` };
});
const realisticTwrs = realisticResults.map((result) =>
  dailyTwrs(result.series, result.cashflow),
);
const stressTwrs = stressResults.map((result) =>
  dailyTwrs(result.series, result.cashflow),
);
const realisticReturns = realisticTwrs.map((rows) => rows.map((row) => row.r));
const stressReturns = stressTwrs.map((rows) => rows.map((row) => row.r));

function riskStatsBatch(twrs: number[][]): void {
  for (const returns of twrs) {
    consume(volatilityFromTwrs(returns));
    consume(sharpeFromTwrs(returns, 0.065));
    consume(sortinoFromTwrs(returns, 0.065));
  }
}

describe("risk metrics", () => {
  bench(
    "dailyTwrs realistic: 5 SIP results x 15y",
    () => {
      for (const result of realisticResults) {
        consume(dailyTwrs(result.series, result.cashflow));
      }
    },
    BENCH_FAST,
  );

  bench(
    "dailyTwrs stress: 50 SIP results x 15y (10x)",
    () => {
      for (const result of stressResults) {
        consume(dailyTwrs(result.series, result.cashflow));
      }
    },
    BENCH_HEAVY,
  );

  bench(
    "volatility/sharpe/sortino realistic: 5 x 15y",
    () => {
      riskStatsBatch(realisticReturns);
    },
    BENCH_FAST,
  );

  bench(
    "volatility/sharpe/sortino stress: 50 x 15y (10x)",
    () => {
      riskStatsBatch(stressReturns);
    },
    BENCH_HEAVY,
  );

  bench(
    "rollingCagr realistic: 5 x 15y, 252-day windows",
    () => {
      for (let i = 0; i < realisticResults.length; i++) {
        consume(rollingCagr(realisticResults[i]!.series, realisticTwrs[i]!, 252));
      }
    },
    BENCH_FAST,
  );

  bench(
    "rollingCagr stress: 50 x 15y, 252-day windows (10x)",
    () => {
      for (let i = 0; i < stressResults.length; i++) {
        consume(rollingCagr(stressResults[i]!.series, stressTwrs[i]!, 252));
      }
    },
    BENCH_HEAVY,
  );

  bench(
    "alphaBeta/correlation realistic: 5 pairs x 15y",
    () => {
      for (let i = 1; i < realisticTwrs.length; i++) {
        consume(alphaBeta(realisticTwrs[0]!, realisticTwrs[i]!));
        consume(correlation(realisticTwrs[0]!, realisticTwrs[i]!));
      }
    },
    BENCH_FAST,
  );

  bench(
    "alphaBeta/correlation stress: 50 pairs x 15y (10x)",
    () => {
      for (let i = 1; i < stressTwrs.length; i++) {
        consume(alphaBeta(stressTwrs[0]!, stressTwrs[i]!));
        consume(correlation(stressTwrs[0]!, stressTwrs[i]!));
      }
    },
    BENCH_HEAVY,
  );
});

describe("calendar-year ranking", () => {
  bench(
    "yearlyRanking realistic: 5 SIP baskets x 15y",
    () => {
      consume(yearlyRanking(realisticResults));
    },
    BENCH_FAST,
  );

  bench(
    "yearlyRanking stress: 50 SIP baskets x 15y (10x)",
    () => {
      consume(yearlyRanking(stressResults));
    },
    BENCH_HEAVY,
  );
});
