import "dotenv/config";
import { fetchEarningsCalendar } from "./calendarFetcher";
import { EdgarMonitor, EdgarHit } from "./monitors/edgar";
import { RssMonitor, RssHit } from "./monitors/rss";
import { CatalystMonitor } from "./monitors/catalyst";
import { FinancialJuiceMonitor, FjEarningsHit } from "./monitors/financialjuice";
import { HkexMonitor } from "./monitors/hkex";
import { AlpacaMonitor, AlpacaHit } from "./monitors/alpaca";
import { NvidiaIrMonitor } from "./monitors/nvidiaIr";
import { parseFromUrl } from "./earningsParser";
import { sendToDiscord, sendCatalystToDiscord, sendFjToDiscord } from "./discordClient";
import { sendToTelegram, sendCatalystToTelegram, sendFjToTelegram } from "./telegramClient";
import { EarningsReport, CatalystReport, WatchlistEntry, HkexHit } from "./types";
import { CALENDAR_REFRESH_MS, DISCORD_WEBHOOK_URL } from "./config";
import { runDailyDigest } from "./modules/earningsDigest";

if (!DISCORD_WEBHOOK_URL) {
  console.error("❌ Задай DISCORD_WEBHOOK_URL в файле .env");
  process.exit(1);
}

// ─── Deduplicator ────────────────────────────────────────────────────────────
// reportedKeys: постоянно завершённые (успешно отправлены в Discord)
// inFlight: сейчас парсятся — блокируем параллельную обработку того же события
const reportedKeys = new Set<string>();
const inFlight = new Set<string>();

function dedupKey(ticker: string, date: Date): string {
  const minute = Math.floor(date.getTime() / 60_000);
  return `${ticker}:${minute}`;
}

function markReported(key: string): void {
  reportedKeys.add(key);
  if (reportedKeys.size > 10_000) {
    const cutoff = Date.now() - 2 * 3600_000;
    for (const k of reportedKeys) {
      const ts = parseInt(k.split(":")[1] ?? "0") * 60_000;
      if (ts < cutoff) reportedKeys.delete(k);
    }
  }
}

// ─── Обработка хита ──────────────────────────────────────────────────────────

async function handleHit(params: {
  ticker: string;
  company: string;
  url: string;
  source: EarningsReport["source"];
  pubDate: Date;
  isEdgarIndex: boolean;
  watchlist: Map<string, WatchlistEntry>;
}): Promise<void> {
  const { ticker, company, url, source, pubDate, isEdgarIndex, watchlist } = params;

  const key = dedupKey(ticker, pubDate);
  // Уже отправлено ранее — пропускаем
  if (reportedKeys.has(key)) return;
  // Сейчас парсится другим хитом того же события — не дублируем
  if (inFlight.has(key)) return;
  inFlight.add(key);

  console.log(`[${source.toUpperCase()}] 🎯 ${ticker} — парсим пресс-релиз...`);
  const t0 = Date.now();

  try {
    const { financials, fullText, pressReleaseUrl, quarter } = await parseFromUrl(
      url,
      isEdgarIndex
    );

    const entry = watchlist.get(ticker);

    const report: EarningsReport = {
      ticker,
      company,
      quarter,
      financials,
      epsEstimate: entry?.epsEstimate ?? null,
      revenueEstimate: entry?.revenueEstimate ?? null,
      expectedMove: entry?.expectedMove ?? null,
      source,
      publishedAt: pubDate,
      pressReleaseUrl,
      fullText,
    };

    console.log(
      `[${source.toUpperCase()}] ⏱ ${ticker} обработан за ${Date.now() - t0}ms`
    );

    await Promise.allSettled([sendToDiscord(report), sendToTelegram(report)]);
    // Помечаем как завершённое только после успешной отправки
    markReported(key);
  } catch (err) {
    // НЕ помечаем — следующий poll сможет повторить попытку
    console.error(`[${source.toUpperCase()}] ❌ Ошибка парсинга ${ticker}:`, err);
  } finally {
    inFlight.delete(key);
  }
}

// ─── Планировщик дайджеста (8:00 AM ET = 15:00 МСК летом) ────────────────────

function msUntilNext8amET(): number {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) =>
    parseInt(parts.find((p) => p.type === type)?.value ?? "0", 10);

  let secondsLeft = (8 - get("hour")) * 3600 - get("minute") * 60 - get("second");
  if (secondsLeft <= 0) secondsLeft += 24 * 3600;
  return secondsLeft * 1000;
}

function scheduleDailyDigest(): void {
  const delay = msUntilNext8amET();
  const nextET = new Date(Date.now() + delay).toLocaleString("ru-RU", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
  });
  console.log(`[Digest] Следующий дайджест через ${Math.round(delay / 60_000)} мин (08:00 ET / ${nextET} ET)`);

  setTimeout(() => {
    void runDailyDigest();
    // Повторяем каждые 24ч (в то же время ±дрейф; для точного времени используем рекурсию)
    const repeat = () => {
      setTimeout(() => {
        void runDailyDigest();
        repeat();
      }, msUntilNext8amET());
    };
    repeat();
  }, delay);
}

// ─── Точка входа ─────────────────────────────────────────────────────────────

