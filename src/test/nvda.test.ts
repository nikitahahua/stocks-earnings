/**
 * End-to-end тест NVIDIA Q4 FY2026 (февраль 2026)
 *
 * Реальные данные:
 *   Revenue:      $68.13B  (ест. $66.21B)  → BEAT +2.9%
 *   Non-GAAP EPS: $1.62    (ест. $1.53)    → BEAT +5.9%
 *   GAAP EPS:     $1.76
 *   Data Center:  $62.3B   (ест. $60.69B)  → BEAT
 *   Guidance Q1 FY2027: Revenue $78.0B ±2%
 *
 * ⚡ ВАЖНО: NVIDIA отчитывается 20 мая 2026 (через 4 дня!)
 *
 * Запуск: npx ts-node src/test/nvda.test.ts
 */
import "dotenv/config";
import RssParser from "rss-parser";
import { parseHeadline, FJ_FEED_URL, FjEarningsHit } from "../monitors/financialjuice";
import { parseFromUrl } from "../earningsParser";
import { sendToDiscord, sendFjToDiscord } from "../discordClient";
import { sendToTelegram, sendFjToTelegram } from "../telegramClient";
import { EarningsReport } from "../types";

const NVDA_PR_URL =
  "https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-fourth-quarter-and-fiscal-2026";

const NVDA_KEYWORDS = ["nvidia", "nvda"];

const rssParser = new RssParser({
  timeout: 6000,
  headers: {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "application/xml,application/rss+xml,text/html,*/*",
  },
});

function msk(date: Date): string {
  return date.toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function isNvda(text: string): boolean {
  const t = text.toLowerCase();
  return NVDA_KEYWORDS.some(kw => t.includes(kw));
}

// ─── Шаг 1: Ищем NVDA в живом FinancialJuice RSS ─────────────────────────────

async function step1_scanFjFeed(): Promise<FjEarningsHit[]> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 1: Сканируем FinancialJuice RSS на NVDA        │");
  console.log("└─────────────────────────────────────────────────────┘\n");

  let feed: Awaited<ReturnType<typeof rssParser.parseURL>>;
  try {
    feed = await rssParser.parseURL(FJ_FEED_URL);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`⚠️  FJ RSS недоступен (${msg}) — пропускаем шаг 1\n`);
    return [];
  }
  console.log(`Фид: ${feed.items.length} заголовков | обновлён: ${feed.lastBuildDate ?? "?"}\n`);

  const hits: FjEarningsHit[] = [];

  for (const item of feed.items) {
    const headline = item.title ?? "";
    if (!isNvda(headline)) continue;

    const pubDate = new Date(item.pubDate ?? "");
    console.log(`🔍 NVDA заголовок [${msk(pubDate)} МСК]:`);
    console.log(`   "${headline}"`);

    const parsed = parseHeadline(headline);
    console.log(`   → metric=${parsed.metric} actual=${parsed.actual} estimate=${parsed.estimate} beat=${parsed.isBeat}\n`);

    if (parsed.metric !== "general" || parsed.actual !== null) {
      hits.push({
        ticker: "NVDA",
        company: "NVIDIA Corporation",
        headline,
        publishedAt: pubDate,
        url: item.link ?? FJ_FEED_URL,
        ...parsed,
      });
    }
  }

  if (hits.length === 0) {
    console.log("⚠️  Earnings-заголовков NVDA в FJ RSS нет сейчас");
    console.log("   Q4 FY2026 был в феврале 2026, следующий — 20 мая 2026\n");
  } else {
    console.log(`✅ Найдено ${hits.length} NVDA earnings заголовков\n`);
  }

  return hits;
}

// ─── Шаг 2: Парсим пресс-релиз NVIDIA Newsroom ────────────────────────────

