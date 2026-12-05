import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  RF_PRESETS,
  captureRatios,
  drawdownEpisodes,
  monthlyReturns,
  tailRisk,
  ulcerIndex,
  type DatedReturn,
} from "../lib/risk";
import type { TimePoint } from "../types";

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function formatSignedMonthPct(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) < 0.05) return "0.0%";
  const sign = value > 0 ? "+" : "−";
  return `${sign}${Math.abs(value).toFixed(1)}%`;
}

function formatSignedTwoDp(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) < 0.005) return "0.00%";
  const sign = value > 0 ? "+" : "−";
  return `${sign}${Math.abs(value).toFixed(2)}%`;
}

function monthCellTone(value: number | null): {
  className: string;
  background?: string;
} {
  if (value == null || !Number.isFinite(value)) {
    return { className: "num-empty" };
  }
  if (Math.abs(value) < 0.05) {
    return { className: "" };
  }
  const intensity = Math.max(6, Math.min(28, Math.round(Math.abs(value) * 2.4)));
  const token = value > 0 ? "var(--gain)" : "var(--loss)";
  return {
    className: value > 0 ? "num-gain" : "num-loss",
    background: `color-mix(in srgb, ${token} ${intensity}%, transparent)`,
  };
}

export function RiskFreeToggle({
  value,
  onChange,
}: {
  value: number;
  onChange: (rfAnnual: number) => void;
}) {
  const active =
    RF_PRESETS.find((p) => Math.abs(p.rate - value) < 1e-6)?.id ?? RF_PRESETS[0].id;

  return (
    <div className="risk-rf-bar">
      <span className="risk-rf-label" id="rf-rate-label">
        Risk-free rate
      </span>
      <ToggleGroup
        type="single"
        value={active}
        onValueChange={(nextId) => {
          if (!nextId) return;
          const preset = RF_PRESETS.find((p) => p.id === nextId);
          if (preset) onChange(preset.rate);
        }}
        aria-labelledby="rf-rate-label"
        className="tactile-segmented"
      >
        {RF_PRESETS.map((preset) => (
          <ToggleGroupItem
            key={preset.id}
            value={preset.id}
            className="tactile-segmented-item"
          >
            {preset.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

export function RiskDiagnosticsStrip({
  series,
  twrs,
  benchTwrs,
}: {
  series: TimePoint[];
  twrs: DatedReturn[];
  benchTwrs: DatedReturn[] | null;
}) {
  const capture =
    benchTwrs && benchTwrs.length >= 2 ? captureRatios(twrs, benchTwrs) : null;
  const tail = tailRisk(twrs.map((d) => d.r));
  const ulcer = ulcerIndex(series);

  const hasContent =
    capture != null ||
    tail != null ||
    (ulcer != null && (series.length >= 20 || ulcer > 0));
  if (!hasContent) return null;

  const items = [
    {
      label: "Up capture",
      value: capture?.upCapture != null ? `${capture.upCapture.toFixed(1)}%` : "—",
    },
    {
      label: "Down capture",
      value: capture?.downCapture != null ? `${capture.downCapture.toFixed(1)}%` : "—",
    },
    {
      label: "Monthly win rate",
      value: capture?.winRate != null ? `${capture.winRate.toFixed(0)}%` : "—",
    },
    {
      label: "Ulcer index",
      value: ulcer != null ? `${ulcer.toFixed(2)}%` : "—",
    },
    {
      label: "Daily VaR (95%)",
      value: tail ? formatSignedTwoDp(tail.var95) : "—",
    },
    {
      label: "Daily CVaR (95%)",
      value: tail ? formatSignedTwoDp(tail.cvar95) : "—",
    },
  ];

  return (
    <dl className="risk-diagnostics" aria-label="Risk diagnostics">
      {items.map((item) => (
        <div key={item.label} className="risk-diag-cell surface-raised">
          <dt>{item.label}</dt>
          <dd className={item.value === "—" ? "num-empty" : undefined}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function MonthlyReturnsTable({ twrs }: { twrs: DatedReturn[] }) {
  const rows = monthlyReturns(twrs);
  if (!rows.length) return null;

  return (
    <div className="insight-basket">
      <h4>Monthly returns</h4>
      <div className="table-scroll surface-raised">
        <Table className="insight-table monthly-returns-table">
          <TableHeader>
            <TableRow>
              <TableHead>Year</TableHead>
              {MONTHS.map((m) => (
                <TableHead key={m} className="text-right">
                  {m}
                </TableHead>
              ))}
              <TableHead className="text-right">Year</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.year}>
                <TableCell className="monthly-year">{row.year}</TableCell>
                {row.months.map((val, idx) => {
                  const tone = monthCellTone(val);
                  return (
                    <TableCell
                      key={MONTHS[idx]}
                      className={`text-right monthly-cell ${tone.className}`}
                      style={
                        tone.background
                          ? { background: tone.background }
                          : undefined
                      }
                    >
                      {formatSignedMonthPct(val)}
                    </TableCell>
                  );
                })}
                <TableCell
                  className={`text-right monthly-ytd ${
                    row.ytd == null
                      ? "num-empty"
                      : row.ytd > 0
                        ? "num-gain"
                        : row.ytd < 0
                          ? "num-loss"
                          : ""
                  }`}
                >
                  {formatSignedMonthPct(row.ytd)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

export function DrawdownEpisodesTable({ series }: { series: TimePoint[] }) {
  const episodes = drawdownEpisodes(series, 5);
  if (!episodes.length) return null;

  return (
    <div className="insight-basket">
      <h4>Worst drawdowns</h4>
      <div className="table-scroll surface-raised">
        <Table className="insight-table drawdown-episodes-table">
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead className="text-right">Depth</TableHead>
              <TableHead>Peak</TableHead>
              <TableHead>Trough</TableHead>
              <TableHead>Recovery</TableHead>
              <TableHead className="text-right">Duration</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {episodes.map((ep, idx) => (
              <TableRow key={`${ep.peakDate}-${ep.troughDate}`}>
                <TableCell>{idx + 1}</TableCell>
                <TableCell className="text-right num-loss">
                  {formatSignedTwoDp(ep.depth)}
                </TableCell>
                <TableCell>{ep.peakDate}</TableCell>
                <TableCell>{ep.troughDate}</TableCell>
                <TableCell className={ep.recovered ? undefined : "num-empty"}>
                  {ep.recoveryDate ?? "Ongoing"}
                </TableCell>
                <TableCell className="text-right">
                  {ep.recovered
                    ? `${ep.daysToTrough}d down · ${ep.recoveryDays}d rec`
                    : `${ep.daysToTrough}d down · ${ep.totalDays}d open`}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