async function main() {
  console.log("📡 Earnings parser запущен");

  // 1. Загружаем calendar
  let watchlist = await fetchEarningsCalendar();
  console.log(`📋 Watchlist: ${watchlist.size} компаний сегодня`);

  const edgar = new EdgarMonitor();
  const rss = new RssMonitor();
  const catalyst = new CatalystMonitor();
  const fj = new FinancialJuiceMonitor();
  const hkex = new HkexMonitor();
  const alpaca = new AlpacaMonitor();
  const nvidiaIr = new NvidiaIrMonitor();

  edgar.updateWatchlist(watchlist);
  rss.updateWatchlist(watchlist);
  catalyst.updateWatchlist(watchlist);
  fj.updateWatchlist(watchlist);
  alpaca.updateWatchlist(watchlist);
  // hkex использует HK_WATCHLIST из config напрямую, watchlist не нужен

  // 2. Резолвим CIK до старта — иначе первые 8-K будут пропущены
  // Параллельные батчи по 5, ~1-2 сек вместо 25 сек sequential
  console.log("[EDGAR] Строим CIK-индекс...");
  await edgar.resolveCiks();
  console.log("[EDGAR] CIK-индекс построен");

  // 3. Обработчики хитов от EDGAR
  edgar.on("hit", (hit: EdgarHit) => {
    void handleHit({
      ticker: hit.ticker,
      company: hit.companyName,
      url: hit.filingIndexUrl,
      source: "edgar",
      pubDate: hit.publishedAt,
      isEdgarIndex: true,
      watchlist,
    });
  });

  // 4. Обработчики хитов от RSS
  rss.on("hit", (hit: RssHit) => {
    void handleHit({
      ticker: hit.ticker,
      company: hit.companyName,
      url: hit.link,
      source: hit.source as EarningsReport["source"],
      pubDate: hit.pubDate,
      isEdgarIndex: false,
      watchlist,
    });
  });

  // 5. Обработчик каталистических событий
  catalyst.on("catalyst", (report: CatalystReport) => {
    void Promise.allSettled([sendCatalystToDiscord(report), sendCatalystToTelegram(report)]);
  });

  // 6. FinancialJuice — структурированные заголовки с actual vs estimate
  fj.on("hit", (hit: FjEarningsHit) => {
    console.log(`[FJ] 🎯 ${hit.ticker} — ${hit.metric}: ${hit.headline}`);
    void Promise.allSettled([sendFjToDiscord(hit), sendFjToTelegram(hit)]);
  });

  // 7. HKEX — HK-listed компании (ANTA, Tencent, Alibaba.HK и др.)
  hkex.on("hit", (hit: HkexHit) => {
    void handleHit({
      ticker: hit.ticker,
      company: hit.companyName,
      url: hit.filingUrl,
      source: "hkex",
      pubDate: hit.publishedAt,
      isEdgarIndex: false,
      watchlist,
    });
  });

  // 8. Alpaca WebSocket — real-time push от Benzinga (если ключи заданы)
  alpaca.on("hit", (hit: AlpacaHit) => {
    void handleHit({
      ticker: hit.ticker,
      company: hit.companyName,
      url: hit.url,
      source: "alpaca",
      pubDate: hit.publishedAt,
      isEdgarIndex: false,
      watchlist,
    });
  });

  // 9. NVIDIA IR — RSS + direct URL polling (200ms)
  nvidiaIr.on("hit", (hit: RssHit) => {
    void handleHit({
      ticker: hit.ticker,
      company: hit.companyName,
      url: hit.link,
      source: hit.source as EarningsReport["source"],
      pubDate: hit.pubDate,
      isEdgarIndex: false,
      watchlist,
    });
  });

  // 10. Запуск всех мониторов
  edgar.start();
  rss.start();
  catalyst.start();
  fj.start();
  hkex.start();
  alpaca.start();
  nvidiaIr.start();
  console.log(`⚡ EDGAR: 200ms | RSS: 300ms | FJ: 300ms | Catalyst: 300ms | HKEX: 500ms | Alpaca: WebSocket | NvidiaIR: 200ms`);

  // 8. Планировщик ежедневного дайджеста на 08:00 ET
  scheduleDailyDigest();

  // Обновление watchlist каждые N часов
  setInterval(async () => {
    try {
      watchlist = await fetchEarningsCalendar();
      edgar.updateWatchlist(watchlist);
      rss.updateWatchlist(watchlist);
      catalyst.updateWatchlist(watchlist);
      fj.updateWatchlist(watchlist);
      await edgar.resolveCiks(); // параллельный батч — ~1-2 сек
      alpaca.updateWatchlist(watchlist);
      console.log(`🔄 Watchlist обновлён: ${watchlist.size} компаний`);
    } catch (err) {
      console.error("Ошибка обновления watchlist:", err);
    }
  }, CALENDAR_REFRESH_MS);

  // Graceful shutdown
  process.on("SIGINT", () => {
    console.log("\n⛔ Остановка...");
    edgar.stop();
    rss.stop();
    catalyst.stop();
    fj.stop();
    hkex.stop();
    alpaca.stop();
    nvidiaIr.stop();
    process.exit(0);
  });

  // Статус каждые 5 минут
  setInterval(() => {
    const msk = new Date().toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow" });
    console.log(`[${msk} МСК] 🟢 Работаю | watchlist: ${watchlist.size} компаний`);
  }, 5 * 60_000);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
