import dotenv from "dotenv";
import type { WatchlistEntry } from "./types";
dotenv.config();

export const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL ?? "";
export const FMP_API_KEY = process.env.FMP_API_KEY ?? "";

export const EDGAR_POLL_MS = parseInt(process.env.EDGAR_POLL_MS ?? "200", 10);
export const RSS_POLL_MS = parseInt(process.env.RSS_POLL_MS ?? "300", 10);
export const HKEX_POLL_MS = parseInt(process.env.HKEX_POLL_MS ?? "500", 10);
export const CALENDAR_REFRESH_MS = parseInt(
  process.env.CALENDAR_REFRESH_MS ?? "7200000",
  10
);

// HKEX disclosure search endpoint
export const HKEX_SEARCH_URL = "https://www1.hkexnews.hk/search/titlesearch.xhtml";
export const HKEX_BASE_URL = "https://www1.hkexnews.hk";

// HK watchlist: stock code → { ticker (отображаемый), company }
// Добавляй сюда HK-listed компании вручную
export const HK_WATCHLIST: Record<string, { ticker: string; company: string }> = {
  "2020": { ticker: "ANTA",   company: "ANTA Sports Products Ltd" },
  "0700": { ticker: "TENCENT", company: "Tencent Holdings Ltd" },
  "9988": { ticker: "BABA",   company: "Alibaba Group Holding Ltd" },
  "3690": { ticker: "MEITUAN", company: "Meituan" },
  "1810": { ticker: "XIAOMI", company: "Xiaomi Corp" },
};

// SEC EDGAR atom feed — 8-K (US companies)
export const EDGAR_FEED_URL =
  "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&dateb=&owner=include&count=100&search_text=&output=atom";

// SEC EDGAR atom feed — 6-K (иностранные эмитенты: KANZHUN/BZ, китайские ADR и др.)
export const EDGAR_6K_FEED_URL =
  "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=6-K&dateb=&owner=include&count=100&search_text=&output=atom";

// Тикеры которые всегда в watchlist, независимо от Yahoo Finance calendar
// Обновлять вручную перед важными днями отчётности
export const PRIORITY_WATCHLIST: WatchlistEntry[] = [
  // 20 мая
  { ticker: "NVDA", company: "NVIDIA Corporation",              reportTime: "AMC", epsEstimate: 1.77, revenueEstimate: 78_800_000_000 },
  { ticker: "ADI",  company: "Analog Devices, Inc.",            reportTime: "BMO", epsEstimate: 2.89, revenueEstimate: null },
  { ticker: "BZ",   company: "KANZHUN LIMITED",                 reportTime: "BMO", epsEstimate: 0.19, revenueEstimate: null },
  // 21 мая
  { ticker: "BULL", company: "Webull Corporation",              reportTime: "AMC", epsEstimate: 0.02, revenueEstimate: null },
  { ticker: "WMT",  company: "Walmart Inc.",                    reportTime: "BMO", epsEstimate: 0.65, revenueEstimate: null },
  // 26 мая
  { ticker: "SKY",  company: "Champion Homes, Inc.",            reportTime: "BMO", epsEstimate: 0.63, revenueEstimate: null },
  // 27 мая
  { ticker: "MRVL", company: "Marvell Technology, Inc.",        reportTime: "AMC", epsEstimate: 0.61, revenueEstimate: null },
  { ticker: "SNOW", company: "Snowflake Inc.",                  reportTime: "AMC", epsEstimate: null, revenueEstimate: null },
  { ticker: "HEI",  company: "Heico Corporation",               reportTime: "AMC", epsEstimate: 1.33, revenueEstimate: null },
  { ticker: "A",    company: "Agilent Technologies, Inc.",      reportTime: "AMC", epsEstimate: 1.40, revenueEstimate: null },
  // 28 мая
  { ticker: "COST", company: "Costco Wholesale Corporation",    reportTime: "AMC", epsEstimate: 4.91, revenueEstimate: null },
  { ticker: "DELL", company: "Dell Technologies Inc.",          reportTime: "AMC", epsEstimate: 2.74, revenueEstimate: null },
  { ticker: "MDB",  company: "MongoDB, Inc.",                   reportTime: "AMC", epsEstimate: null, revenueEstimate: null },
  { ticker: "S",    company: "SentinelOne, Inc.",               reportTime: "AMC", epsEstimate: null, revenueEstimate: null },
  // 1 июня
  { ticker: "HPE",  company: "Hewlett Packard Enterprise",      reportTime: "AMC", epsEstimate: 0.44, revenueEstimate: null },
  { ticker: "CRDO", company: "Credo Technology Group Holding",  reportTime: "AMC", epsEstimate: 0.77, revenueEstimate: null },
];

