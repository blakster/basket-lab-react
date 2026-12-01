import { bench, describe } from "vitest";
import { backtestBasket } from "../src/lib/backtest/performance";
import { navDatesInRange } from "../src/lib/series";
import {
  BENCH_FAST,
  BENCH_HEAVY,
  REALISTIC,
  STRESS,
  basketNavs,
  consume,
  makeUniverse,
  runBasketBatch,
  sipSettings,
} from "./fixtures";

const realistic = makeUniverse(REALISTIC);
const stress = makeUniverse(STRESS);
const realisticSip = sipSettings(realistic.settings);
const stressSip = sipSettings(stress.settings);

function navsForFirstRealisticBasket() {
  return basketNavs(realistic.baskets[0]!, realistic.navs);
}

describe("backtest calendar", () => {
  bench(
    "navDatesInRange realistic: 1 basket x 10 funds x 15y",
    () => {
      consume(
        navDatesInRange(
          realistic.baskets[0]!.funds,
          realistic.navs,
          realistic.startIso,
          realistic.endIso,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "navDatesInRange stress batch: 10x realistic calls",
    () => {
      for (const basket of stress.baskets.slice(0, 10)) {
        consume(
          navDatesInRange(basket.funds, stress.navs, stress.startIso, stress.endIso),
        );
      }
    },
    BENCH_FAST,
  );
});

describe("backtest baskets", () => {
  bench(
    "lumpsum realistic: 5 baskets x 10 funds x 15y",
    () => {
      consume(
        runBasketBatch(
          realistic.baskets,
          realistic.navs,
          realistic.settings,
          backtestBasket,
        ),
      );
    },
    BENCH_HEAVY,
  );

  bench(
    "SIP realistic: 5 baskets x 10 funds x 15y",
    () => {
      consume(
        runBasketBatch(
          realistic.baskets,
          realistic.navs,
          realisticSip,
          backtestBasket,
        ),
      );
    },
    BENCH_HEAVY,
  );

  bench(
    "lumpsum stress: 50 baskets x 10 funds x 15y (10x)",
    () => {
      consume(
        runBasketBatch(stress.baskets, stress.navs, stress.settings, backtestBasket),
      );
    },
    BENCH_HEAVY,
  );

  bench(
    "SIP stress: 50 baskets x 10 funds x 15y (10x)",
    () => {
      consume(
        runBasketBatch(stress.baskets, stress.navs, stressSip, backtestBasket),
      );
    },
    BENCH_HEAVY,
  );

  bench(
    "single lumpsum basket: 10 funds x 15y",
    () => {
      consume(
        backtestBasket(
          realistic.baskets[0]!,
          navsForFirstRealisticBasket(),
          realistic.settings,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "single SIP basket: 10 funds x 15y",
    () => {
      consume(
        backtestBasket(
          realistic.baskets[0]!,
          navsForFirstRealisticBasket(),
          realisticSip,
        ),
      );
    },
    BENCH_FAST,
  );
});
