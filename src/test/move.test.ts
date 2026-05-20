/**
 * E2E тест — полная симуляция работы системы для MOVE
 *
 * Реальный путь: EDGAR / RSS poll → hit → parseFromUrl → FJ alert + full report → Discord + Telegram
 *
 * Запуск (боевой режим, ждём появления в RSS/EDGAR):
 *   npm run test:move
 *
 * Inject-режим (если пресс-релиз уже вышел, URL известен):
 *   $env:MOVE_URL="https://..."; npm run test:move
 */
import "dotenv/config";
import axios from "axios";
import { RssMonitor, RssHit } from "../monitors/rss";
import { EdgarMonitor, EdgarHit } from "../monitors/edgar";
import { FinancialJuiceMonitor, FjEarningsHit } from "../monitors/financialjuice";
import { parseFromUrl } from "../earningsParser";
import { sendToDiscord, sendFjToDiscord } from "../discordClient";
import { sendToTelegram, sendFjToTelegram } from "../telegramClient";
import { EarningsReport, WatchlistEntry } from "../types";
import { HTTP_HEADERS } from "../config";

// ─── Конфигурация MOVE ────────────────────────────────────────────────────────

const MOVE_ENTRY = {
  ticker:          "HD",
  company:         "Home Depot, Inc.",
  cik:             "354950",      // CIK из EDGAR — устраняет лишние запросы к SEC
  reportTime:      "BMO",
  epsEstimate:     3.40,
  revenueEstimate: 39_860_000_000,
} satisfies WatchlistEntry & { cik: string };

const STATUS_MS     = 30_000;       // статус каждые 30 секунд
const INJECT_URL    = process.env.MOVE_URL ?? "";

// ─── Вспомогательные ─────────────────────────────────────────────────────────

function msk(): string {
  return new Date().toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow" });
}

function buildWatchlist(): Map<string, WatchlistEntry> {
  return new Map([[MOVE_ENTRY.ticker, MOVE_ENTRY]]);
}

function fmtMs(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function fmtRev(v: number | null): string {
  if (v === null) return "не найден";
  return v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : `$${v.toLocaleString()}`;
}

function pct(a: number | null, e: number | null): string {
  if (a === null || e === null) return "";
  const sign = a >= e ? "✅ BEAT" : "❌ MISS";
  return ` (${sign} ${((a - e) / Math.abs(e) * 100).toFixed(1)}%)`;
}

// ─── Ретроспективный поиск 8-K по CIK ───────────────────────────────────────
// Ищет сегодняшний 8-K напрямую по тикеру — не зависит от RSS-окна

const edgarClient = axios.create({ headers: HTTP_HEADERS, timeout: 8000 });

// data.sec.gov/submissions — структурированный JSON, точный match по дате и форме.
// Не нужен поиск по тексту, нет проблем с форматом entity name.
async function findTodayEdgar8K(cik: string): Promise<string | null> {
  const paddedCik = cik.padStart(10, "0");
  const res = await edgarClient.get<{
    filings: { recent: { form: string[]; filingDate: string[]; accessionNumber: string[] } };
  }>(`https://data.sec.gov/submissions/CIK${paddedCik}.json`);

  const { form, filingDate, accessionNumber } = res.data.filings.recent;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

  for (let i = 0; i < form.length; i++) {
    if (form[i] !== "8-K" || filingDate[i] !== today) continue;
    const acc = accessionNumber[i].replace(/-/g, "");
    return `https://www.sec.gov/Archives/edgar/data/${cik}/${acc}/${accessionNumber[i]}-index.htm`;
  }
  return null;
}

// ─── Отправка FJ-алерта ───────────────────────────────────────────────────────

async function sendFjAlert(hit: FjEarningsHit, t0: number): Promise<void> {
  const t = Date.now();
  await Promise.allSettled([sendFjToDiscord(hit), sendFjToTelegram(hit)]);
  console.log(`[FJ] ⚡ T+${fmtMs(t - t0)} → ${hit.metric.toUpperCase()} alert отправлен (${fmtMs(Date.now() - t)})`);
}

// ─── Обработка press-release hit ─────────────────────────────────────────────

async function processPressRelease(params: {
  url:           string;
  source:        EarningsReport["source"];
  pubDate:       Date;
  isEdgarIndex:  boolean;
  hitTime:       number;        // Date.now() при обнаружении
}): Promise<void> {
  const { url, source, pubDate, isEdgarIndex, hitTime } = params;

  console.log(`\n[${source.toUpperCase()}] Парсим пресс-релиз...`);
  const tParse = Date.now();
  const { financials, fullText, pressReleaseUrl, quarter } = await parseFromUrl(url, isEdgarIndex);
  console.log(`[${source.toUpperCase()}] Парсинг завершён за ${fmtMs(Date.now() - tParse)} (${fullText.length} симв.)`);

  console.log(`\n  📅 Quarter:  ${quarter ?? "не найден"}`);
  console.log(`  📊 EPS:      ${financials.eps !== null ? `$${financials.eps}${pct(financials.eps, MOVE_ENTRY.epsEstimate)}` : "не найден"}`);
  console.log(`  💰 Revenue:  ${fmtRev(financials.revenue)}${financials.revenue !== null ? pct(financials.revenue, MOVE_ENTRY.revenueEstimate) : ""}`);
  console.log(`  📈 Guidance: ${financials.guidance ? financials.guidance.slice(0, 120) + "..." : "не найден"}\n`);

  const report: EarningsReport = {
    ticker:          MOVE_ENTRY.ticker,
    company:         MOVE_ENTRY.company,
    quarter,
    financials,
    epsEstimate:     MOVE_ENTRY.epsEstimate,
    revenueEstimate: MOVE_ENTRY.revenueEstimate,
    expectedMove:    null,
    source,
    publishedAt:     pubDate,
    pressReleaseUrl,
    fullText,
  };

  const tSend = Date.now();
  await Promise.allSettled([sendToDiscord(report), sendToTelegram(report)]);
  console.log(`[${source.toUpperCase()}] ✅ Discord + Telegram отправлены за ${fmtMs(Date.now() - tSend)}`);
  console.log(`\n  ⏱ Полный путь (hit → notification): ${fmtMs(Date.now() - hitTime)}`);
}

// ─── Inject-режим ─────────────────────────────────────────────────────────────
// Если MOVE_URL задан — пропускаем мониторинг и запускаем напрямую

async function runInjectMode(url: string): Promise<void> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  INJECT-РЕЖИМ: URL задан напрямую                   │");
  console.log("└─────────────────────────────────────────────────────┘\n");
  console.log(`URL: ${url}\n`);

  const hitTime = Date.now();
  await processPressRelease({
    url,
    source:       "businesswire",
    pubDate:      new Date(),
    isEdgarIndex: false,
    hitTime,
  });
}

