import axios, { AxiosInstance } from "axios";
import RssParser from "rss-parser";
import { XMLParser } from "fast-xml-parser";
import { EventEmitter } from "events";
import https from "https";
import http from "http";
import {
  CATALYST_RSS_FEEDS,
  EDGAR_FORM4_URL,
  CATALYST_KEYWORDS,
  RSS_POLL_MS,
  EDGAR_POLL_MS,
  HTTP_HEADERS,
} from "../config";
import { WatchlistEntry, CatalystReport, CatalystType, RssFeedItem } from "../types";
import { TickerMatcher } from "../tickerMatcher";

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8 });
const httpAgent = new http.Agent({ keepAlive: true });
const xmlParser = new XMLParser({ ignoreAttributes: false });

const rssParser = new RssParser({
  timeout: 5000,
  headers: HTTP_HEADERS,
  requestOptions: { agent: httpsAgent },
});

function buildClient(): AxiosInstance {
  return axios.create({ httpsAgent, httpAgent, timeout: 5000, headers: HTTP_HEADERS });
}

// ─── Определение типа катализатора по тексту ─────────────────────────────────

function detectCatalystType(text: string): CatalystType | null {
  const t = text.toLowerCase();

  // Пропускаем earnings — они обрабатываются отдельным монитором
  if (
    t.includes("quarterly results") ||
    t.includes("financial results") ||
    t.includes("earnings per share") ||
    (t.includes("earnings") && (t.includes("q1") || t.includes("q2") || t.includes("q3") || t.includes("q4")))
  ) {
    return null;
  }

  if (t.includes("insider buy") || (t.includes("form 4") && t.includes("purchas"))) return "insider_buy";
  if (t.includes("insider sell") || (t.includes("form 4") && t.includes("sold"))) return "insider_sell";

  if (t.includes("upgrades") || t.includes("upgraded") || t.includes("raised to buy") || t.includes("raised to outperform")) return "analyst_upgrade";
  if (t.includes("downgrades") || t.includes("downgraded") || t.includes("cut to sell") || t.includes("reduced to underperform")) return "analyst_downgrade";
  if (t.includes("initiates") || t.includes("initiated") || t.includes("initiating coverage")) return "analyst_initiation";
  if (t.includes("price target") || t.includes("raises target") || t.includes("lowers target") || t.includes("pt raised") || t.includes("pt lowered")) return "price_target_change";

  if (t.includes("awarded contract") || t.includes("wins contract") || t.includes("secures contract") || t.includes("defense contract") || t.includes("pentagon")) return "government_contract";
  if (t.includes("partnership") || t.includes("billion deal") || t.includes("million deal") || t.includes("agreement with")) return "partnership";

  // Общий catalyst keyword — проверяем что хоть что-то есть
  if (CATALYST_KEYWORDS.some((kw) => t.includes(kw))) return "general";

  return null;
}


// ─── RSS монитор каталитических событий ──────────────────────────────────────

export class CatalystMonitor extends EventEmitter {
  private client: AxiosInstance;
  private seenGuids = new Set<string>();
  private seenForm4Ids = new Set<string>();
  private watchlist: Map<string, WatchlistEntry> = new Map();
  private matcher = new TickerMatcher();
  private rssTimers = new Map<string, NodeJS.Timeout>();
  private form4Timer: NodeJS.Timeout | null = null;

  constructor() {
    super();
    this.client = buildClient();
  }

  updateWatchlist(watchlist: Map<string, WatchlistEntry>): void {
    this.watchlist = watchlist;
    this.matcher.update(watchlist);
  }

  start(): void {
    // Запускаем RSS для каждого catalyst-фида
    for (const [sourceName, feedUrl] of Object.entries(CATALYST_RSS_FEEDS)) {
      this.pollRss(sourceName, feedUrl);
    }
    // Form 4 инсайдеры через EDGAR
    this.pollForm4();
  }

  // ── Опрос RSS фидов ────────────────────────────────────────────────────────
  private pollRss(sourceName: string, feedUrl: string): void {
    const poll = async () => {
      try {
        const feed = await rssParser.parseURL(feedUrl);

        for (const item of feed.items as RssFeedItem[]) {
          const guid = item.guid ?? item.link ?? "";
          if (this.seenGuids.has(guid)) continue;
          this.seenGuids.add(guid);

          const text = `${item.title ?? ""} ${item.contentSnippet ?? ""} ${item.content ?? ""}`;
          const catalystType = detectCatalystType(text);
          if (!catalystType) continue;

          const ticker = this.matcher.match(text);
          if (!ticker) continue;

          const entry = this.watchlist.get(ticker)!;
          const snippet = (item.contentSnippet ?? item.title ?? "").slice(0, 400);

          const report: CatalystReport = {
            ticker,
            company: entry.company,
            catalystType,
            headline: item.title ?? "",
            detail: snippet,
            source: sourceName,
            publishedAt: new Date(item.pubDate ?? Date.now()),
            url: item.link ?? "",
          };

          this.emit("catalyst", report);
        }
      } catch {
        // Сеть — пробуем на следующей итерации
      }

      this.rssTimers.set(sourceName, setTimeout(poll, RSS_POLL_MS));
    };

    void poll();
  }

  // ── Опрос EDGAR Form 4 (инсайдерские сделки) ──────────────────────────────
  private pollForm4(): void {
    const poll = async () => {
      try {
        const res = await this.client.get<string>(EDGAR_FORM4_URL, { responseType: "text" });
        const xml = xmlParser.parse(res.data) as Record<string, unknown>;
        const feed = xml["feed"] as Record<string, unknown> | undefined;
        const entries = feed?.["entry"];
        const list: unknown[] = Array.isArray(entries) ? entries : entries ? [entries] : [];

        for (const raw of list) {
          const entry = raw as Record<string, unknown>;
          const id = String(entry["id"] ?? "");
          if (this.seenForm4Ids.has(id)) continue;
          this.seenForm4Ids.add(id);

          const title = String(entry["title"] ?? "");
          const summary = String(entry["summary"] ?? "");
          const updated = String(entry["updated"] ?? "");
          const text = `${title} ${summary}`;

          // Form 4: title обычно "4 - CompanyName (ticker) (0000123456)"
          // Определяем тип сделки по summary
          const catalystType = detectCatalystType(text) ??
            (summary.toLowerCase().includes("purchase") ? "insider_buy" :
             summary.toLowerCase().includes("sale") ? "insider_sell" : null);

          if (!catalystType) continue;

          const ticker = this.matcher.match(text);
          if (!ticker) continue;

          const entry2 = this.watchlist.get(ticker)!;
          const links = entry["link"];
          const linkArr = Array.isArray(links) ? links : [links];
          const href = String((linkArr[0] as Record<string, unknown>)?.["@_href"] ?? "");

          const report: CatalystReport = {
            ticker,
            company: entry2.company,
            catalystType,
            headline: title,
            detail: summary.slice(0, 400),
            source: "edgar_form4",
            publishedAt: new Date(updated),
            url: href,
          };

          this.emit("catalyst", report);
        }
      } catch {
        // Тихо — пробуем на следующей итерации
      }

      this.form4Timer = setTimeout(poll, EDGAR_POLL_MS);
    };

    void poll();
  }

  stop(): void {
    for (const t of this.rssTimers.values()) clearTimeout(t);
    if (this.form4Timer) clearTimeout(this.form4Timer);
    this.rssTimers.clear();
  }
}
