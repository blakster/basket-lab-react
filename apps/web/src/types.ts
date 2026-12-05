export type SchemeCode = string;

export type FundLine = {
  schemeCode: SchemeCode;
  schemeName: string;
  isin: string | null;
  weight: number;
  locked: boolean;
};

export type Basket = {
  id: string;
  name: string;
  color: string;
  active: boolean;
  funds: FundLine[];
};

export type Period =
  | "3M" | "6M" | "1Y" | "3Y" | "5Y" | "10Y" | "Custom";

export type RebalanceFreq =
  | "none"
  | "annual"
  | "semi-annual"
  | "quarterly"
  | "drift-5";

export type LabSettings = {
  mode: "lumpsum" | "sip";
  amount: number;
  period: Period;
  customStart: string | null;
  customEnd: string | null;
  rebalance?: RebalanceFreq;
  rfAnnual?: number;
};

export type NavPoint = { date: string; nav: number };

export type TimePoint = { x: string; y: number; drawdown: number };

export type BasketStats = {
  initial: number;
  final: number;
  abs: number;
  cagr: number;
  mdd: number;
};

export type BacktestCashflow = {
  mode: "lumpsum" | "sip";
  amount: number;
  startIso: string;
  /** Window the user asked for; may be earlier than `startIso` when a fund is newer. */
  requestedStartIso?: string;
  /** SIP plan the run used: annual step-up (decimal) and skipped months. */
  stepUp?: number;
  skipStartIso?: string;
  skipEndIso?: string;
  skipEndInclusive?: boolean;
  rebalance?: RebalanceFreq;
};

export type BacktestResult = {
  basketId: string;
  series: TimePoint[];
  stats: BasketStats;
  cashflow?: BacktestCashflow;
  error?: "no-nav";
};

export type SearchHit = {
  schemeCode: SchemeCode;
  schemeName: string;
  isin: string | null;
};
