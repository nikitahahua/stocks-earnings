import WebSocket from "ws";
import { EventEmitter } from "events";
import { WatchlistEntry } from "../types";
import { TickerMatcher } from "../tickerMatcher";
import { EARNINGS_KEYWORDS } from "../config";

export interface AlpacaHit {
  ticker: string;
  companyName: string;
  headline: string;
  url: string;
  publishedAt: Date;
}

export class AlpacaMonitor extends EventEmitter {
  private ws: WebSocket | null = null;
  private matcher = new TickerMatcher();
  private watchlist: Map<string, WatchlistEntry> = new Map();
  private seenIds = new Set<string>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  private readonly keyId     = process.env.ALPACA_KEY_ID ?? "";
  private readonly secretKey = process.env.ALPACA_SECRET_KEY ?? "";
  private readonly wsUrl     = "wss://stream.data.alpaca.markets/v1beta1/news";

  updateWatchlist(wl: Map<string, WatchlistEntry>): void {
    this.watchlist = wl;
    this.matcher.update(wl);
    this.subscribe();
  }

  start(): void {
    if (!this.keyId || !this.secretKey) {
      console.warn("[Alpaca] ALPACA_KEY_ID / ALPACA_SECRET_KEY не заданы — монитор выключен");
      return;
    }
    this.connect();
  }

  private connect(): void {
    if (this.stopped) return;

    this.ws = new WebSocket(this.wsUrl);

    this.ws.on("open", () => {
      console.log("[Alpaca] WebSocket подключён");
      this.send({ action: "auth", key: this.keyId, secret: this.secretKey });
    });

    this.ws.on("message", (data: Buffer) => {
      try {
        const msgs = JSON.parse(data.toString()) as Array<Record<string, unknown>>;
        for (const msg of msgs) this.handleMessage(msg);
      } catch { /* ignore malformed */ }
    });

    this.ws.on("close", () => {
      if (!this.stopped) {
        console.warn("[Alpaca] WebSocket закрыт — переподключение через 5s");
        this.reconnectTimer = setTimeout(() => this.connect(), 5000);
      }
    });

    this.ws.on("error", (err: Error) => {
      console.error("[Alpaca] Ошибка WebSocket:", err.message);
    });
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const T = msg["T"] as string | undefined;

    if (T === "success" && msg["msg"] === "authenticated") {
      console.log("[Alpaca] Авторизован ✅");
      this.subscribe();
      return;
    }

    if (T === "error") {
      console.error(`[Alpaca] Ошибка авторизации: ${String(msg["msg"] ?? "")}`);
      return;
    }

    if (T !== "n") return; // только news articles

    const id        = String(msg["id"]         ?? "");
    const headline  = String(msg["headline"]   ?? "");
    const url       = String(msg["url"]        ?? "");
    const createdAt = new Date(String(msg["created_at"] ?? ""));
    const symbols   = (msg["symbols"] as string[] | undefined) ?? [];

    if (this.seenIds.has(id)) return;
    this.seenIds.add(id);

    // Фильтруем по EARNINGS_KEYWORDS — пропускаем нерелевантные новости
    const lower = headline.toLowerCase();
    const isEarnings = EARNINGS_KEYWORDS.some((kw) => lower.includes(kw));
    if (!isEarnings) return;

    // Ищем тикер: сначала по symbols[] из метаданных (точнее), потом TickerMatcher
    let ticker: string | null = null;
    for (const sym of symbols) {
      if (this.watchlist.has(sym.toUpperCase())) {
        ticker = sym.toUpperCase();
        break;
      }
    }
    if (!ticker) ticker = this.matcher.match(headline);
    if (!ticker) return;

    console.log(`[Alpaca] 📡 ${ticker} — ${headline.slice(0, 80)}`);

    this.emit("hit", {
      ticker,
      companyName: this.watchlist.get(ticker)?.company ?? ticker,
      headline,
      url,
      publishedAt: createdAt,
    } satisfies AlpacaHit);
  }

  private subscribe(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const tickers = Array.from(this.watchlist.keys());
    // Подписываемся на конкретные тикеры или на все ("*") если watchlist пуст
    this.send({ action: "subscribe", news: tickers.length > 0 ? tickers : ["*"] });
    console.log(`[Alpaca] Подписан на ${tickers.length > 0 ? tickers.join(",") : "*"}`);
  }

  private send(payload: object): void {
    this.ws?.send(JSON.stringify(payload));
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }
}
