import { Badge } from "@/components/ui/badge";
import type { PortfolioHealthResponse } from "../lib/api/portfolio";

function pct(value: number): string {
  return `${value.toFixed(1)}%`;
}

function breakdown(directPct: number, fundPct: number): string {
  return `${pct(directPct)} direct + ${pct(fundPct)} via funds`;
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
  const overlaps = health?.overlaps.slice(0, 3) ?? [];
  const stocks = health?.stockExposures.slice(0, 4) ?? [];
  const sectors = health?.sectorExposures.slice(0, 4) ?? [];
  const categories = health?.duplicateCategories.slice(0, 3) ?? [];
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
              {overlaps.length > 0 && (
                <section className="health-block" aria-label="Fund overlap">
                  <h4>Fund overlap</h4>
                  <ul className="health-row-list">
                    {overlaps.map((row) => (
                      <li key={`${row.fundAId}-${row.fundBId}`}>
                        <div className="health-row-main">
                          <span>
                            {row.fundAName} × {row.fundBName}
                          </span>
                          <strong>{pct(row.pct)}</strong>
                        </div>
                        <span className="health-row-sub">
                          Shared: {row.holdings.map((holding) => holding.name).join(", ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {stocks.length > 0 && (
                <section className="health-block" aria-label="Stock concentration">
                  <h4>Stock concentration</h4>
                  <ul className="health-row-list">
                    {stocks.map((row) => (
                      <li key={row.key}>
                        <div className="health-row-main">
                          <span>{row.name}</span>
                          <strong>{pct(row.portfolioPct)}</strong>
                        </div>
                        <span className="health-row-sub">
                          {breakdown(row.directPct, row.fundPct)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {sectors.length > 0 && (
                <section className="health-block" aria-label="Sector concentration">
                  <h4>Sector concentration</h4>
                  <ul className="health-row-list">
                    {sectors.map((row) => (
                      <li key={row.label}>
                        <div className="health-row-main">
                          <span>{row.label}</span>
                          <strong>{pct(row.portfolioPct)}</strong>
                        </div>
                        <span className="health-row-sub">
                          {breakdown(row.directPct, row.fundPct)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {categories.length > 0 && (
                <section className="health-block" aria-label="Duplicate categories">
                  <h4>Duplicate categories</h4>
                  <ul className="health-row-list">
                    {categories.map((row) => (
                      <li key={row.category}>
                        <div className="health-row-main">
                          <span>{row.category}</span>
                          <strong>{pct(row.portfolioPct)}</strong>
                        </div>
                        <span className="health-row-sub">
                          {row.funds.map((fund) => fund.name).join(" · ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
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
