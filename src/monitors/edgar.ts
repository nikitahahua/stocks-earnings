import axios, { AxiosInstance } from "axios";
import { XMLParser } from "fast-xml-parser";
import { EventEmitter } from "events";
import http from "http";
import https from "https";
import {
  EDGAR_FEED_URL,
  EDGAR_6K_FEED_URL,
  EDGAR_POLL_MS,
  EARNINGS_KEYWORDS,
  EDGAR_HTTP_HEADERS,
} from "../config";
import { WatchlistEntry } from "../types";

export interface EdgarHit {
  ticker: string;
  companyName: string;
  filingUrl: string;
  filingIndexUrl: string;
  publishedAt: Date;
}

// processEntities: false — SEC фид иногда превышает лимит 1000 entity refs
const parser = new XMLParser({ ignoreAttributes: false, processEntities: false });

// keep-alive агент — переиспользуем TCP соединение, не тратим время на handshake
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 4 });
const httpAgent = new http.Agent({ keepAlive: true });

function buildClient(): AxiosInstance {
  return axios.create({
    httpsAgent,
    httpAgent,
    timeout: 5000,
    headers: EDGAR_HTTP_HEADERS,
  });
}

function isEarningsRelated(title: string, summary: string): boolean {
  const text = (title + " " + summary).toLowerCase();
  return EARNINGS_KEYWORDS.some((kw) => text.includes(kw));
}

// Из URL вида /cgi-bin/browse-edgar?action=getcompany&CIK=0000320193&...
// достаём CIK и смотрим в watchlist
function extractCik(id: string): string {
  const m = id.match(/CIK=(\d+)/i) ?? id.match(/\/(\d{10})\//);
  return m ? m[1].replace(/^0+/, "") : "";
}

export class EdgarMonitor extends EventEmitter {
  private client: AxiosInstance;
  private seenIds = new Set<string>();
  private watchlist: Map<string, WatchlistEntry> = new Map();
  // Обратный индекс: нормализованный CIK → ticker
  private cikToTicker: Map<string, string> = new Map();
  private feedTimers = new Map<string, NodeJS.Timeout>();

  constructor() {
    super();
    this.client = buildClient();
  }

  updateWatchlist(watchlist: Map<string, WatchlistEntry>): void {
    this.watchlist = watchlist;
    // Перестраиваем CIK-индекс при каждом обновлении watchlist
    // CIK для каждого тикера мы получим отдельным запросом к EDGAR
    this.cikToTicker.clear();
  }

  getCik(ticker: string): string | undefined {
    for (const [cik, t] of this.cikToTicker) {
      if (t === ticker) return cik;
    }
    return undefined;
  }

  setCik(ticker: string, cik: string): void {
    this.cikToTicker.set(cik, ticker);
  }

  // Разрешаем тикер → CIK через EDGAR company search
  // Запросы идут батчами по 5 параллельно, чтобы не получить бан от SEC
  async resolveCiks(): Promise<void> {
    const pending = Array.from(this.watchlist.keys()).filter(
      (t) => !this.cikToTicker.has(t)
    );

    for (let i = 0; i < pending.length; i += 5) {
      const batch = pending.slice(i, i + 5);
      await Promise.allSettled(batch.map((ticker) => this.resolveSingleCik(ticker)));
    }
  }

  private async resolveSingleCik(ticker: string): Promise<void> {
    try {
      // type= без значения — ищем любой filing (8-K, 6-K, 20-F...)
      // Критично для иностранных эмитентов (BZ/KANZHUN) у которых нет 8-K
      const res = await this.client.get<string>(
        `https://www.sec.gov/cgi-bin/browse-edgar?company=&CIK=${ticker}&type=&dateb=&owner=include&count=1&search_text=&action=getcompany&output=atom`,
        { timeout: 5000, responseType: "text" }
      );
      const xml = parser.parse(res.data) as Record<string, unknown>;
      const feed = xml["feed"] as Record<string, unknown> | undefined;
      const entries = feed?.["entry"];
      const first = Array.isArray(entries) ? entries[0] : entries;
      if (first) {
        const companyInfo = (first as Record<string, unknown>)["company-info"] as Record<string, unknown> | undefined;
        const cik = String((companyInfo?.["cik"] ?? "") as string | number).replace(/^0+/, "");
        if (cik) this.cikToTicker.set(cik, ticker);
      }
    } catch {
      // Тихо — попробуем позже
    }
  }

  start(): void {
    // Запускаем оба фида параллельно: 8-K (US) и 6-K (иностранные эмитенты)
    this.pollFeed(EDGAR_FEED_URL);
    this.pollFeed(EDGAR_6K_FEED_URL);
  }

  private pollFeed(feedUrl: string): void {
    const poll = async () => {
      try {
        const res = await this.client.get<string>(feedUrl);
        const xml = parser.parse(res.data) as Record<string, unknown>;
        const feed = xml["feed"] as Record<string, unknown> | undefined;
        const entries = feed?.["entry"];
        const list: unknown[] = Array.isArray(entries)
          ? entries
          : entries
          ? [entries]
          : [];

        for (const raw of list) {
          const entry = raw as Record<string, unknown>;
          const id = String(entry["id"] ?? "");
          if (this.seenIds.has(id)) continue;

          const title = String(entry["title"] ?? "");
          const summary = String(entry["summary"] ?? "");
          const updated = String(entry["updated"] ?? "");

          // Не earnings — помечаем как виденный, пропускаем навсегда
          if (!isEarningsRelated(title, summary)) {
            this.seenIds.add(id);
            continue;
          }

          // Получаем CIK из id
          const cik = extractCik(id);
          const ticker = this.cikToTicker.get(cik);

          // CIK ещё не разрезолвлен — НЕ добавляем в seenIds,
          // чтобы следующий poll попробовал снова
          if (!ticker) continue;

          // Нашли совпадение — помечаем и эмитим
          this.seenIds.add(id);

          const links = entry["link"];
          const linkArr = Array.isArray(links) ? links : [links];
          const href =
            (linkArr[0] as Record<string, unknown>)?.["@_href"] ?? "";

          this.emit("hit", {
            ticker,
            companyName: this.watchlist.get(ticker)?.company ?? ticker,
            filingUrl: String(href),
            filingIndexUrl: String(href),
            publishedAt: new Date(updated),
          } satisfies EdgarHit);
        }
      } catch {
        // Сетевые ошибки — просто пробуем на следующей итерации
      }

      this.feedTimers.set(feedUrl, setTimeout(poll, EDGAR_POLL_MS));
    };

    void poll();
  }

  stop(): void {
    for (const t of this.feedTimers.values()) clearTimeout(t);
    this.feedTimers.clear();
  }
}
