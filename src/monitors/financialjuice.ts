/**
 * FinancialJuice RSS Monitor
 *
 * FinancialJuice публикует структурированные заголовки вида:
 *   "Applied Materials Q2 EPS $2.86 vs $2.68 estimate"
 *   "Applied Materials Q2 Revenue $7.91B vs $7.67B estimate"
 *   "Applied Materials Q2 EPS beats estimates"
 *
 * Это значительно проще парсить чем полный пресс-релиз, и данные уже содержат
 * actual vs estimate — не нужен отдельный запрос к Yahoo Finance.
 *
 * RSS обновляется в реальном времени, бесплатно, без регистрации.
 */

import RssParser from "rss-parser";
import { EventEmitter } from "events";
import https from "https";
import { RSS_POLL_MS, HTTP_HEADERS } from "../config";
import { WatchlistEntry } from "../types";
import { TickerMatcher } from "../tickerMatcher";

export const FJ_FEED_URL = "https://www.financialjuice.com/feed.ashx?xy=rss";

export interface FjEarningsHit {
  ticker: string;
  company: string;
  quarter: string | null;
  metric: "eps" | "revenue" | "beat" | "miss" | "general";
  actual: number | null;
  estimate: number | null;
  isBeat: boolean | null;          // true = beat, false = miss, null = unknown
  headline: string;
  publishedAt: Date;
  url: string;
}

// ─── Вспомогательные функции ──────────────────────────────────────────────────

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 4 });

const rssParser = new RssParser({
  timeout: 4000,
  headers: HTTP_HEADERS,
  requestOptions: { agent: httpsAgent },
});

function parseMoney(value: string, unit: string): number {
  const num = parseFloat(value.replace(/,/g, ""));
  const u = unit.toLowerCase();
  if (u === "b" || u === "billion") return num * 1e9;
  if (u === "m" || u === "million") return num * 1e6;
  if (u === "t" || u === "trillion") return num * 1e12;
  return num;
}

// Квартал: "Q2", "Q3 2026", "second quarter", "2Q"
const QUARTER_RE =
  /\b(q[1-4]|[1-4]q)\s*(?:fy)?\s*(\d{4})?\b|(?:first|second|third|fourth)\s+quarter\s*(?:of\s+)?(\d{4})?/i;

function extractQuarter(text: string): string | null {
  const m = text.match(QUARTER_RE);
  if (!m) return null;
  let q = (m[1] ?? "").toUpperCase().replace(/^([1-4])Q$/, "Q$1");
  if (!q) {
    const words: Record<string, string> = { first: "Q1", second: "Q2", third: "Q3", fourth: "Q4" };
    for (const [w, v] of Object.entries(words)) {
      if (text.toLowerCase().includes(w + " quarter")) { q = v; break; }
    }
  }
  const year = m[2] ?? m[3] ?? "";
  return year ? `${q} ${year}` : q || null;
}

// ─── Парсер структурированного FJ-заголовка ───────────────────────────────────

// Паттерн: "$2.86" или "$7.91B" или "7.91 billion"
const MONEY_RE = /\$\s*([\d,]+\.?\d*)\s*(b(?:illion)?|m(?:illion)?|t(?:rillion)?)?/gi;

function extractAllNumbers(text: string): number[] {
  const nums: number[] = [];
  let m: RegExpExecArray | null;
  MONEY_RE.lastIndex = 0;
  while ((m = MONEY_RE.exec(text)) !== null) {
    nums.push(parseMoney(m[1], m[2] ?? ""));
  }
  return nums;
}

function detectMetric(text: string): FjEarningsHit["metric"] {
  const t = text.toLowerCase();
  // beat/miss проверяем первыми — они могут содержать "eps" или "revenue" в том же заголовке
  if ((t.includes("beats") || t.includes("beat ")) && !t.includes(" vs ")) return "beat";
  if ((t.includes("misses") || t.includes("miss ")) && !t.includes(" vs ")) return "miss";
  if (t.includes("revenue") || t.includes("net sales")) return "revenue";
  if (t.includes("eps") || t.includes("earnings per share") || t.includes("per share")) return "eps";
  if (t.includes("beats") || t.includes("beat ")) return "beat";
  if (t.includes("misses") || t.includes("miss ")) return "miss";
  return "general";
}

function detectBeatMiss(text: string): boolean | null {
  const t = text.toLowerCase();
  if (t.includes("beats") || t.includes("beat estimate") || t.includes("above estimate") || t.includes("tops estimate")) return true;
  if (t.includes("misses") || t.includes("miss estimate") || t.includes("below estimate") || t.includes("falls short")) return false;
  return null;
}

