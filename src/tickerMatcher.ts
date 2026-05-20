import { WatchlistEntry } from "./types";

// Корпоративные суффиксы которые не несут смысла в поиске
const CORP_SUFFIXES = new Set([
  "inc", "corp", "corporation", "ltd", "limited", "holdings", "holding",
  "group", "co", "llc", "plc", "sa", "ag", "nv", "bv", "se",
]);

// "Analog Devices, Inc." → "analog devices"
// "NVIDIA Corporation"   → "nvidia"
function buildNamePrefix(company: string): string {
  const words = company
    .split(" ")
    .map(w => w.replace(/[^a-zA-Z0-9&]/g, ""))  // убираем запятые, точки, скобки
    .filter(w => w.length > 0 && !CORP_SUFFIXES.has(w.toLowerCase()));
  return words.slice(0, 2).join(" ").toLowerCase();
}

interface CachedEntry {
  ticker: string;
  dollarRe: RegExp;      // $TICKER — FJ, Alpaca, Bloomberg, X (все тикеры включая A, S)
  wordRe: RegExp | null; // \bTICKER\b — только тикеры > 1 символа (A, S дают ложные срабатывания)
  namePrefix: string;    // первые значимые слова названия без корп. суффиксов, lower-case
}

// Экранируем спецсимволы в тикере (BRK.B, BRK/B и т.д.)
function escapeForRegex(ticker: string): string {
  return ticker.replace(/[.[\](){}*+?^$|\\]/g, "\\$&").replace(/\//g, "\\/");
}

/**
 * Кеширует regex-паттерны при обновлении watchlist.
 * Порядок приоритетов: $TICKER > \bTICKER\b > company name prefix
 *
 * $TICKER покрывает FJ ("$HD Adj EPS"), Alpaca/Benzinga ("$NVDA beats"),
 * X/Twitter стиль и Bloomberg терминал. Работает для любой длины тикера.
 */
export class TickerMatcher {
  private cache: CachedEntry[] = [];

  update(watchlist: Map<string, WatchlistEntry>): void {
    this.cache = Array.from(watchlist.entries()).map(([ticker, entry]) => {
      const escaped = escapeForRegex(ticker);
      return {
        ticker,
        dollarRe: new RegExp(`\\$${escaped}\\b`, "i"),
        wordRe:   ticker.length > 1 ? new RegExp(`\\b${escaped}\\b`, "i") : null,
        namePrefix: buildNamePrefix(entry.company),
      };
    });
  }

  match(text: string): string | null {
    const lower = text.toLowerCase();
    for (const { ticker, dollarRe, wordRe, namePrefix } of this.cache) {
      if (dollarRe.test(text))                        return ticker; // $HD, $NVDA, $A
      if (wordRe !== null && wordRe.test(text))       return ticker; // HD, NVDA (без $)
      if (lower.includes(namePrefix))                 return ticker; // "Home Depot Q1..."
    }
    return null;
  }
}