// ─── Live-режим ───────────────────────────────────────────────────────────────

async function runLiveMode(): Promise<void> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  LIVE-РЕЖИМ: Мониторим RSS + EDGAR + FJ             │");
  console.log("└─────────────────────────────────────────────────────┘\n");

  const watchlist = buildWatchlist();

  const edgar = new EdgarMonitor();
  const rss   = new RssMonitor();
  const fj    = new FinancialJuiceMonitor();

  edgar.updateWatchlist(watchlist);
  rss.updateWatchlist(watchlist);
  fj.updateWatchlist(watchlist);

  edgar.setCik(MOVE_ENTRY.ticker, MOVE_ENTRY.cik);

  // Ретроспективный поиск через data.sec.gov (1 запрос)
  console.log(`[SEC] Ищем сегодняшний 8-K для ${MOVE_ENTRY.ticker} (CIK: ${MOVE_ENTRY.cik})...`);

  let knownSecUrl: string | null = null;

  try {
    const foundUrl = await findTodayEdgar8K(MOVE_ENTRY.cik);
    if (foundUrl) {
      knownSecUrl = foundUrl;
      console.log(`[SEC] ✅ Найден 8-K: ${foundUrl}\n`);
      const hitTime = Date.now();

      // Быстрые ретраи (30/60/90s) — если бан только что начался
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt > 0) {
          const wait = 30 * attempt;
          console.log(`[SEC] Rate limit при парсинге — ждём ${wait}s (попытка ${attempt}/3)...`);
          await new Promise((r) => setTimeout(r, wait * 1000));
        }
        try {
          await processPressRelease({
            url:          foundUrl,
            source:       "edgar",
            pubDate:      new Date(),
            isEdgarIndex: true,
            hitTime,
          });
          edgar.stop(); rss.stop(); fj.stop();
          return;
        } catch (parseErr) {
          const status = (parseErr as { response?: { status: number } }).response?.status;
          if (status !== 429) throw parseErr;
          // 429 — продолжаем (или переходим в live + фоновый retry)
        }
      }
      console.log(`[SEC] IP-бан активен — запускаем live мониторинг + фоновый retry каждые 90s\n`);
    } else {
      console.log(`[SEC] 8-K за сегодня не найден — запускаем live мониторинг\n`);
    }
  } catch (e) {
    console.warn(`[SEC] Ошибка:`, (e as Error).message);
    console.log(`[SEC] Переходим в live мониторинг\n`);
  }

  let   startTime  = 0;
  let   processed  = false;
  let   fjHitCount = 0;

  return new Promise<void>((resolve, reject) => {
    const stopAll = () => {
      edgar.stop(); rss.stop(); fj.stop();
      clearInterval(statusTimer);
      if (secRetryTimer) clearTimeout(secRetryTimer);
    };

    // ─── Фоновый retry SEC URL пока IP-бан не снимется ────────────────────

    let secRetryTimer: NodeJS.Timeout | null = null;
    if (knownSecUrl) {
      const retrySec = async () => {
        if (processed) return;
        console.log(`\n[SEC] Retry парсинга 8-K...`);
        try {
          processed = true;
          const hitTime = Date.now();
          await processPressRelease({
            url:          knownSecUrl!,
            source:       "edgar",
            pubDate:      new Date(),
            isEdgarIndex: true,
            hitTime,
          });
          stopAll();
          resolve();
        } catch (err) {
          processed = false;
          const status = (err as { response?: { status: number } }).response?.status;
          if (status === 429) {
            console.log(`[SEC] Всё ещё 429 — повторим через 90s`);
          } else {
            console.warn(`[SEC] Ошибка retry:`, (err as Error).message);
          }
          secRetryTimer = setTimeout(retrySec, 90_000);
        }
      };
      secRetryTimer = setTimeout(retrySec, 90_000);
    }

    // ─── Обработчики ───────────────────────────────────────────────────────

    fj.on("hit", (hit: FjEarningsHit) => {
      const t0 = Date.now();
      console.log(`\n[FJ] 🎯 T+${fmtMs(t0 - startTime)} — ${hit.headline}`);
      fjHitCount++;
      void sendFjAlert(hit, t0);
    });

    const onPressRelease = (
      source: EarningsReport["source"],
      url:    string,
      pubDate: Date,
      isEdgarIndex: boolean
    ) => {
      if (processed) {
        console.log(`[${source.toUpperCase()}] Дубликат — пресс-релиз уже обрабатывается`);
        return;
      }
      processed = true;

      const hitTime = Date.now();
      console.log(`\n${"═".repeat(53)}`);
      console.log(`  🎯 MOVE найден! [${msk()} МСК]`);
      console.log(`  Источник: ${source.toUpperCase()}`);
      console.log(`  Задержка от старта: ${fmtMs(hitTime - startTime)}`);
      console.log(`${"═".repeat(53)}\n`);

      void processPressRelease({ url, source, pubDate, isEdgarIndex, hitTime })
        .then(() => { stopAll(); resolve(); })
        .catch((err: Error) => { stopAll(); reject(err); });
    };

    edgar.on("hit", (hit: EdgarHit) => {
      console.log(`[EDGAR] 📄 T+${fmtMs(Date.now() - startTime)} — ${hit.ticker} filing`);
      onPressRelease("edgar", hit.filingIndexUrl, hit.publishedAt, true);
    });

    rss.on("hit", (hit: RssHit) => {
      console.log(`[RSS/${hit.source.toUpperCase()}] 📰 T+${fmtMs(Date.now() - startTime)} — ${hit.title.slice(0, 80)}`);
      onPressRelease(hit.source as EarningsReport["source"], hit.link, hit.pubDate, false);
    });

    // ─── Стартуем ──────────────────────────────────────────────────────────

    edgar.start();
    rss.start();
    fj.start();

    startTime = Date.now();

    console.log(`[${msk()} МСК] Мониторинг запущен — отсчёт пошёл`);
    console.log(`  EDGAR: 200ms | RSS: 300ms (6 фидов) | FJ: 300ms\n`);

    // ─── Статус каждые 30 секунд ───────────────────────────────────────────

    const statusTimer = setInterval(() => {
      const elapsed = Date.now() - startTime;
      const secNote = knownSecUrl ? ` | SEC retry активен` : "";
      console.log(`[${msk()} МСК] Мониторю ${MOVE_ENTRY.ticker}... (${fmtMs(elapsed)} | FJ хитов: ${fjHitCount}${secNote})`);
    }, STATUS_MS);
  });
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const now = new Date().toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });
  console.log(`\n🟢 ${MOVE_ENTRY.ticker} E2E тест [${now} МСК]\n`);
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  Симуляция реальной работы системы                  │");
  console.log("│  EDGAR (200ms) → RSS (300ms) → FJ (300ms)           │");
  console.log("└─────────────────────────────────────────────────────┘\n");

  console.log(`  Тикер:   ${MOVE_ENTRY.ticker}`);
  console.log(`  Компания: ${MOVE_ENTRY.company}`);
  console.log(`  EPS est: ${MOVE_ENTRY.epsEstimate ?? "не задан"}`);
  console.log(`  Rev est: ${fmtRev(MOVE_ENTRY.revenueEstimate)}`);
  console.log(`  Режим:   ${INJECT_URL ? "INJECT" : "LIVE"}\n`);

  const t0 = Date.now();

  if (INJECT_URL) {
    await runInjectMode(INJECT_URL);
  } else {
    await runLiveMode();
  }

  const total = Date.now() - t0;
  console.log("\n" + "═".repeat(53));
  console.log(`  ✅ Тест завершён за ${fmtMs(total)}`);
  console.log(`  📡 Путь: RSS/EDGAR → parseFromUrl → Discord + Telegram`);
  console.log("═".repeat(53) + "\n");
}

main().catch((err: Error) => {
  console.error("\n❌ Fatal:", err.message);
  process.exit(1);
});
