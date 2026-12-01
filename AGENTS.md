# Agent rules

A past mistake is unwriteable when the owner and check below exist. Use the owner. Run the check.

| Class | Owner | Check |
| --- | --- | --- |
| NAV results with header status | `NavRun` constructors in `apps/web/src/state/navRun.ts` | `npx tsc -b` in `apps/web`; `navRun.test.ts` |
| Search dismiss vs fetch | `SearchRun` in `apps/web/src/state/searchRun.ts` | TLC `verify/search/run.sh` |
| Ensure persist order | pending-order writes in `apps/api/app/ingest/ensure.py` | TLC `verify/ensure/run.sh` |
| Filing size | `reject_filing` / `MAX_BYTES` | `node scripts/lint-filing-size.mjs` |
| CSS vs shadcn utilities | unlayered rules after `@layer` | `npm run lint:css` in `apps/web` |
| Backtest calendar | `navDatesInRange` in `apps/web/src/lib/series.ts` | `npm run lint:nav-dates` in `apps/web` |
| Weight overflow vs 100% | `WEIGHT_CENT` / `hasWeightOverflow`, `isWeightBalanced` | `npm run lint:weight-constants` in `apps/web` |
| SQLite thread and FKs | `connect_db` in `apps/api/app/db.py` | `node scripts/lint-sqlite-connect.mjs` |
| NAV run ordering | run id in `apps/web/src/state/navRun.ts` | TLC `verify/navrun/run.sh` |
| NAV arrays ascending | `fetchNav` sort in `apps/web/src/lib/api/nav.ts`; `readNavCacheEntry` in `apps/web/src/lib/navCache.ts` | `navCache.invariant.test.ts` |
| NAV cache merge | `mergeNavPoints` in `apps/web/src/lib/navCache.ts` | `freshness.invariant.test.ts` |
| NAV calendar dates | `validIsoDate` in `apps/web/src/lib/api/nav.ts` | `api.invariant.test.ts` |
| Stored baskets | `parsePersistedLab` in `apps/web/src/state/basketStore.ts` | `persistence.invariant.test.ts` |
| Chart series keys | `seriesKey` in `apps/web/src/lib/series.ts` | `series.invariant.test.ts` |
| Benchmark cashflow | `benchmarkForResult` in `apps/web/src/lib/portfolioDetails.ts` | `portfolioDetails.invariant.test.ts` |
| Compute outputs | golden in `apps/web/src/test/perfGolden.test.tsx` | `npm test` in `apps/web`; `npm run bench` in `apps/web` for speed |
| Manual entry vs import | `IMPORT_LOCK` in `apps/api/app/main.py` | TLC `verify/manual_lock/run.sh` |
| Snapshot replacement | date-bounded delete in `apps/api/app/ingest/cas.py` | TLC `verify/snapshot_replace/run.sh` |
| Non-finite filing numbers | numeric coercion in `apps/api/app/ingest/parse.py`, `excel.py`, `foliyo.py` | `tests/test_invariant_ingest.py` |
| Filing write atomicity | `commit=False` writers in `apps/api/app/ingest/parse.py`, `upload_filing` in `apps/api/app/ingest/upload.py`, rollback in `apps/api/app/ingest/run.py` | `tests/test_invariant_ingest.py`, `tests/test_invariant_upload.py` |
| Filing fetched once a month | `_status_for` in `apps/api/app/ingest/ensure.py` | `tests/test_invariant_filing_status.py` |
| JSON request boundary | `_json_body` in `apps/api/app/main.py` | `tests/test_invariant_transport.py` |
| Fixed bugs stay fixed | `*.prop.test.ts(x)` in `apps/web/src`, `tests/test_prop_*.py` in `apps/api` | `npm test` in `apps/web`; `.venv/bin/python -m pytest` in `apps/api` |

CI is `.github/workflows/test.yml`. Comments encode a constraint types miss.
