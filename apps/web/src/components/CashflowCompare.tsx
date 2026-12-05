import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useMemo, useState } from "react";
import {
  METRICS,
  metricClass,
  metricLabel,
  metricText,
  type MetricId,
} from "../lib/backtest/metrics";
import {
  backtestPlan,
  skipYearWindow,
  type CashflowPlan,
} from "../lib/backtest/performance";
import { formatInr, formatInrGroup } from "../lib/format";
import { BasketSwitch, basketSwitchTabId } from "./BasketSwitch";
import { formatPctValue as formatPct } from "./chartFormat";
import { resolveRange } from "../lib/resolveSettings";
import { navsForBasket } from "../lib/series";
import { runIsStale } from "../lib/runFreshness";
import { useLab } from "../state/LabContext";
import type { BacktestResult, Basket, NavPoint, RebalanceFreq } from "../types";

const REBALANCE_LABELS: Record<RebalanceFreq, string> = {
  none: "Buy & hold",
  annual: "Annual",
  "semi-annual": "Semi-annual",
  quarterly: "Quarterly",
  "drift-5": "±5% drift",
};

const STEP_UP = 0.1;

/** A scenario descriptor: either a cashflow plan literal, or a SIP that
 * skips its nth year and supplies its short-window message. */
type ScenarioSpec =
  | { plan: CashflowPlan }
  | { sipSkipYear: number; tooShort: string };

type Scenario = {
  id: string;
  label: string;
  note: string;
  spec: ScenarioSpec;
};

const SCENARIOS: Scenario[] = [
  {
    id: "lumpsum",
    label: "Lumpsum",
    note: "Once at start",
    spec: { plan: { kind: "lumpsum" } },
  },
  {
    id: "sip",
    label: "Monthly SIP",
    note: "Same installment",
    spec: { plan: { kind: "sip", stepUp: 0 } },
  },
  {
    id: "step-up",
    label: "Step-up 10%",
    note: "SIP rises each year",
    spec: { plan: { kind: "sip", stepUp: STEP_UP } },
  },
  {
    id: "skip-year",
    label: "Skip year 2",
    note: "Window shorter than 2Y",
    spec: { sipSkipYear: 2, tooShort: "Need a window past year two" },
  },
];

type Row = {
  id: string;
  label: string;
  note: string;
  result: BacktestResult | null;
  empty: string | null;
};

const CELL_METRICS: MetricId[] = ["mdd", "sharpe", "sortino"];

function runPlan(
  basket: Basket,
  navs: Record<string, NavPoint[]>,
  settings: ReturnType<typeof useLab>["settings"],
  start: string,
  end: string,
  plan: CashflowPlan,
): BacktestResult {
  const rebal =
    settings.rebalance && settings.rebalance !== "none"
      ? settings.rebalance
      : undefined;
  return backtestPlan(
    basket,
    navs,
    { ...settings, customStart: start, customEnd: end },
    rebal ? { ...plan, rebalance: rebal } : plan,
  );
}

