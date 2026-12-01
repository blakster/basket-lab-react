import type { NavPoint } from "../../types";

const TIGZIG_NAV = "https://api.tigzig.com/mf/v1/nav";
const MFAPI_MF = "https://api.mfapi.in/mf";
const CHUNK_SIZE = 50;

type RawNavRow = { date: string; nav: string | number };

type TigZigBulk = {
  schemes?:
    | Record<string, { data?: RawNavRow[] }>
    | Array<{ scheme_code?: string | number; data?: RawNavRow[] }>;
  data?: RawNavRow[];
};

function sortAscending(points: NavPoint[]): NavPoint[] {
  let ascending = false;
  let descending = false;
  let equal = false;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!.date;
    const curr = points[i]!.date;
    if (prev < curr) ascending = true;
    else if (prev > curr) descending = true;
    else equal = true;
  }
  if (ascending && !descending) return points;
  if (descending && !ascending && !equal) return points.reverse();
  return points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function digits(value: string, from: number, to: number): number {
  let n = 0;
  for (let i = from; i < to; i++) {
    const d = value.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    n = n * 10 + d;
  }
  return n;
}

// Runs once per NAV row, so it parses in place: no regex, split or array.
function validIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || value.length !== 10) return false;
  if (value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) return false;
  const year = digits(value, 0, 4);
  const month = digits(value, 5, 7);
  const day = digits(value, 8, 10);
  if (year < 0 || month < 1 || month > 12 || day < 1) return false;
  if (month === 2 && day === 29) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  }
  return day <= MONTH_DAYS[month - 1]!;
}

function mapRows(
  rows: RawNavRow[] | undefined,
  dateOf: (value: unknown) => string | null,
): NavPoint[] {
  if (!Array.isArray(rows)) return [];
  const out: NavPoint[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const date = dateOf(row.date);
    const raw = row.nav;
    const nav =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : Number.NaN;
    if (date && Number.isFinite(nav)) out.push({ date, nav });
  }
  return sortAscending(out);
}

function mapTigZigRows(rows: RawNavRow[] | undefined): NavPoint[] {
  return mapRows(rows, (date) => (validIsoDate(date) ? date : null));
}

/** MFAPI dates are DD-MM-YYYY. */
function mfapiDateToIso(ddmmyyyy: unknown): string | null {
  if (typeof ddmmyyyy !== "string" || ddmmyyyy.length !== 10) return null;
  if (ddmmyyyy.charCodeAt(2) !== 45 || ddmmyyyy.charCodeAt(5) !== 45) return null;
  const iso = `${ddmmyyyy.slice(6, 10)}-${ddmmyyyy.slice(3, 5)}-${ddmmyyyy.slice(0, 2)}`;
  return validIsoDate(iso) ? iso : null;
}

function mapMfapiRows(
  rows: RawNavRow[] | undefined,
  since: string,
  to: string,
): NavPoint[] {
  return mapRows(rows, mfapiDateToIso).filter(
    (p) => p.date >= since && p.date <= to,
  );
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

type TigZigSchemeRow = {
  scheme_code?: string | number;
  data?: RawNavRow[];
};

function parseTigZigBody(
  body: TigZigBulk,
  codes: string[],
): Record<string, NavPoint[]> {
  const out: Record<string, NavPoint[]> = {};

  if (Array.isArray(body.schemes)) {
    const byCode = new Map<string, NavPoint[]>();
    for (const row of body.schemes as TigZigSchemeRow[]) {
      if (row?.scheme_code == null) continue;
      byCode.set(String(row.scheme_code), mapTigZigRows(row.data));
    }
    for (const code of codes) {
      out[code] = byCode.get(code) ?? [];
    }
    return out;
  }

  if (body.schemes && typeof body.schemes === "object") {
    for (const code of codes) {
      const entry = body.schemes[code];
      out[code] = mapTigZigRows(entry?.data);
    }
    // Include any extra scheme keys returned
    for (const [code, entry] of Object.entries(body.schemes)) {
      if (!(code in out)) out[code] = mapTigZigRows(entry?.data);
    }
    return out;
  }

  // Single-scheme top-level { data: [...] }
  if (Array.isArray(body.data) && codes.length === 1) {
    out[codes[0]] = mapTigZigRows(body.data);
    return out;
  }

  for (const code of codes) out[code] = [];
  return out;
}

async function fetchMfapiOne(
  code: string,
  since: string,
  to: string,
  fetchFn: typeof fetch,
): Promise<NavPoint[]> {
  const res = await fetchFn(`${MFAPI_MF}/${code}`);
  if (!res.ok) return [];
  const body = (await res.json()) as { data?: RawNavRow[] };
  return mapMfapiRows(body.data, since, to);
}

export type NavFetchResult = {
  navs: Record<string, NavPoint[]>;
  usedFallback: boolean;
};

async function fetchTigZigChunk(
  codes: string[],
  since: string,
  to: string,
  fetchFn: typeof fetch,
): Promise<NavFetchResult> {
  const url =
    `${TIGZIG_NAV}?schemes=${encodeURIComponent(codes.join(","))}` +
    `&since=${encodeURIComponent(since)}&to=${encodeURIComponent(to)}`;

  try {
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`TigZig NAV ${res.status}`);
    const body = (await res.json()) as TigZigBulk;
    return { navs: parseTigZigBody(body, codes), usedFallback: false };
  } catch {
    const out: Record<string, NavPoint[]> = {};
    await Promise.all(
      codes.map(async (code) => {
        try {
          out[code] = await fetchMfapiOne(code, since, to, fetchFn);
        } catch {
          out[code] = [];
        }
      }),
    );
    return { navs: out, usedFallback: true };
  }
}

/**
 * Fetch NAV series for scheme codes via TigZig (chunks of 50).
 * On chunk failure, fall back to MFAPI per code (DD-MM-YYYY → ISO).
 * `usedFallback` is true when any chunk used MFAPI.
 */
export async function fetchNavWithStatus(
  codes: string[],
  since: string,
  to: string,
  fetchFn: typeof fetch = fetch,
): Promise<NavFetchResult> {
  if (!codes.length) return { navs: {}, usedFallback: false };

  const navs: Record<string, NavPoint[]> = {};
  let usedFallback = false;
  for (const group of chunk(codes, CHUNK_SIZE)) {
    const part = await fetchTigZigChunk(group, since, to, fetchFn);
    Object.assign(navs, part.navs);
    if (part.usedFallback) usedFallback = true;
  }
  return { navs, usedFallback };
}

export async function fetchNav(
  codes: string[],
  since: string,
  to: string,
  fetchFn: typeof fetch = fetch,
): Promise<Record<string, NavPoint[]>> {
  const { navs } = await fetchNavWithStatus(codes, since, to, fetchFn);
  return navs;
}
