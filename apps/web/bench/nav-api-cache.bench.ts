import { bench, describe } from "vitest";
import { fetchNavWithStatus } from "../src/lib/api/nav";
import {
  isNavCacheFresh,
  next2100IstAfterDate,
  nextCalendarDay2100Ist,
} from "../src/lib/navCache";
import {
  BENCH_FAST,
  BENCH_HEAVY,
  consume,
  makeTigzigPayload,
  navSeriesFromDates,
  tradingDates,
} from "./fixtures";

function jsonFetch(body: unknown): typeof fetch {
  return (async () => ({
    ok: true,
    json: async () => body,
  })) as unknown as typeof fetch;
}

describe("NAV payload parsing", () => {
  const realisticPayload = makeTigzigPayload({ schemeCount: 20, years: 15 });
  const stressPayload = makeTigzigPayload({ schemeCount: 200, years: 15 });
  const realisticCodes = Object.keys(realisticPayload.schemes);
  const stressCodes = Object.keys(stressPayload.schemes);
  const realisticFetch = jsonFetch(realisticPayload);
  const stressFetch = jsonFetch(stressPayload);

  bench(
    "fetchNavWithStatus TigZig realistic: 20 schemes x 15y",
    async () => {
      consume(
        await fetchNavWithStatus(
          realisticCodes,
          "2010-01-04",
          "2024-12-31",
          realisticFetch,
        ),
      );
    },
    BENCH_FAST,
  );

  bench(
    "fetchNavWithStatus TigZig stress: 200 schemes x 15y (10x rows)",
    async () => {
      consume(
        await fetchNavWithStatus(
          stressCodes,
          "2010-01-04",
          "2024-12-31",
          stressFetch,
        ),
      );
    },
    BENCH_HEAVY,
  );
});

describe("NAV cache freshness", () => {
  const realisticDates = tradingDates("2010-01-04", 15);
  const stressDates = tradingDates("2010-01-04", 150);
  const realisticPoints = navSeriesFromDates(51, realisticDates, 0);
  const stressPoints = navSeriesFromDates(52, stressDates, 0);
  const since = realisticDates[0]!;
  const to = realisticDates.at(-1)!;
  const stressSince = stressDates[0]!;
  const stressTo = stressDates.at(-1)!;
  const now = Date.now();

  bench(
    "isNavCacheFresh realistic batch: 1000 x 15y series",
    () => {
      for (let i = 0; i < 1000; i++) {
        consume(isNavCacheFresh(realisticPoints, since, to, now, now));
      }
    },
    BENCH_FAST,
  );

  bench(
    "isNavCacheFresh stress batch: 1000 x 150y series (10x points)",
    () => {
      for (let i = 0; i < 1000; i++) {
        consume(isNavCacheFresh(stressPoints, stressSince, stressTo, now, now));
      }
    },
    BENCH_FAST,
  );

  bench(
    "cache deadline helpers batch: 1000 next-day calculations",
    () => {
      for (let i = 0; i < 1000; i++) {
        consume(next2100IstAfterDate(realisticDates[i % realisticDates.length]!));
        consume(nextCalendarDay2100Ist(now + i));
      }
    },
    BENCH_FAST,
  );
});
