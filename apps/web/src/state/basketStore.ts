import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import defaults from "../data/defaults.json";
import { ensureFilings } from "../lib/api/insights";
import { isWeightBalanced } from "../lib/weights";
import type { Basket, FundLine, LabSettings } from "../types";

const STORAGE_KEY = "basket-lab-v1";

function cloneDefaults(): { settings: LabSettings; baskets: Basket[] } {
  return structuredClone(defaults) as { settings: LabSettings; baskets: Basket[] };
}

const FALLBACK_BASKET_NAME = "Untitled basket";

function withFallbackNames(baskets: Basket[]): Basket[] {
  return baskets.map((basket) =>
    typeof basket.name === "string" && basket.name.trim()
      ? basket
      : { ...basket, name: FALLBACK_BASKET_NAME },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const REBALANCE_VALUES = [
  "none",
  "annual",
  "semi-annual",
  "quarterly",
  "drift-5",
] as const;

const PERIODS = ["3M", "6M", "1Y", "3Y", "5Y", "10Y", "Custom"] as const;

function readSettings(value: unknown): LabSettings | null {
  if (!isRecord(value)) return null;
  const start = value.customStart;
  const end = value.customEnd;
  if (
    (value.mode !== "lumpsum" && value.mode !== "sip") ||
    typeof value.amount !== "number" ||
    !Number.isFinite(value.amount) ||
    typeof value.period !== "string" ||
    !(PERIODS as readonly string[]).includes(value.period) ||
    (start !== null && (typeof start !== "string" || !validIsoDate(start))) ||
    (end !== null && (typeof end !== "string" || !validIsoDate(end)))
  ) {
    return null;
  }
  const out: LabSettings = {
    mode: value.mode,
    amount: value.amount,
    period: value.period as LabSettings["period"],
    customStart: start,
    customEnd: end,
  };
  // Drop only invalid optional fields so corrupt rebalance/rfAnnual never resets mode or amount.
  if (
    typeof value.rebalance === "string" &&
    (REBALANCE_VALUES as readonly string[]).includes(value.rebalance)
  ) {
    out.rebalance = value.rebalance as LabSettings["rebalance"];
  }
  if (
    typeof value.rfAnnual === "number" &&
    Number.isFinite(value.rfAnnual) &&
    value.rfAnnual >= 0 &&
    value.rfAnnual <= 0.25
  ) {
    out.rfAnnual = value.rfAnnual;
  }
  return out;
}

// Absent isin and locked are repaired, not rejected: dropping a basket here
// is permanent once the next save overwrites localStorage.
function readFund(value: unknown): FundLine | null {
  if (!isRecord(value)) return null;
  const { schemeCode, schemeName, weight, isin, locked } = value;
  const code = typeof schemeCode === "string" ? schemeCode.trim() : "";
  if (
    !code ||
    typeof schemeName !== "string" ||
    typeof weight !== "number" ||
    !Number.isFinite(weight) ||
    weight < 0 ||
    weight > 100 ||
    (isin != null && typeof isin !== "string") ||
    (locked !== undefined && typeof locked !== "boolean")
  ) {
    return null;
  }
  return { schemeCode: code, schemeName, isin: isin ?? null, weight, locked: locked ?? false };
}

function readBasket(value: unknown): Basket | null {
  if (!isRecord(value)) return null;
  const { id, name, color, active } = value;
  if (
    typeof id !== "string" ||
    !id.trim() ||
    typeof name !== "string" ||
    typeof color !== "string" ||
    typeof active !== "boolean" ||
    !Array.isArray(value.funds) ||
    value.funds.length === 0
  ) {
    return null;
  }
  const funds = value.funds.map(readFund);
  if (funds.some((fund) => fund === null)) return null;
  const lines = funds as FundLine[];
  if (new Set(lines.map((fund) => fund.schemeCode)).size !== lines.length) return null;
  return { id, name, color, active, funds: lines };
}

export function parsePersistedLab(raw: string | null): {
  settings: LabSettings;
  baskets: Basket[];
} {
  const fallback = cloneDefaults();
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return fallback;
    const seenIds = new Set<string>();
    const baskets = Array.isArray(parsed.baskets)
      ? parsed.baskets.flatMap((value) => {
          const basket = readBasket(value);
          if (!basket || seenIds.has(basket.id)) return [];
          seenIds.add(basket.id);
          return [basket];
        })
      : [];
    return {
      settings: readSettings(parsed.settings) ?? fallback.settings,
      baskets: baskets.length
        ? withFallbackNames(baskets)
        : fallback.baskets,
    };
  } catch {
    return fallback;
  }
}

function loadPersisted(): { settings: LabSettings; baskets: Basket[] } {
  try {
    return parsePersistedLab(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return cloneDefaults();
  }
}

export function weightSum(basket: Basket): number {
  return basket.funds.reduce((s, f) => s + f.weight, 0);
}

export function useBasketStore() {
  const [initial] = useState(loadPersisted);
  const [settings, setSettingsState] = useState<LabSettings>(initial.settings);
  const [baskets, setBasketsState] = useState<Basket[]>(initial.baskets);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorSeed, setEditorSeed] = useState<Basket | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ baskets, settings }));
    } catch {
      // Ignore quota / private-mode failures.
    }
  }, [baskets, settings]);

  // Only trigger filing refresh when the unique scheme codes actually change,
  // not when toggling active checkboxes, renaming, or changing chart colors.
  const schemeCodesKey = useMemo(
    () =>
      [...new Set(baskets.flatMap((b) => b.funds.map((f) => f.schemeCode)).filter(Boolean))]
        .sort()
        .join(","),
    [baskets],
  );

  useEffect(() => {
    if (!schemeCodesKey) return;
    ensureFilings(schemeCodesKey.split(","));
  }, [schemeCodesKey]);

  const setSettings = useCallback<Dispatch<SetStateAction<LabSettings>>>((action) => {
    setSettingsState(action);
  }, []);

  const setBaskets = useCallback<Dispatch<SetStateAction<Basket[]>>>((action) => {
    setBasketsState(action);
  }, []);

  const openEditor = useCallback((id: string, seed?: Basket) => {
    setEditingId(id);
    setEditorSeed(seed ?? null);
  }, []);

  const closeEditor = useCallback(() => {
    setEditingId(null);
    setEditorSeed(null);
  }, []);

  const saveBasket = useCallback((basket: Basket): boolean => {
    const sum = weightSum(basket);
    if (!isWeightBalanced(sum)) return false;
    if (typeof basket.name !== "string" || !basket.name.trim()) return false;
    setBasketsState((prev) => {
      const idx = prev.findIndex((b) => b.id === basket.id);
      if (idx === -1) return [...prev, basket];
      const next = [...prev];
      next[idx] = basket;
      return next;
    });
    ensureFilings(basket.funds.map((f) => f.schemeCode));
    return true;
  }, []);

  return {
    settings,
    setSettings,
    baskets,
    setBaskets,
    editingId,
    editorSeed,
    openEditor,
    closeEditor,
    saveBasket,
  };
}
