import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BaselineSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type IRange,
  type ISeriesApi,
  type LineData,
  type LineWidth,
  type MouseEventParams,
  type Time,
} from "lightweight-charts";
import { formatCompactInr, formatInr } from "../lib/format";
import {
  INK_DARK,
  INK_LIGHT,
  LOSS_DARK,
  LOSS_LIGHT,
} from "../lib/theme";
import {
  formatFullDate,
  formatPctValue,
  type MixSeries,
} from "./chartFormat";
import {
  colorWithAlpha,
  resolveCssColor,
  timeToIso,
  useChartSync,
  type SyncSeriesApi,
} from "./chartSync";

type LineSeries = {
  key: string;
  label: string;
  color: string;
};

type PathSeries = LineSeries & {
  dashed?: boolean;
  lead?: boolean;
};

type PlotSeriesSpec = {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
  lead?: boolean;
  baseline?: boolean;
  lineWidth?: LineWidth;
};

type SeriesEntry = {
  api: SyncSeriesApi;
  kind: "Line" | "Baseline";
};

function canRenderCanvas(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (typeof navigator !== "undefined" && /\bjsdom\b/i.test(navigator.userAgent)) {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    return canvas.getContext?.("2d") != null;
  } catch {
    return false;
  }
}

function buildSeriesPoints(
  data: Array<Record<string, string | number | null>>,
  key: string,
): LineData<Time>[] {
  const byDate = new Map<string, number>();
  for (const row of data) {
    const date = typeof row.date === "string" ? row.date : String(row.date ?? "");
    if (!date) continue;
    const n = row[key];
    if (typeof n === "number" && Number.isFinite(n) && !byDate.has(date)) {
      byDate.set(date, n);
    }
  }
  const dates = [...byDate.keys()].sort();
  return dates.map((date) => ({
    time: date as Time,
    value: byDate.get(date)!,
  }));
}

function readThemePalette(el: HTMLElement | null) {
  const dark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");
  const fallbackInk = dark ? INK_DARK : INK_LIGHT;
  const fallbackLoss = dark ? LOSS_DARK : LOSS_LIGHT;
  const ink = resolveCssColor(el, "var(--ink-12)", fallbackInk);
  const muted = resolveCssColor(el, "var(--ink-11)", fallbackInk);
  const loss = resolveCssColor(el, "var(--loss)", fallbackLoss);
  const fontFamily =
    el && typeof getComputedStyle === "function"
      ? getComputedStyle(el).fontFamily || "IBM Plex Sans, system-ui, sans-serif"
      : "IBM Plex Sans, system-ui, sans-serif";
  return {
    ink,
    muted,
    loss,
    grid: colorWithAlpha(ink, 0.1),
    fontFamily,
  };
}

