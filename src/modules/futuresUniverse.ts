import axios from "axios";
import fs from "fs";
import path from "path";
import { HTTP_HEADERS } from "../config";

const CACHE_PATH = path.join(__dirname, "../../.universe-cache.json");
const CACHE_TTL = 24 * 3600 * 1000; // обновляем ежедневно (IPO выходят каждый день)

// ─── Источники данных ────────────────────────────────────────────────────────

// NASDAQ Screener — все листингованные акции (~7000), включает новые IPO с первого дня.
const NASDAQ_SCREENER = "https://api.nasdaq.com/api/screener/stocks?tableonly=true";

// S&P 500 нужен только для данных о секторе (GICS)
const SP500_CSV_URL =
  "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv";

const SECTOR_SHORT: Record<string, string> = {
  "Information Technology":  "Technology",
  "Health Care":             "Healthcare",
  "Financials":              "Financials",
  "Consumer Discretionary":  "Consumer Disc.",
  "Communication Services":  "Comm. Services",
  "Industrials":             "Industrials",
  "Consumer Staples":        "Consumer Staples",
  "Energy":                  "Energy",
  "Utilities":               "Utilities",
  "Real Estate":             "Real Estate",
  "Materials":               "Materials",
};

interface UniverseCache {
  tickers: string[];
  sectorMap: Record<string, string>;
  ts: number;
}

let _cache: UniverseCache | null = null;

// ─── NASDAQ Screener — все листингованные акции ───────────────────────────────

interface ScreenerRow { symbol: string; name: string; }

async function screenerPage(limit: number, offset: number): Promise<{ rows: ScreenerRow[]; total: number }> {
  const headers = {
    ...HTTP_HEADERS,
    Accept: "application/json",
    Origin: "https://www.nasdaq.com",
    Referer: "https://www.nasdaq.com/",
  };
  const resp = await axios.get<any>(
    `${NASDAQ_SCREENER}&limit=${limit}&offset=${offset}`,
    { headers, timeout: 15000 }
  );
  const rows: ScreenerRow[] = resp.data?.data?.table?.rows ?? [];
  const total: number = parseInt(resp.data?.data?.totalrecords ?? "0", 10);
  return { rows, total };
}

async function fetchAllListedStocks(): Promise<Set<string>> {
  // Первый запрос — получаем первые 5000 и узнаём total
  const page1 = await screenerPage(5000, 0);
  const allRows = [...page1.rows];

  // Если есть ещё — дозабираем второй страницей
  if (page1.total > allRows.length) {
    const page2 = await screenerPage(page1.total - allRows.length, allRows.length);
    allRows.push(...page2.rows);
  }

  const tickers = new Set<string>();
  for (const r of allRows) {
    const sym  = r.symbol?.trim();
    const name = (r.name ?? "").toLowerCase();
    if (!sym) continue;
    if (/[\^./]/.test(sym)) continue; // не стандартная акция
    if (/warrant|preferred|\bunit\b|depositary|note[s]?\b/i.test(name)) continue;
    tickers.add(sym);
  }

  return tickers;
}

// ─── Загрузка секторов из S&P 500 ────────────────────────────────────────────

async function fetchSectorMap(): Promise<Record<string, string>> {
  const resp = await axios.get<string>(SP500_CSV_URL, {
    responseType: "text",
    timeout: 8000,
    headers: HTTP_HEADERS,
  });
  const map: Record<string, string> = {};
  for (const line of resp.data.split("\n").slice(1)) {
    const cols = line.split(",");
    const ticker = cols[0]?.trim().replace(/"/g, "");
    const sector = cols[2]?.trim().replace(/"/g, "");
    if (ticker && sector) map[ticker] = SECTOR_SHORT[sector] ?? sector;
  }
  return map;
}

// ─── Кешированный загрузчик ───────────────────────────────────────────────────

async function loadUniverse(): Promise<UniverseCache> {
  if (_cache) return _cache;

  try {
    if (fs.existsSync(CACHE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8")) as UniverseCache;
      if (Date.now() - raw.ts < CACHE_TTL) {
        _cache = raw;
        return _cache;
      }
    }
  } catch { /* пропускаем */ }

  // Загружаем параллельно
  const [tickers, sectorMap] = await Promise.allSettled([
    fetchAllListedStocks(),
    fetchSectorMap(),
  ]);

  const tickerSet = tickers.status === "fulfilled"
    ? tickers.value
    : new Set<string>(["AAPL","MSFT","NVDA","AMZN","META","GOOGL","TSLA","AVGO"]); // минимальный fallback

  const sectors = sectorMap.status === "fulfilled" ? sectorMap.value : {};

  if (tickers.status === "fulfilled") {
    console.log(`[Universe] NASDAQ trader file: ${tickerSet.size} акций (NYSE+NASDAQ+AMEX)`);
  } else {
    console.warn("[Universe] NASDAQ FTP недоступен, используем fallback");
  }

  _cache = { tickers: [...tickerSet], sectorMap: sectors, ts: Date.now() };

  try {
    fs.writeFileSync(CACHE_PATH, JSON.stringify(_cache));
  } catch { /* пропускаем */ }

  return _cache;
}

// ─── Публичные функции ────────────────────────────────────────────────────────

/** Все листингованные акции США (NYSE + NASDAQ + AMEX), включая новые IPO */
export async function getFuturesUniverse(): Promise<Set<string>> {
  const { tickers } = await loadUniverse();
  return new Set(tickers);
}

/** ticker → короткое название сектора (только для компаний из S&P 500) */
export async function getSectorMap(): Promise<Map<string, string>> {
  const { sectorMap } = await loadUniverse();
  return new Map(Object.entries(sectorMap));
}
