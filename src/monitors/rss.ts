import axios, { AxiosInstance } from "axios";
import RssParser from "rss-parser";
import { EventEmitter } from "events";
import http from "http";
import https from "https";
import { RSS_FEEDS, RSS_POLL_MS, EARNINGS_KEYWORDS, HTTP_HEADERS } from "../config";
import { WatchlistEntry, RssFeedItem } from "../types";
import { TickerMatcher } from "../tickerMatcher";

export interface RssHit {
  ticker: string;
  companyName: string;
  title: string;
  link: string;
  pubDate: Date;
  source: string;
  snippet: string;
}

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8 });
const httpAgent = new http.Agent({ keepAlive: true });

const rssParser = new RssParser({
  timeout: 5000,
  headers: HTTP_HEADERS,
  requestOptions: { agent: httpsAgent },
});

function buildClient(): AxiosInstance {
  return axios.create({
    httpsAgent,
    httpAgent,
    timeout: 5000,
    headers: HTTP_HEADERS,
  });
}

function isEarningsRelated(text: string): boolean {
  const lower = text.toLowerCase();
  return EARNINGS_KEYWORDS.some((kw) => lower.includes(kw));
}

export class RssMonitor extends EventEmitter {
  private client: AxiosInstance;
  private seenGuids = new Set<string>();
  private watchlist: Map<string, WatchlistEntry> = new Map();
  private matcher = new TickerMatcher();
  // Один таймер на фид — не растёт со временем
  private feedTimers = new Map<string, NodeJS.Timeout>();

  constructor() {
    super();
    this.client = buildClient();
  }

  updateWatchlist(watchlist: Map<string, WatchlistEntry>): void {
    this.watchlist = watchlist;
    this.matcher.update(watchlist);
  }

  start(): void {
    for (const [sourceName, feedUrl] of Object.entries(RSS_FEEDS)) {
      this.pollFeed(sourceName, feedUrl);
    }
  }

  private pollFeed(sourceName: string, feedUrl: string): void {
    const poll = async () => {
      try {
        const feed = await rssParser.parseURL(feedUrl);

        for (const item of feed.items as RssFeedItem[]) {
          const guid = item.guid ?? item.link ?? "";
          if (this.seenGuids.has(guid)) continue;
          this.seenGuids.add(guid);

          const text = `${item.title ?? ""} ${item.contentSnippet ?? ""} ${item.content ?? ""}`;

          if (!isEarningsRelated(text)) continue;

          const ticker = this.matcher.match(text);
          if (!ticker) continue;

          const entry = this.watchlist.get(ticker)!;

          this.emit("hit", {
            ticker,
            companyName: entry.company,
            title: item.title ?? "",
            link: item.link ?? "",
            pubDate: new Date(item.pubDate ?? Date.now()),
            source: sourceName,
            snippet: (item.contentSnippet ?? "").slice(0, 500),
          } satisfies RssHit);
        }
      } catch {
        // Сеть недоступна — пробуем на следующей итерации
      }

      this.feedTimers.set(sourceName, setTimeout(poll, RSS_POLL_MS));
    };

    void poll();
  }

  stop(): void {
    for (const t of this.feedTimers.values()) clearTimeout(t);
    this.feedTimers.clear();
  }
}