export function parseHeadline(headline: string): {
  metric: FjEarningsHit["metric"];
  actual: number | null;
  estimate: number | null;
  isBeat: boolean | null;
  quarter: string | null;
} {
  const metric = detectMetric(headline);
  const isBeat = detectBeatMiss(headline);
  const quarter = extractQuarter(headline);
  const nums = extractAllNumbers(headline);

  // Формат "X vs Y estimate" — первое число = actual, второе = estimate
  let actual: number | null = null;
  let estimate: number | null = null;

  const vsMatch = headline.match(
    /\$\s*([\d,]+\.?\d*)\s*(b(?:illion)?|m(?:illion)?|t(?:rillion)?)?\s+vs\.?\s+\$?\s*([\d,]+\.?\d*)\s*(b(?:illion)?|m(?:illion)?|t(?:rillion)?)?/i
  );
  if (vsMatch) {
    actual = parseMoney(vsMatch[1], vsMatch[2] ?? "");
    estimate = parseMoney(vsMatch[3], vsMatch[4] ?? nums[1] ? "" : "");

    // Если estimate выглядит намного меньше actual, возможно unit не указан явно
    if (estimate < actual / 10 && actual > 1e6) {
      // Подбираем unit как у actual
      const unitActual = vsMatch[2]?.toLowerCase() ?? "";
      if (unitActual === "b" || unitActual === "billion") estimate *= 1e9;
      else if (unitActual === "m" || unitActual === "million") estimate *= 1e6;
    }
  } else if (nums.length >= 2) {
    actual = nums[0];
    estimate = nums[1];
  } else if (nums.length === 1) {
    actual = nums[0];
  }

  // Для EPS: если числа > 1000, это скорее всего revenue в млн, не EPS
  if (metric === "eps" && actual !== null && actual > 1000) {
    actual = null; estimate = null;
  }

  return { metric, actual, estimate, isBeat, quarter };
}


function isEarningsHeadline(text: string): boolean {
  const t = text.toLowerCase();
  const hasMetric =
    t.includes("eps") || t.includes("revenue") || t.includes("earnings per share") ||
    t.includes("beats estimate") || t.includes("misses estimate") || t.includes("net sales");
  if (!hasMetric) return false;

  const hasQuarter =
    t.includes("q1") || t.includes("q2") || t.includes("q3") || t.includes("q4") ||
    t.includes("1q") || t.includes("2q") || t.includes("3q") || t.includes("4q") ||
    t.includes("quarter") || t.includes("fy2") || t.includes("fiscal");

  // FJ metric-only lines: "HD Adj EPS $3.43, est. $3.42" — no quarter keyword
  const hasEstimate = t.includes(" est.") || t.includes(",est.") || t.includes("estimate") || t.includes(" vs ");

  return hasQuarter || hasEstimate;
}

// ─── Монитор ─────────────────────────────────────────────────────────────────

export class FinancialJuiceMonitor extends EventEmitter {
  private seenGuids = new Set<string>();
  private watchlist: Map<string, WatchlistEntry> = new Map();
  private matcher = new TickerMatcher();
  private timer: NodeJS.Timeout | null = null;

  updateWatchlist(w: Map<string, WatchlistEntry>): void {
    this.watchlist = w;
    this.matcher.update(w);
  }

  start(): void {
    const poll = async () => {
      try {
        const feed = await rssParser.parseURL(FJ_FEED_URL);

        for (const item of feed.items) {
          const guid = item.guid ?? item.link ?? item.title ?? "";
          if (this.seenGuids.has(guid)) continue;
          this.seenGuids.add(guid);

          const headline = item.title ?? "";
          if (!isEarningsHeadline(headline)) continue;

          const ticker = this.matcher.match(headline);
          if (!ticker) continue;

          const entry = this.watchlist.get(ticker)!;
          const parsed = parseHeadline(headline);

          const hit: FjEarningsHit = {
            ticker,
            company: entry.company,
            headline,
            publishedAt: new Date(item.pubDate ?? Date.now()),
            url: item.link ?? FJ_FEED_URL,
            ...parsed,
          };

          this.emit("hit", hit);
        }
      } catch {
        // Сеть — пробуем на следующей итерации
      }

      this.timer = setTimeout(poll, RSS_POLL_MS);
    };

    void poll();
    console.log(`[FJ] FinancialJuice monitor запущен (${RSS_POLL_MS}ms polling)`);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
