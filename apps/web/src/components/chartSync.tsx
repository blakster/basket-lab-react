import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { IChartApi, IRange, ISeriesApi, Time } from "lightweight-charts";
import { parseHex } from "../lib/theme";

export type SyncSeriesApi = ISeriesApi<"Line"> | ISeriesApi<"Baseline">;

export type ChartPeer = {
  id: string;
  chart: IChartApi;
  primarySeries: SyncSeriesApi;
  valueAt: (time: string) => number | null;
  onSyncHover: (time: string | null) => void;
  minTime: string | null;
  maxTime: string | null;
};

type ChartSyncContextValue = {
  isZoomed: boolean;
  registerPeer: (peer: ChartPeer) => () => void;
  notifyRange: (sourceId: string, range: IRange<Time> | null) => void;
  notifyCrosshair: (sourceId: string, time: string | null) => void;
  resetZoom: () => void;
  clearZoomState: () => void;
};

const ChartSyncContext = createContext<ChartSyncContextValue | null>(null);

export function timeToIso(time: Time | undefined | null): string | null {
  if (time == null) return null;
  if (typeof time === "string") return time;
  if (typeof time === "number") {
    return Number.isFinite(time)
      ? new Date(time * 1000).toISOString().slice(0, 10)
      : null;
  }
  if (typeof time === "object" && "year" in time && "month" in time && "day" in time) {
    const y = String(time.year).padStart(4, "0");
    const m = String(time.month).padStart(2, "0");
    const d = String(time.day).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return null;
}

export function resolveCssColor(
  el: HTMLElement | null,
  cssColor: string,
  fallback: string,
): string {
  let current = cssColor.trim();
  if (!current) return fallback;
  if (!el || typeof getComputedStyle !== "function") {
    return current.startsWith("var(") ? fallback : current;
  }
  const style = getComputedStyle(el);
  for (let hop = 0; hop < 5; hop++) {
    const match = /^var\(\s*(--[^,\s)]+)\s*(?:,\s*([^)]+))?\)$/.exec(current);
    if (!match) return current || fallback;
    const raw = style.getPropertyValue(match[1]!).trim();
    if (raw) {
      current = raw;
      continue;
    }
    if (match[2]) {
      current = match[2].trim();
      continue;
    }
    return fallback;
  }
  return current.startsWith("var(") ? fallback : current || fallback;
}

export function colorWithAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const hexRgb = parseHex(color);
  if (hexRgb) {
    return `rgba(${hexRgb[0]}, ${hexRgb[1]}, ${hexRgb[2]}, ${clamped})`;
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/i.exec(
    color.trim(),
  );
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${clamped})`;
  }
  return color;
}

export function ChartSyncProvider({ children }: { children: ReactNode }) {
  const peersRef = useRef<Map<string, ChartPeer>>(new Map());
  const syncingRangeRef = useRef(false);
  const syncingCrosshairRef = useRef(false);
  const [isZoomed, setIsZoomed] = useState(false);

  const registerPeer = useCallback((peer: ChartPeer) => {
    peersRef.current.set(peer.id, peer);
    return () => {
      peersRef.current.delete(peer.id);
    };
  }, []);

  const clearZoomState = useCallback(() => {
    setIsZoomed(false);
  }, []);

  const notifyRange = useCallback(
    (sourceId: string, range: IRange<Time> | null) => {
      if (syncingRangeRef.current || !range) return;
      const source = peersRef.current.get(sourceId);
      const fromIso = timeToIso(range.from);
      const toIso = timeToIso(range.to);
      if (source?.minTime && source?.maxTime && fromIso && toIso) {
        setIsZoomed(fromIso > source.minTime || toIso < source.maxTime);
      }
      syncingRangeRef.current = true;
      try {
        for (const peer of peersRef.current.values()) {
          if (peer.id === sourceId) continue;
          try {
            peer.chart.timeScale().setVisibleRange(range);
          } catch {
            // Ignore peers whose series don't cover the visible range yet.
          }
        }
      } finally {
        syncingRangeRef.current = false;
      }
    },
    [],
  );

  const notifyCrosshair = useCallback((sourceId: string, time: string | null) => {
    if (syncingCrosshairRef.current) return;
    syncingCrosshairRef.current = true;
    try {
      for (const peer of peersRef.current.values()) {
        if (peer.id === sourceId) continue;
        peer.onSyncHover(time);
        if (time == null) {
          try {
            peer.chart.clearCrosshairPosition();
          } catch {
            // Chart may be unmounting or empty.
          }
          continue;
        }
        const value = peer.valueAt(time);
        const inBounds =
          value != null &&
          (!peer.minTime || time >= peer.minTime) &&
          (!peer.maxTime || time <= peer.maxTime);
        if (inBounds) {
          try {
            peer.chart.setCrosshairPosition(value, time as Time, peer.primarySeries);
          } catch {
            // Ignore when timeScale index is not ready yet.
          }
        } else {
          try {
            peer.chart.clearCrosshairPosition();
          } catch {
            // Ignore.
          }
        }
      }
    } finally {
      syncingCrosshairRef.current = false;
    }
  }, []);

  const resetZoom = useCallback(() => {
    syncingRangeRef.current = true;
    try {
      for (const peer of peersRef.current.values()) {
        try {
          peer.chart.timeScale().fitContent();
        } catch {
          // Ignore unmounted/empty charts.
        }
      }
    } finally {
      syncingRangeRef.current = false;
    }
    setIsZoomed(false);
  }, []);

  const value = useMemo(
    () => ({
      isZoomed,
      registerPeer,
      notifyRange,
      notifyCrosshair,
      resetZoom,
      clearZoomState,
    }),
    [
      isZoomed,
      registerPeer,
      notifyRange,
      notifyCrosshair,
      resetZoom,
      clearZoomState,
    ],
  );

  return (
    <ChartSyncContext.Provider value={value}>
      {children}
    </ChartSyncContext.Provider>
  );
}

export function useChartSync(): ChartSyncContextValue | null {
  return useContext(ChartSyncContext);
}
