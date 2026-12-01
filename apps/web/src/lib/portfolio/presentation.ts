import { formatInr } from "../format";
import type { PortfolioSnapshot } from "../api/portfolio";

export function investedSummary(invested: number | null, income: number): string {
  if (invested === null) {
    return income > 0
      ? `Cost history incomplete · plus ${formatInr(income)} dividends`
      : "Cost history incomplete";
  }
  return income > 0 ? `Plus ${formatInr(income)} dividends` : "Money you put in";
}

export function stockStatementPrice(
  snapshots: PortfolioSnapshot[],
  instrumentId: string,
): number | null {
  const rows = snapshots.filter((snap) => snap.instrumentId === instrumentId);
  const dates = new Set(rows.map((snap) => snap.date));
  const units = rows.reduce((sum, snap) => sum + snap.units, 0);
  if (dates.size !== 1 || units <= 0) return null;
  const value = rows.reduce((sum, snap) => sum + snap.value, 0);
  return value / units;
}