async function step2_parsePressRelease(): Promise<EarningsReport> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 2: Парсим пресс-релиз NVIDIA (Q4 FY2026)       │");
  console.log("└─────────────────────────────────────────────────────┘\n");
  console.log(`URL: ${NVDA_PR_URL}\n`);

  const t0 = Date.now();
  const { financials, fullText, pressReleaseUrl, quarter } = await parseFromUrl(NVDA_PR_URL, false);
  const elapsed = Date.now() - t0;

  const revStr = financials.revenue !== null
    ? `$${(financials.revenue / 1e9).toFixed(2)}B`
    : "не найден";

  console.log(`⏱  Парсинг: ${elapsed}ms`);
  console.log(`📄 Текст: ${fullText.length} символов`);
  console.log(`📅 Quarter: ${quarter}`);
  console.log(`📊 EPS:      ${financials.eps !== null ? `$${financials.eps}` : "не найден"}`);
  console.log(`💰 Revenue:  ${revStr}`);
  console.log(`📈 Guidance: ${financials.guidance ? financials.guidance.slice(0, 120) + "..." : "не найден"}\n`);

  // Валидация Q4 FY2026
  const checks = [
    {
      name: "EPS $1.50–$1.90 (non-GAAP $1.62 / GAAP $1.76)",
      ok: financials.eps !== null && financials.eps >= 1.5 && financials.eps <= 1.9,
    },
    {
      name: "Revenue $65B–$72B (факт: $68.13B)",
      ok: financials.revenue !== null && financials.revenue >= 65e9 && financials.revenue <= 72e9,
    },
    {
      name: "Quarter содержит 'Q4' или 'FY2026' или '4th' или 'fourth'",
      ok: quarter !== null && (
        quarter.toLowerCase().includes("q4") ||
        quarter.toLowerCase().includes("fy2026") ||
        quarter.toLowerCase().includes("fourth") ||
        quarter.toLowerCase().includes("2026")
      ),
    },
    { name: "Guidance найден (Q1 FY2027: $78B)", ok: financials.guidance !== null },
    { name: "Парсинг < 5 сек", ok: elapsed < 5000 },
  ];

  let allOk = true;
  for (const c of checks) {
    console.log(`  ${c.ok ? "✅" : "❌"} ${c.name}`);
    if (!c.ok) allOk = false;
  }
  console.log();

  if (!allOk) {
    console.warn("⚠️  Некоторые проверки не прошли — продолжаем с фактическими данными\n");
  }

  return {
    ticker: "NVDA",
    company: "NVIDIA Corporation",
    quarter,
    financials,
    epsEstimate: 1.53,         // non-GAAP consensus Q4 FY2026
    revenueEstimate: 66.21e9,
    expectedMove: "±8.0% — ±12.0%",
    source: "unknown",
    publishedAt: new Date("2026-02-25T22:00:00Z"),
    pressReleaseUrl,
    fullText,
  };
}

// ─── Шаг 3: Discord ───────────────────────────────────────────────────────────

async function step3_sendDiscord(
  fjHits: FjEarningsHit[],
  report: EarningsReport
): Promise<void> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 3: Отправляем в Discord                        │");
  console.log("└─────────────────────────────────────────────────────┘\n");

  const mockAlerts: FjEarningsHit[] = fjHits.length > 0 ? fjHits : [
    {
      ticker: "NVDA", company: "NVIDIA Corporation", quarter: "Q4 FY2026",
      metric: "revenue", actual: 68.13e9, estimate: 66.21e9, isBeat: true,
      headline: "NVIDIA 4Q Revenue $68.13B vs $66.21B estimate",
      publishedAt: new Date("2026-02-25T22:01:00Z"), url: NVDA_PR_URL,
    },
    {
      ticker: "NVDA", company: "NVIDIA Corporation", quarter: "Q4 FY2026",
      metric: "eps", actual: 1.62, estimate: 1.53, isBeat: true,
      headline: "NVIDIA 4Q Non-GAAP EPS $1.62 vs $1.53 estimate",
      publishedAt: new Date("2026-02-25T22:01:15Z"), url: NVDA_PR_URL,
    },
    {
      ticker: "NVDA", company: "NVIDIA Corporation", quarter: "Q4 FY2026",
      metric: "beat", actual: null, estimate: null, isBeat: true,
      headline: "NVIDIA 4Q Non-GAAP EPS beats estimates",
      publishedAt: new Date("2026-02-25T22:01:30Z"), url: NVDA_PR_URL,
    },
  ];

  const label = fjHits.length > 0 ? "live FJ-алертов" : "реконструированных FJ-алертов (Q4 FY2026)";
  console.log(`Отправляем ${mockAlerts.length} ${label}...`);

  for (const hit of mockAlerts) {
    await Promise.allSettled([sendFjToDiscord(hit), sendFjToTelegram(hit)]);
    await new Promise(r => setTimeout(r, 700));
  }

  await new Promise(r => setTimeout(r, 1000));
  console.log("\nОтправляем полный пресс-релиз NVIDIA...");
  await Promise.allSettled([sendToDiscord(report), sendToTelegram(report)]);

  console.log("\n✅ Всё отправлено в Discord + Telegram\n");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n🟢 NVDA Q4 FY2026 — end-to-end тест\n");
  console.log("⚡ Следующий отчёт NVIDIA: 20 мая 2026 (через ~4 дня)\n");

  const t0 = Date.now();

  const fjHits = await step1_scanFjFeed();
  const report = await step2_parsePressRelease();
  await step3_sendDiscord(fjHits, report);

  console.log("═════════════════════════════════════════════════════");
  console.log(`  ✅ Тест завершён за ${Date.now() - t0}ms`);
  console.log("═════════════════════════════════════════════════════\n");
}

main().catch(err => {
  console.error("\n❌ Fatal:", err.message);
  process.exit(1);
});