function TimeSeriesCanvasChart({
  data,
  series,
  height,
  plotClassName,
  ariaLabel,
  priceFormatter,
  formatReadoutValue,
  referencePrice,
  referenceDash,
  referenceAlpha,
  showLegend,
}: {
  data: Array<Record<string, string | number | null>>;
  series: PlotSeriesSpec[];
  height: number;
  plotClassName: string;
  ariaLabel?: string;
  priceFormatter: (value: number) => string;
  formatReadoutValue: (value: number) => string;
  referencePrice: number | null;
  referenceDash: boolean;
  referenceAlpha: number;
  showLegend: boolean;
}) {
  const chartId = useId();
  const sync = useChartSync();
  const syncRef = useRef(sync);
  syncRef.current = sync;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesMapRef = useRef<Map<string, SeriesEntry>>(new Map());
  const structureSigRef = useRef<string>("");
  const datesSigRef = useRef<string>("");
  const priceLineRef = useRef<{ api: SyncSeriesApi; line: IPriceLine } | null>(null);
  const fittingRef = useRef(false);

  const [themeTick, setThemeTick] = useState(0);
  const [hoverDate, setHoverDate] = useState<string | null>(null);

  const rowByDate = useMemo(() => {
    const map = new Map<string, Record<string, string | number | null>>();
    for (const row of data) {
      const date = typeof row.date === "string" ? row.date : String(row.date ?? "");
      if (date && !map.has(date)) map.set(date, row);
    }
    return map;
  }, [data]);
  const rowByDateRef = useRef(rowByDate);
  rowByDateRef.current = rowByDate;

  const primaryKey = useMemo(() => {
    const leadOrBaseline = series.find((s) => s.lead || s.baseline);
    return leadOrBaseline?.key ?? series[0]?.key ?? "";
  }, [series]);
  const primaryKeyRef = useRef(primaryKey);
  primaryKeyRef.current = primaryKey;

  const pointsBySeries = useMemo(() => {
    const map = new Map<string, LineData<Time>[]>();
    for (const s of series) {
      map.set(s.key, buildSeriesPoints(data, s.key));
    }
    return map;
  }, [data, series]);

  const { minTime, maxTime } = useMemo(() => {
    let min: string | null = null;
    let max: string | null = null;
    for (const pts of pointsBySeries.values()) {
      if (!pts.length) continue;
      const first = String(pts[0]!.time);
      const last = String(pts[pts.length - 1]!.time);
      if (min === null || first < min) min = first;
      if (max === null || last > max) max = last;
    }
    return { minTime: min, maxTime: max };
  }, [pointsBySeries]);

  const valueAt = useCallback((time: string): number | null => {
    const row = rowByDateRef.current.get(time);
    if (!row) return null;
    const key = primaryKeyRef.current;
    if (key) {
      const primaryVal = row[key];
      if (typeof primaryVal === "number" && Number.isFinite(primaryVal)) {
        return primaryVal;
      }
    }
    for (const [k, v] of Object.entries(row)) {
      if (k !== "date" && typeof v === "number" && Number.isFinite(v)) {
        return v;
      }
    }
    return null;
  }, []);

  const priceFormatterRef = useRef(priceFormatter);
  priceFormatterRef.current = priceFormatter;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !canRenderCanvas()) return;

    const colors = readThemePalette(container);
    const chart = createChart(container, {
      width: container.clientWidth || 600,
      height,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: colors.muted,
        fontFamily: colors.fontFamily,
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: colors.grid, style: LineStyle.Dotted },
      },
      rightPriceScale: {
        borderVisible: false,
        scaleMargins: { top: 0.08, bottom: 0.08 },
      },
      leftPriceScale: { visible: false },
      timeScale: {
        borderVisible: false,
        fixLeftEdge: true,
        fixRightEdge: true,
        minBarSpacing: 0.05,
      },
      crosshair: { mode: CrosshairMode.Normal },
      localization: {
        priceFormatter: (v: number) => priceFormatterRef.current(v),
      },
    });
    chartRef.current = chart;

    const handleVisibleRange = (range: IRange<Time> | null) => {
      if (fittingRef.current) return;
      syncRef.current?.notifyRange(chartId, range);
    };
    chart.timeScale().subscribeVisibleTimeRangeChange(handleVisibleRange);

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      const iso = param.point ? timeToIso(param.time) : null;
      setHoverDate(iso);
      syncRef.current?.notifyCrosshair(chartId, iso);
    };
    chart.subscribeCrosshairMove(handleCrosshairMove);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const w = Math.floor(entry.contentRect.width);
        if (w > 0) chart.applyOptions({ width: w });
      });
      resizeObserver.observe(container);
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        setThemeTick((tick) => tick + 1);
      });
      mutationObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
    }

    return () => {
      chart.timeScale().unsubscribeVisibleTimeRangeChange(handleVisibleRange);
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      seriesMapRef.current.clear();
      priceLineRef.current = null;
      structureSigRef.current = "";
      datesSigRef.current = "";
      chartRef.current = null;
      chart.remove();
    };
  }, [chartId, height]);

  useEffect(() => {
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!chart || !container) return;

    const colors = readThemePalette(container);
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: colors.muted,
        fontFamily: colors.fontFamily,
        fontSize: 11,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: colors.grid, style: LineStyle.Dotted },
      },
      localization: {
        priceFormatter: (v: number) => priceFormatterRef.current(v),
      },
    });

    const nextStructureSig = series
      .map((s) => `${s.key}:${s.baseline ? "b" : "l"}`)
      .join("|");
    if (nextStructureSig !== structureSigRef.current) {
      if (priceLineRef.current) {
        try {
          priceLineRef.current.api.removePriceLine(priceLineRef.current.line);
        } catch {
          // Ignore if series already cleared.
        }
        priceLineRef.current = null;
      }
      for (const entry of seriesMapRef.current.values()) {
        chart.removeSeries(entry.api);
      }
      seriesMapRef.current.clear();

      for (const s of series) {
        const resolvedColor = s.lead
          ? colors.ink
          : s.baseline
            ? colors.loss
            : resolveCssColor(container, s.color, colors.ink);
        if (s.baseline) {
          const api = chart.addSeries(BaselineSeries, {
            baseValue: { type: "price", price: 0 },
            topLineColor: colors.loss,
            topFillColor1: "transparent",
            topFillColor2: "transparent",
            bottomLineColor: colors.loss,
            bottomFillColor1: colorWithAlpha(colors.loss, 0.16),
            bottomFillColor2: colorWithAlpha(colors.loss, 0.03),
            lineWidth: (s.lineWidth ?? 2) as LineWidth,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerRadius: 4,
          });
          seriesMapRef.current.set(s.key, { api, kind: "Baseline" });
        } else {
          const api = chart.addSeries(LineSeries, {
            color: resolvedColor,
            lineWidth: (s.lineWidth ?? (s.lead ? 3 : 2)) as LineWidth,
            lineStyle: s.dashed ? LineStyle.Dashed : LineStyle.Solid,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerRadius: s.lead ? 4 : 3,
          });
          seriesMapRef.current.set(s.key, { api, kind: "Line" });
        }
      }
      structureSigRef.current = nextStructureSig;
    } else {
      for (const s of series) {
        const entry = seriesMapRef.current.get(s.key);
        if (!entry) continue;
        if (entry.kind === "Baseline") {
          (entry.api as ISeriesApi<"Baseline">).applyOptions({
            topLineColor: colors.loss,
            bottomLineColor: colors.loss,
            bottomFillColor1: colorWithAlpha(colors.loss, 0.16),
            bottomFillColor2: colorWithAlpha(colors.loss, 0.03),
            lineWidth: (s.lineWidth ?? 2) as LineWidth,
          });
        } else {
          const resolvedColor = s.lead
            ? colors.ink
            : resolveCssColor(container, s.color, colors.ink);
          (entry.api as ISeriesApi<"Line">).applyOptions({
            color: resolvedColor,
            lineWidth: (s.lineWidth ?? (s.lead ? 3 : 2)) as LineWidth,
            lineStyle: s.dashed ? LineStyle.Dashed : LineStyle.Solid,
            crosshairMarkerRadius: s.lead ? 4 : 3,
          });
        }
      }
    }

    for (const s of series) {
      const entry = seriesMapRef.current.get(s.key);
      if (!entry) continue;
      entry.api.setData(pointsBySeries.get(s.key) ?? []);
    }

    if (priceLineRef.current) {
      try {
        priceLineRef.current.api.removePriceLine(priceLineRef.current.line);
      } catch {
        // Ignore.
      }
      priceLineRef.current = null;
    }
    const anchorEntry =
      seriesMapRef.current.get(primaryKey) ??
      seriesMapRef.current.values().next().value;
    if (
      anchorEntry &&
      referencePrice != null &&
      Number.isFinite(referencePrice)
    ) {
      const line = anchorEntry.api.createPriceLine({
        price: referencePrice,
        color: colorWithAlpha(colors.ink, referenceAlpha),
        lineWidth: 1,
        lineStyle: referenceDash ? LineStyle.Dashed : LineStyle.Solid,
        axisLabelVisible: false,
        title: "",
      });
      priceLineRef.current = { api: anchorEntry.api, line };
    }

    const nextDatesSig = `${minTime ?? ""}|${maxTime ?? ""}|${data.length}`;
    if (nextDatesSig !== datesSigRef.current) {
      datesSigRef.current = nextDatesSig;
      fittingRef.current = true;
      try {
        chart.timeScale().fitContent();
        syncRef.current?.clearZoomState();
      } finally {
        fittingRef.current = false;
      }
    }

    if (!syncRef.current || !anchorEntry) return;
    return syncRef.current.registerPeer({
      id: chartId,
      chart,
      primarySeries: anchorEntry.api,
      valueAt,
      onSyncHover: setHoverDate,
      minTime,
      maxTime,
    });
  }, [
    chartId,
    data.length,
    maxTime,
    minTime,
    pointsBySeries,
    primaryKey,
    referenceAlpha,
    referenceDash,
    referencePrice,
    series,
    themeTick,
    valueAt,
  ]);

  const hoveredRow = hoverDate ? rowByDate.get(hoverDate) : undefined;
  const lastIdx = data.length - 1;

  return (
    <div
      className="path-chart"
      role={ariaLabel ? "region" : undefined}
      aria-label={ariaLabel}
    >
      <div
        ref={containerRef}
        className={plotClassName}
        onDoubleClick={() => {
          if (syncRef.current) {
            syncRef.current.resetZoom();
            return;
          }
          fittingRef.current = true;
          try {
            chartRef.current?.timeScale().fitContent();
          } finally {
            fittingRef.current = false;
          }
        }}
      />
      <div className="lab-chart-readout" aria-live="polite">
        {hoverDate && hoveredRow ? (
          <>
            <span className="lab-chart-readout-date">
              {formatFullDate(hoverDate)}
            </span>
            <ul className="lab-chart-readout-items">
              {series.map((s) => {
                const raw = hoveredRow[s.key];
                const text =
                  typeof raw === "number" && Number.isFinite(raw)
                    ? formatReadoutValue(raw)
                    : "—";
                return (
                  <li key={s.key}>
                    <i
                      aria-hidden="true"
                      style={{ background: s.lead ? "var(--ink)" : s.color }}
                    />
                    <span>{s.label}</span>
                    <strong>{text}</strong>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <span className="lab-chart-readout-hint">
            Hover to inspect · drag to zoom · double-click to reset
          </span>
        )}
      </div>
      {showLegend && (
        <ul className="path-legend">
          {series.map((s) => {
            const last = data[lastIdx]?.[s.key];
            return (
              <li
                key={s.key}
                className={s.lead ? "is-lead" : s.dashed ? "is-ref" : undefined}
              >
                <i style={{ background: s.lead ? "var(--ink)" : s.color }} />
                {s.label}
                {typeof last === "number" ? ` ${formatCompactInr(last)}` : ""}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function GrowthPathChart({
  data,
  series,
  startAmount,
  ariaLabel = "Growth over time",
}: {
  data: Array<Record<string, string | number | null>>;
  series: PathSeries[];
  startAmount: number;
  ariaLabel?: string;
}) {
  const specs = useMemo<PlotSeriesSpec[]>(
    () =>
      series.map((s) => ({
        ...s,
        lineWidth: s.lead ? 3 : s.dashed ? 1 : 2,
      })),
    [series],
  );
  const priceFormatter = useCallback(
    (v: number) => formatCompactInr(Number(v)),
    [],
  );

  return (
    <TimeSeriesCanvasChart
      data={data}
      series={specs}
      height={280}
      plotClassName="lab-plot lab-plot--growth"
      ariaLabel={ariaLabel}
      priceFormatter={priceFormatter}
      formatReadoutValue={formatInr}
      referencePrice={
        Number.isFinite(startAmount) && startAmount > 0 ? startAmount : null
      }
      referenceDash
      referenceAlpha={0.28}
      showLegend
    />
  );
}

export function DrawdownLineChart({
  data,
  series,
  worstKey,
}: {
  data: Array<Record<string, string | number | null>>;
  series: LineSeries[];
  worstKey: string;
}) {
  const specs = useMemo<PlotSeriesSpec[]>(
    () =>
      series.map((s) => ({
        ...s,
        color: s.key === worstKey ? "var(--loss)" : s.color,
        baseline: s.key === worstKey,
        lineWidth: s.key === worstKey ? 2 : 1,
      })),
    [series, worstKey],
  );
  const priceFormatter = useCallback((v: number) => {
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) < 0.05) return "0%";
    return `${n.toFixed(0)}%`;
  }, []);

  return (
    <TimeSeriesCanvasChart
      data={data}
      series={specs}
      height={168}
      plotClassName="lab-plot lab-plot--drawdown"
      priceFormatter={priceFormatter}
      formatReadoutValue={formatPctValue}
      referencePrice={0}
      referenceDash={false}
      referenceAlpha={0.35}
      showLegend={false}
    />
  );
}

export function MixStripChart({
  series,
  categories,
}: {
  series: MixSeries[];
  categories: string[];
}) {
  return (
    <div className="mix-strips">
      {series.map((s) => {
        const rows = categories
          .map((cat) => ({ cat, w: s.values[cat] ?? 0 }))
          .filter((row) => row.w >= 0.5)
          .sort((a, b) => b.w - a.w);
        if (!rows.length) return null;
        return (
          <div key={s.key} className="mix-strip">
            <ul className="mix-meters" aria-label={`${s.label} mix`}>
              {rows.map((row) => (
                <li key={row.cat}>
                  <span className="mix-meter-row">
                    <span>{row.cat}</span>
                    <span className="alloc-pct">{row.w.toFixed(0)}%</span>
                  </span>
                  <span className="alloc-track">
                    <span
                      style={{ width: `${Math.min(100, Math.max(0, row.w))}%` }}
                    />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
