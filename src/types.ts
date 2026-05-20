export interface WatchlistEntry {
  ticker: string;
  company: string;
  reportTime: string;         // "BMO" | "AMC" | "13:30 MSK" etc.
  epsEstimate: number | null;         // Non-GAAP EPS consensus (то что отслеживает Уолл-стрит)
  revenueEstimate: number | null;
  expectedMove?: string;
}

export interface ParsedFinancials {
  eps: number | null;           // GAAP diluted EPS
  epsNonGaap: number | null;    // Non-GAAP / adjusted diluted EPS
  revenue: number | null;
  revenueYoY: number | null;    // YoY revenue growth, e.g. 73.0 = +73%
  guidance: string | null;
}

export interface EarningsReport {
  ticker: string;
  company: string;
  quarter: string | null;
  financials: ParsedFinancials;
  epsEstimate: number | null;
  revenueEstimate: number | null;
  expectedMove: string | null;
  source: "edgar" | "businesswire" | "prnewswire" | "globenewswire" | "nasdaq" | "hkex" | "prnewswire_asia" | "alpaca" | "nvidianews" | "nvidianews_rss" | "nvidianews_direct" | "unknown";
  publishedAt: Date;
  pressReleaseUrl: string;
  fullText: string;
}

export type CatalystType =
  | "analyst_upgrade"
  | "analyst_downgrade"
  | "analyst_initiation"
  | "price_target_change"
  | "insider_buy"
  | "insider_sell"
  | "government_contract"
  | "partnership"
  | "general";

export interface CatalystReport {
  ticker: string;
  company: string;
  catalystType: CatalystType;
  headline: string;
  detail: string;       // краткое описание, 1-3 предложения
  source: string;
  publishedAt: Date;
  url: string;
}

export interface HkexHit {
  stockCode: string;
  ticker: string;
  companyName: string;
  filingUrl: string;
  title: string;
  publishedAt: Date;
}

export interface RssFeedItem {
  title: string;
  link: string;
  pubDate: string;
  contentSnippet?: string;
  content?: string;
  guid?: string;
}