export function CashflowCompare() {
  const { baskets, settings, navByCode, results, analyzing } = useLab();
  const active = useMemo(() => baskets.filter((b) => b.active), [baskets]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const basket =
    active.find((b) => b.id === focusedId) ?? active[0] ?? null;

  const range = useMemo(
    () =>
      resolveRange(settings.period, settings.customStart, settings.customEnd),
    [settings.period, settings.customStart, settings.customEnd],
  );

  const { mode, amount, period, customStart, customEnd, rebalance } = settings;
  const simSettings = useMemo(
    () => ({ mode, amount, period, customStart, customEnd, rebalance }),
    [mode, amount, period, customStart, customEnd, rebalance],
  );

  // navByCode belongs to the last finished run; don't pair it with newer
  // settings while a run is in flight or after the settings moved on.
  const stale = analyzing || runIsStale(results, simSettings, range.start);

  const rows = useMemo((): Row[] => {
    if (!basket) return [];
    if (stale) {
      return [
        {
          id: "stale",
          label: "Cashflows",
          note: "",
          result: null,
          empty: `Recalculating ${simSettings.mode}…`,
        },
      ];
    }
    const navs = navsForBasket(basket, navByCode);
    const missing = basket.funds.some(
      (f) => f.weight > 0 && !(navs[f.schemeCode]?.length),
    );
    if (missing) {
      return [
        {
          id: "empty",
          label: "Cashflows",
          note: "",
          result: null,
          empty: "No NAV available for this basket. Retry NAV or choose another basket.",
        },
      ];
    }
    const resultsById = new Map<string, BacktestResult>();
    for (const scenario of SCENARIOS) {
      if ("plan" in scenario.spec) {
        resultsById.set(
          scenario.id,
          runPlan(basket, navs, simSettings, range.start, range.end, scenario.spec.plan),
        );
      }
    }
    return SCENARIOS.map((scenario): Row => {
      if ("plan" in scenario.spec) {
        const result = resultsById.get(scenario.id)!;
        return {
          id: scenario.id,
          label: scenario.label,
          note: scenario.note,
          result,
          empty: result.error === "no-nav" ? "No NAV" : null,
        };
      }
      // The skip year is relative to the SIP actually run: a newer fund
      // pushes the first SIP past the requested start, so anchor the
      // skip window there.
      const sip = resultsById.get("sip");
      const sipStart =
        !sip || sip.error === "no-nav"
          ? range.start
          : (sip.cashflow?.startIso ?? range.start);
      const skip = skipYearWindow(sipStart, range.end, scenario.spec.sipSkipYear);
      if (!skip) {
        return {
          id: scenario.id,
          label: scenario.label,
          note: scenario.note,
          result: null,
          empty: scenario.spec.tooShort,
        };
      }
      const result = runPlan(basket, navs, simSettings, range.start, range.end, {
        kind: "sip",
        stepUp: 0,
        skipStartIso: skip.skipStartIso,
        skipEndIso: skip.skipEndIso,
        skipEndInclusive: skip.skipEndInclusive,
      });
      return {
        id: scenario.id,
        label: scenario.label,
        note: `No SIP ${skip.skipStartIso}–${skip.skipEndIso}`,
        result,
        empty: result.error === "no-nav" ? "No NAV" : null,
      };
    });
  }, [basket, navByCode, range.end, range.start, simSettings, stale]);

  if (!basket) return null;

  const rfAnnual = settings.rfAnnual ?? 0;
  const rebalanceTag =
    settings.rebalance && settings.rebalance !== "none"
      ? ` · ${REBALANCE_LABELS[settings.rebalance]} rebalance`
      : "";

  return (
    <section className="cashflow-compare" aria-label="Cashflow compare">
      <h3>Same basket, different cashflows</h3>
      <p className="cashflow-compare-note">
        {basket.name} · ₹{formatInrGroup(settings.amount)} ·{" "}
        {settings.period}
        {rebalanceTag}. Invested totals differ on purpose.
      </p>
      {active.length > 1 && (
        <BasketSwitch
          baskets={active}
          selectedId={basket.id}
          onSelect={setFocusedId}
          idPrefix="cashflow-switch"
          panelId="cashflow-compare-panel"
        />
      )}
      <div
        className="table-scroll surface-raised"
        role="tabpanel"
        id="cashflow-compare-panel"
        aria-labelledby={
          active.length > 1
            ? basketSwitchTabId("cashflow-switch", basket.id)
            : undefined
        }
        tabIndex={0}
      >
        <Table className="backtest-table cashflow-table">
          <TableHeader>
            <TableRow>
              <TableHead>Plan</TableHead>
              <TableHead className="text-right">Invested</TableHead>
              <TableHead className="text-right">Current</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              {CELL_METRICS.map((id) => (
                <TableHead key={id} className="text-right">
                  {metricLabel(id)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              if (row.empty || !row.result || row.result.error === "no-nav") {
                return (
                  <TableRow key={row.id}>
                    <TableCell>
                      {row.label}
                      {row.note ? (
                        <span className="basket-sub">{row.note}</span>
                      ) : null}
                    </TableCell>
                    <TableCell
                      className="num-empty"
                      colSpan={3 + CELL_METRICS.length}
                    >
                      {row.empty ?? "No NAV"}
                    </TableCell>
                  </TableRow>
                );
              }
              const r = row.result;
              return (
                <TableRow key={row.id}>
                  <TableCell>
                    {row.label}
                    <span className="basket-sub">{row.note}</span>
                  </TableCell>
                  <TableCell className="text-right" data-label="Invested">
                    {formatInr(r.stats.initial)}
                  </TableCell>
                  <TableCell
                    data-label="Current"
                    className={`text-right ${r.stats.final >= r.stats.initial ? "num-gain" : "num-loss"}`}
                  >
                    {formatInr(r.stats.final)}
                    <span
                      className={`basket-sub ${r.stats.abs >= 0 ? "num-gain" : "num-loss"}`}
                    >
                      {formatPct(r.stats.abs)}
                    </span>
                  </TableCell>
                  <TableCell
                    data-label="Rate"
                    className={`text-right ${metricClass("rate", r.stats.cagr)}`}
                  >
                    {metricText("rate", r.stats.cagr)}
                    <span className="basket-sub">{metricLabel("rate", r)}</span>
                  </TableCell>
                  {CELL_METRICS.map((id) => {
                    const value = METRICS[id].compute(r, { rfAnnual });
                    return (
                      <TableCell
                        key={id}
                        className={`text-right ${metricClass(id, value)}`}
                        data-label={metricLabel(id)}
                      >
                        {metricText(id, value)}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
