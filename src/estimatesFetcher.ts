import axios from "axios";
import { WatchlistEntry } from "./types";

const FMP_BASE = "https://financialmodelingprep.com/api/v3";

interface FmpEarningRow {
  symbol: string;
  date: string;                  // "2026-05-20"
  eps: number | null;            // actual (null до отчёта)
  epsEstimated: number | null;   // consensus EPS estimate
  revenue: number | null;        // actual revenue (null до отчёта)
  revenueEstimated: number | null;
  time: string;                  // "bmo" | "amc" | "dmh"
  fiscalDateEnding: string;
}

function parseReportTime(time: string): string {
  const t = (time ?? "").toLowerCase();
  if (t === "bmo") return "BMO";
  if (t === "amc") return "AMC";
  return "TBD";
}

/**
 * Получает earnings calendar из FMP за диапазон дат.
 * Один запрос = вся неделя с EPS estimate + Revenue estimate.
 * Бесплатный ключ: financialmodelingprep.com (250 req/день).
 */
export async function fetchFmpCalendar(
  apiKey: string,
  fromDate: string,
  toDate: string
): Promise<Map<string, WatchlistEntry>> {
  const res = await axios.get<FmpEarningRow[]>(`${FMP_BASE}/earning_calendar`, {
    params: { from: fromDate, to: toDate, apikey: apiKey },
    timeout: 8000,
  });

  const map = new Map<string, WatchlistEntry>();

  for (const row of res.data ?? []) {
    if (!row.symbol) continue;
    const ticker = row.symbol.toUpperCase();
    map.set(ticker, {
      ticker,
      company: ticker,               // FMP не даёт company name в этом endpoint
      reportTime: parseReportTime(row.time),
      epsEstimate: row.epsEstimated ?? null,
      revenueEstimate: row.revenueEstimated ?? null,
    });
  }

  return map;
}

/**
 * Обогащает записи watchlist estimates из FMP.
 * Только обновляет epsEstimate / revenueEstimate — company name и reportTime
 * берём из уже построенного watchlist (Yahoo / NASDAQ дают точнее).
 */
export function mergeEstimates(
  watchlist: Map<string, WatchlistEntry>,
  fmpMap: Map<string, WatchlistEntry>
): void {
  for (const [ticker, fmpEntry] of fmpMap) {
    const existing = watchlist.get(ticker);
    if (!existing) continue;

    watchlist.set(ticker, {
      ...existing,
      epsEstimate:     fmpEntry.epsEstimate     ?? existing.epsEstimate,
      revenueEstimate: fmpEntry.revenueEstimate ?? existing.revenueEstimate,
    });
  }
}