// RSS фиды пресс-релизов (earnings)
export const RSS_FEEDS: Record<string, string> = {
  // businesswire: публичный RSS закрыт (G1/G22 возвращают 0 items стабильно)
  prnewswire: "https://www.prnewswire.com/rss/news-releases-list.rss",
  globenewswire: "https://www.globenewswire.com/RssFeed/country/United%20States",
  // GlobeNewswire — только earnings (keyword filter на стороне GNW)
  globenewswire_earnings: "https://www.globenewswire.com/RssFeed/keyword/earnings",
  // Asia Pacific — подхватывает HK-компании которые публикуют пресс-релизы на англ.
  prnewswire_asia: "https://www.prnewswire.com/rss/news-releases-list.rss?category=AsiaPacific",
  // PR Newswire Financial News (earnings, financial results)
  prnewswire_financial: "https://www.prnewswire.com/rss/news-releases-list.rss?category=FNE",
};

// RSS фиды для каталитических событий (аналитики, контракты)
// benzinga_ratings — мёртвый (HTTP 404, фид удалён Benzinga).
// nasdaq_news — мёртвый (HTTP 404, NASDAQ заменил/убрал RSS).
// Catalysts ловим только через GlobeNewswire — оставлен; для аналитики используется Alpaca (Benzinga API).
export const CATALYST_RSS_FEEDS: Record<string, string> = {
  globenewswire:   "https://www.globenewswire.com/RssFeed/country/United%20States",
};

// SEC EDGAR Form 4 atom feed — инсайдерские сделки
export const EDGAR_FORM4_URL =
  "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=4&dateb=&owner=include&count=40&search_text=&output=atom";

// Слова, по которым определяем что 8-K или пресс-релиз — отчёт о доходах
export const EARNINGS_KEYWORDS = [
  "earnings",
  "quarterly results",
  "financial results",
  "fourth quarter",
  "third quarter",
  "second quarter",
  "first quarter",
  "q1 ",
  "q2 ",
  "q3 ",
  "q4 ",
  "fiscal year",
  "revenue",
  "net income",
  "eps",
  "per share",
];

// Слова для каталитических событий (аналитики, контракты, партнёрства)
export const CATALYST_KEYWORDS = [
  // аналитики
  "upgrades", "downgrades", "upgraded", "downgraded",
  "price target", "raises target", "lowers target", "initiates",
  "outperform", "overweight", "underperform", "buy rating", "sell rating",
  // контракты и сделки
  "awarded contract", "wins contract", "secures contract", "defense contract",
  "partnership", "agreement", "deal worth", "billion deal", "million deal",
  // инсайдеры / политики
  "insider buy", "insider sell", "form 4", "congress", "senator", "representative",
];

// HTTP заголовки для RSS/пресс-релизов — браузерный UA чтобы не получить бан от CDN/Cloudflare
export const HTTP_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "application/xml,application/rss+xml,text/html,*/*",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
};

// SEC EDGAR требует User-Agent с именем приложения и email контактом (не браузерный UA)
// https://www.sec.gov/os/accessing-edgar-data
export const EDGAR_HTTP_HEADERS = {
  "User-Agent": process.env["EDGAR_USER_AGENT"] ?? "EarningsParser 2gagua121@gmail.com",
  Accept: "application/atom+xml,application/xml,text/html,*/*",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  "Accept-Encoding": "gzip, deflate",
};
