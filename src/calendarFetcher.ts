import axios from "axios";
import * as cheerio from "cheerio";
import { WatchlistEntry } from "./types";
import { HTTP_HEADERS, HK_WATCHLIST, PRIORITY_WATCHLIST, FMP_API_KEY } from "./config";
import { fetchFmpCalendar, mergeEstimates } from "./estimatesFetcher";

const YAHOO_CALENDAR_URL = "https://finance.yahoo.com/calendar/earnings";
const NASDAQ_CALENDAR_URL = "https://api.nasdaq.com/api/calendar/earnings";

const LOOKAHEAD_DAYS = 7; // сколько дней вперёд отслеживаем

interface YahooEarningsRow {
  ticker: string;
  companyshortname: string;
  startdatetime: string;
  startdatetimetype: string; // "BMO" | "AMC" | "TNS"
  epsestimate: number | null;
  epsactual: number | null;
  epssurprisepct: number | null;
  gmtOffsetMilliSeconds: number;
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function offsetDate(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// ─── Yahoo Finance API — один запрос покрывает диапазон дат ──────────────────

async function fetchViaYahooApi(startDate: string, endDate: string): Promise<WatchlistEntry[]> {
  const url =
    `https://query1.finance.yahoo.com/v1/finance/earning` +
    `?lang=en-US&region=US&startdt=${startDate}&enddt=${endDate}&size=500&offset=0`;

  const res = await axios.get(url, {
    headers: { ...HTTP_HEADERS, Accept: "application/json" },
    timeout: 8000,
  });

  const rows: YahooEarningsRow[] =
    res.data?.finance?.result?.[0]?.earnings ?? [];

  return rows.map((r) => ({
    ticker: r.ticker,
    company: r.companyshortname,
    reportTime: r.startdatetimetype ?? "TBD",
    epsEstimate: r.epsestimate ?? null,
    revenueEstimate: null,
  }));
}

// ─── Yahoo Finance scraping — резервный, только сегодня ──────────────────────
//
// Yahoo обновил формат embedded-JSON: теперь внешний обёртка `{"status":200,...,"body":"<json-string>"}`,
// а сами данные — в `body.finance.result[0].documents[].rows[]` массивом массивов:
//   row[0] = ticker, row[1] = company, row[4] = "BMO"/"AMC"/"TNS", row[5] = epsEstimate
// Старый формат `{"finance":{...,"earnings":[{...}]}}` больше не возвращается.

async function fetchViaScrapin(date: string): Promise<WatchlistEntry[]> {
  const res = await axios.get(`${YAHOO_CALENDAR_URL}?day=${date}`, {
    headers: HTTP_HEADERS,
    timeout: 10000,
  });

  const $ = cheerio.load(res.data as string);
  const entries: WatchlistEntry[] = [];

  $("script").each((_, el) => {
    if (entries.length > 0) return;
    const text = ($(el).html() ?? "").trim();
    // Новый формат Yahoo: внешний обёртка {"status":200,...,"body":"<json-string>"}.
    // Целевой script содержит и `epsestimate`, и `startdatetime`.
    if (!text.includes("epsestimate") || !text.includes("startdatetime")) return;

    try {
      const outer = JSON.parse(text) as { body?: string };
      if (!outer.body) return;
      const body = JSON.parse(outer.body) as {
        finance?: { result?: Array<{ documents?: Array<{ rows?: unknown[][] }> }> };
      };
      const docs = body?.finance?.result?.[0]?.documents ?? [];
      for (const doc of docs) {
        for (const row of doc.rows ?? []) {
          if (!Array.isArray(row) || typeof row[0] !== "string") continue;
          // row: [ticker, company, eventname, startdatetime, startdatetimetype, epsestimate, ...]
          entries.push({
            ticker: String(row[0]),
            company: String(row[1] ?? ""),
            reportTime: String(row[4] ?? "TBD"),
            epsEstimate: typeof row[5] === "number" ? row[5] : null,
            revenueEstimate: null,
          });
        }
      }
    } catch {
      // ignore parse errors
    }
  });

  return entries;
}

// ─── NASDAQ API — третий фолбэк, запрос на каждый день параллельно ───────────

async function fetchViaNasdaqApi(date: string): Promise<WatchlistEntry[]> {
  const res = await axios.get<{
    data: {
      rows: Array<{
        symbol: string;
        name: string;
        time: string;        // "time-pre-market" | "time-after-hours" | "time-not-supplied"
        epsForecast: string; // "$1.53" или ""
      }>;
    };
  }>(NASDAQ_CALENDAR_URL, {
    params: { date },
    headers: { ...HTTP_HEADERS, Accept: "application/json" },
    timeout: 8000,
  });

  return (res.data?.data?.rows ?? []).map((r) => {
    const timeRaw = r.time ?? "";
    const reportTime =
      timeRaw.includes("pre-market")  ? "BMO" :
      timeRaw.includes("after-hours") ? "AMC" : "TBD";

    const epsRaw = r.epsForecast?.replace(/[$,]/g, "").trim();
    const epsEstimate = epsRaw ? parseFloat(epsRaw) : null;

    return {
      ticker: r.symbol.toUpperCase(),
      company: r.name,
      reportTime,
      epsEstimate: epsEstimate !== null && !isNaN(epsEstimate) ? epsEstimate : null,
      revenueEstimate: null,
    };
  });
}

async function fetchViaNasdaqApiMulti(startDate: string, days: number): Promise<WatchlistEntry[]> {
  const dates = Array.from({ length: days }, (_, i) => {
    const d = new Date(startDate);
    d.setDate(d.getDate() + i);
    return d.toISOString().slice(0, 10);
  });

  const results = await Promise.allSettled(dates.map((d) => fetchViaNasdaqApi(d)));

  // Дедупликация: берём первое вхождение тикера (ближайшая дата)
  const seen = new Set<string>();
  const entries: WatchlistEntry[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") {
      for (const e of result.value) {
        if (!seen.has(e.ticker)) {
          seen.add(e.ticker);
          entries.push(e);
        }
      }
    }
  }
  return entries;
}

// ─── Главная функция ──────────────────────────────────────────────────────────

export async function fetchEarningsCalendar(): Promise<Map<string, WatchlistEntry>> {
  const today = todayStr();
  const endDate = offsetDate(LOOKAHEAD_DAYS - 1);
  const watchlist = new Map<string, WatchlistEntry>();
  let entries: WatchlistEntry[] = [];

  try {
    entries = await fetchViaYahooApi(today, endDate);
    console.log(
      `[Calendar] Yahoo API: ${entries.length} компаний на ${today}–${endDate}`
    );
  } catch {
    console.warn("[Calendar] Yahoo API недоступен, пробуем скрапинг страницы");
    try {
      entries = await fetchViaScrapin(today);
      console.log(`[Calendar] Scraping: ${entries.length} компаний на ${today}`);
    } catch { /* продолжаем */ }
  }

  // NASDAQ API — используем если предыдущие источники ничего не вернули
  if (entries.length === 0) {
    console.warn("[Calendar] Yahoo пустой, пробуем NASDAQ API");
    try {
      entries = await fetchViaNasdaqApiMulti(today, LOOKAHEAD_DAYS);
      console.log(
        `[Calendar] NASDAQ API: ${entries.length} компаний за ${LOOKAHEAD_DAYS} дней`
      );
    } catch (err) {
      console.error("[Calendar] NASDAQ API недоступен:", err);
    }
  }

  for (const e of entries) {
    watchlist.set(e.ticker.toUpperCase(), e);
  }

  // HK-компании — всегда в watchlist
  for (const info of Object.values(HK_WATCHLIST)) {
    if (!watchlist.has(info.ticker)) {
      watchlist.set(info.ticker, {
        ticker: info.ticker,
        company: info.company,
        reportTime: "TBD",
        epsEstimate: null,
        revenueEstimate: null,
      });
    }
  }

  // PRIORITY_WATCHLIST — добавляем тикеры которых нет в календаре,
  // или обогащаем если calendar API не вернул estimates
  for (const entry of PRIORITY_WATCHLIST) {
    const existing = watchlist.get(entry.ticker);
    if (!existing) {
      watchlist.set(entry.ticker, entry);
    } else {
      watchlist.set(entry.ticker, {
        ...existing,
        epsEstimate:     existing.epsEstimate     ?? entry.epsEstimate,
        revenueEstimate: existing.revenueEstimate ?? entry.revenueEstimate,
      });
    }
  }

  // FMP — обогащаем estimates (EPS + Revenue) для всего watchlist.
  // Один запрос на неделю, 250 req/день бесплатно.
  // FMP перезаписывает estimates из NASDAQ/Yahoo если они есть и точнее.
  if (FMP_API_KEY) {
    try {
      const fmpMap = await fetchFmpCalendar(FMP_API_KEY, today, endDate);
      mergeEstimates(watchlist, fmpMap);
      const withRevEst = [...watchlist.values()].filter(e => e.revenueEstimate !== null).length;
      console.log(`[Calendar] FMP: обогащено ${fmpMap.size} тикеров, revenue estimate у ${withRevEst} компаний`);
    } catch (err) {
      console.warn("[Calendar] FMP недоступен:", (err as Error).message);
    }
  }

  return watchlist;
}
