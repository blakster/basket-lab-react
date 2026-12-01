import { Badge } from "@/components/ui/badge";
import type { PortfolioHealthResponse } from "../lib/api/portfolio";

function pct(value: number): string {
  return `${value.toFixed(1)}%`;
}

function breakdown(directPct: number, fundPct: number): string {
  return `${pct(directPct)} direct + ${pct(fundPct)} via funds`;
}

type HealthRow = {
  key: string;
  title: string;
  value: string;
  sub: string;
};

function HealthBlock({ title, rows }: { title: string; rows: HealthRow[] }) {
  if (!rows.length) return null;
  return (
    <section className="health-block" aria-label={title}>
      <h4>{title}</h4>
      <ul className="health-row-list">
        {rows.map((row) => (
          <li key={row.key}>
            <div className="health-row-main">
              <span>{row.title}</span>
              <strong>{row.value}</strong>
            </div>
            <span className="health-row-sub">{row.sub}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PortfolioHealth({
  health,
  loading,
  error,
  refreshing,
}: {
  health: PortfolioHealthResponse | undefined;
  loading: boolean;
  error: boolean;
  refreshing: boolean;
}) {
  const overlaps = (health?.overlaps.slice(0, 3) ?? []).map((row) => ({
    key: `${row.fundAId}-${row.fundBId}`,
    title: `${row.fundAName} × ${row.fundBName}`,
    value: pct(row.pct),
    sub: `Shared: ${row.holdings.map((holding) => holding.name).join(", ")}`,
  }));
  const stocks = (health?.stockExposures.slice(0, 4) ?? []).map((row) => ({
    key: row.key,
    title: row.name,
    value: pct(row.portfolioPct),
    sub: breakdown(row.directPct, row.fundPct),
  }));
  const sectors = (health?.sectorExposures.slice(0, 4) ?? []).map((row) => ({
    key: row.label,
    title: row.label,
    value: pct(row.portfolioPct),
    sub: breakdown(row.directPct, row.fundPct),
  }));
  const categories = (health?.duplicateCategories.slice(0, 3) ?? []).map((row) => ({
    key: row.category,
    title: row.category,
    value: pct(row.portfolioPct),
    sub: row.funds.map((fund) => fund.name).join(" · "),
  }));
  const hasDetails = Boolean(
    overlaps.length || stocks.length || sectors.length || categories.length,
  );

  return (
    <section className="portfolio-health surface-raised" aria-labelledby="portfolio-health-title">
      <div className="portfolio-health-head">
        <div>
          <h3 id="portfolio-health-title">Health check</h3>
          <p>
            Fund overlap, concentration, and duplicate categories across mutual funds
            and direct stocks.
          </p>
        </div>
        {health && !error && !loading && (
          <Badge
            variant={health.flags.length === 0 ? "default" : "destructive"}
            className={`portfolio-health-count${health.flags.length === 0 ? " is-clear" : ""}`}
          >
            <span className="status-dot" aria-hidden="true" />
            {health.flags.length === 0
              ? "No flags"
              : `${health.flags.length} flag${health.flags.length === 1 ? "" : "s"}`}
          </Badge>
        )}
      </div>

      {loading ? (
        <p className="insight-empty" role="status">
          Checking portfolio health…
        </p>
      ) : error || !health ? (
        <p className="insight-empty" role="alert">
          Health check unavailable. Try again later.
        </p>
      ) : (
        <>
          {health.flags.length > 0 ? (
            <ul className="portfolio-health-flags">
              {health.flags.map((flag) => (
                <li key={`${flag.kind}-${flag.text}`}>{flag.text}</li>
              ))}
            </ul>
          ) : (
            <p className="portfolio-health-clear">
              No overlap, concentration, or duplicate-category flags at these thresholds.
            </p>
          )}

          {hasDetails && (
            <div className="health-grid">
              <HealthBlock title="Fund overlap" rows={overlaps} />
              <HealthBlock title="Stock concentration" rows={stocks} />
              <HealthBlock title="Sector concentration" rows={sectors} />
              <HealthBlock title="Duplicate categories" rows={categories} />
            </div>
          )}

          <p className="portfolio-health-note">
            Thresholds: overlap {pct(health.thresholds.overlap)}, single stock{" "}
            {pct(health.thresholds.stock)}, sector {pct(health.thresholds.sector)}.{" "}
            {health.coverage.mfTotal > 0
              ? `${health.coverage.mfWithFilings}/${health.coverage.mfTotal} funds have filings${health.asOf ? ` as of ${health.asOf}` : ""}`
              : "No mutual fund positions"}
            {health.coverage.directStockTotal > 0
              ? `; sector known for ${health.coverage.directStockWithSector}/${health.coverage.directStockTotal} direct stocks`
              : ""}
            . Percentages use current portfolio value and can be lower bounds when a
            filing lists only top holdings.{refreshing ? " Refreshing filings…" : ""}
          </p>
        </>
      )}
    </section>
  );
}
