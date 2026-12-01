import type { FundLine } from "../types";

/** One percent-point cent. round2 quantum. Distinct from WEIGHT_TOLERANCE. */
export const WEIGHT_CENT = 0.01;

/** Basket-valid window around 100%. Distinct from WEIGHT_CENT. */
export const WEIGHT_TOLERANCE = 0.1;

export function hasWeightOverflow(overflow: number): boolean {
  return Math.abs(overflow) > WEIGHT_CENT;
}

export function isWeightBalanced(sum: number): boolean {
  return Math.abs(sum - 100) < WEIGHT_TOLERANCE;
}

export type WeightDraft =
  | { status: "empty" }
  | { status: "partial"; text: string }
  | { status: "value"; text: string; value: number }
  | { status: "invalid" };

/** Read a weight field without turning "" or "00" into a committed 0. */
export function readWeightDraft(raw: string): WeightDraft {
  if (raw === "") return { status: "empty" };
  if (!/^\d{0,3}(?:\.\d{0,2})?$/.test(raw)) return { status: "invalid" };
  if (raw === "." || raw.endsWith(".") || /^0\d/.test(raw)) {
    return { status: "partial", text: raw };
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) return { status: "invalid" };
  return { status: "value", text: raw, value };
}

export function weightFromDraft(raw: string): number {
  const draft = readWeightDraft(raw);
  if (draft.status === "value") return draft.value;
  if (draft.status === "partial") {
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  }
  return 0;
}

function round2(n: number): number {
  return parseFloat(n.toFixed(2));
}

function allocateCents(weights: number[], totalCents: number): number[] {
  if (totalCents <= 0 || weights.length === 0) return weights.map(() => 0);
  const weightCents = weights.map((weight) =>
    Math.max(0, Math.round(weight * 100)),
  );
  const totalWeight = weightCents.reduce((sum, weight) => sum + weight, 0);
  const share =
    totalWeight > 0
      ? weightCents.map((weight) => (totalCents * weight) / totalWeight)
      : weights.map(() => totalCents / weights.length);
  const cents = share.map((value) => Math.floor(value));
  let remainder = totalCents - cents.reduce((sum, value) => sum + value, 0);
  const order = share
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of order) {
    if (remainder <= 0) break;
    cents[index]! += 1;
    remainder -= 1;
  }
  return cents.map((value) => value / 100);
}

export function applyWeightChange(
  funds: FundLine[],
  id: string,
  next: number,
): FundLine[] {
  const result = funds.map((f) => ({ ...f }));
  const target = result.find((f) => f.schemeCode === id);
  if (!target || target.locked) return result;

  const otherLocked = result
    .filter((f) => f.schemeCode !== id && f.locked)
    .reduce((sum, f) => sum + f.weight, 0);
  const maxAllowed = 100 - otherLocked;
  let value = Number.isFinite(next) ? next : 0;
  value = Math.max(0, Math.min(maxAllowed, value));
  value = round2(value);

  target.weight = value;

  const currentTotal = result.reduce((sum, f) => sum + f.weight, 0);
  const overflow = currentTotal - 100;
  const unlockedOthers = result.filter(
    (f) => f.schemeCode !== id && !f.locked,
  );

  if (hasWeightOverflow(overflow) && unlockedOthers.length > 0) {
    const unlockedCents = Math.max(
      0,
      Math.round((100 - target.weight - otherLocked) * 100),
    );
    const allocated = allocateCents(
      unlockedOthers.map((f) => f.weight),
      unlockedCents,
    );
    unlockedOthers.forEach((f, index) => {
      f.weight = allocated[index]!;
    });
  }

  return result;
}
