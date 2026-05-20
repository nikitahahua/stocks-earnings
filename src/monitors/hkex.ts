import axios, { AxiosInstance } from "axios";
import * as cheerio from "cheerio";
import https from "https";
import http from "http";
import { EventEmitter } from "events";
import {
  HKEX_SEARCH_URL,
  HKEX_BASE_URL,
  HKEX_POLL_MS,
  HK_WATCHLIST,
  HTTP_HEADERS,
} from "../config";
import { HkexHit } from "../types";

const HK_EARNINGS_KEYWORDS = [
  "results announcement",
  "interim results",
  "annual results",
  "quarterly results",
  "profit warning",
  "financial results",
  "earnings",
  "turnover",
];

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 4 });
const httpAgent = new http.Agent({ keepAlive: true });

function buildClient(): AxiosInstance {
  return axios.create({
    httpsAgent,
    httpAgent,
    timeout: 5000,
    headers: {
      ...HTTP_HEADERS,
      Accept: "text/html,application/xhtml+xml,*/*",
      Referer: "https://www1.hkexnews.hk/",
    },
  });
}

// HKEX использует формат YYYYMMDD в параметрах поиска
function dateStr(d: Date): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function isEarningsTitle(title: string): boolean {
  const lower = title.toLowerCase();
  return HK_EARNINGS_KEYWORDS.some((kw) => lower.includes(kw));
}

function resolveUrl(href: string): string {
  if (href.startsWith("http")) return href;
  return `${HKEX_BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
}

export class HkexMonitor extends EventEmitter {
  private client: AxiosInstance;
  private seenIds = new Set<string>();
  private initializedCodes = new Set<string>();
  private stockTimers = new Map<string, NodeJS.Timeout>();

  constructor() {
    super();
    this.client = buildClient();
  }

  start(): void {
    for (const [code, info] of Object.entries(HK_WATCHLIST)) {
      this.pollStock(code, info.ticker, info.company);
    }
  }

  private pollStock(code: string, ticker: string, company: string): void {
    const poll = async () => {
      try {
        const today = dateStr(new Date());
        // Ищем за последние 7 дней чтобы не пропустить при запуске
        const weekAgo = dateStr(new Date(Date.now() - 7 * 24 * 3600_000));

        // t1code=03 = Financial Statements/ESG Information (включает Results Announcements)
        const url =
          `${HKEX_SEARCH_URL}?lang=en&category=0&market=HKEX&searchtype=1` +
          `&t1code=03&t2Gcode=-2&t2code=-2&stockId=${code}` +
          `&from=${weekAgo}&to=${today}&MB-Daterange=0&title=`;

        const res = await this.client.get<string>(url, {
          responseType: "text",
        });
        const $ = cheerio.load(res.data);

        const isFirst = !this.initializedCodes.has(code);
        const newHits: HkexHit[] = [];

        // HKEX выдаёт результаты в таблице — парсим все ссылки на документы
        $("table tr").each((_, row) => {
          const link = $(row).find("a[href]").first();
          const href = link.attr("href") ?? "";
          if (!href || href === "#") return;

          const title =
            link.text().trim() ||
            $(row).find("td").eq(1).text().trim();

          if (!title) return;
          if (!isEarningsTitle(title)) return;

          const id = `${code}:${href}`;
          if (this.seenIds.has(id)) return;
          this.seenIds.add(id);

          if (isFirst) return; // Первый прогон — только инициализируем seenIds

          newHits.push({
            stockCode: code,
            ticker,
            companyName: company,
            filingUrl: resolveUrl(href),
            title,
            publishedAt: new Date(),
          });
        });

        if (isFirst) {
          this.initializedCodes.add(code);
          console.log(`[HKEX] ${ticker} (${code}) — инициализирован`);
        }

        for (const hit of newHits) {
          this.emit("hit", hit);
        }
      } catch {
        // Сеть или парсинг — пробуем на следующей итерации
      }

      this.stockTimers.set(code, setTimeout(poll, HKEX_POLL_MS));
    };

    void poll();
  }

  stop(): void {
    for (const t of this.stockTimers.values()) clearTimeout(t);
    this.stockTimers.clear();
  }
}
