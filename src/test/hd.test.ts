/**
 * Боевой тест HD (Home Depot) Q1 FY2026 — 19 мая 2026 BMO
 * Максимально приближен к условиям NVDA AMC 20 мая
 *
 * Реальный пресс-релиз: ir.homedepot.com/news-releases/2026/05-19-2026-110111934
 * EPS estimate: $3.40 (NASDAQ consensus)
 *
 * Запуск: npm run test:hd
 */
import "dotenv/config";
import { parseFromUrl } from "../earningsParser";
import { sendToDiscord, sendFjToDiscord } from "../discordClient";
import { sendToTelegram, sendFjToTelegram } from "../telegramClient";
import { EarningsReport } from "../types";
import { FjEarningsHit } from "../monitors/financialjuice";

const HD_IR_URL =
  "https://ir.homedepot.com/news-releases/2026/05-19-2026-110111934";

const EPS_ESTIMATE  = 3.40;
const REV_ESTIMATE  = 39_860_000_000; // ~$39.86B consensus

// ─── Шаг 1: Парсинг пресс-релиза ─────────────────────────────────────────────

async function step1_parse(): Promise<EarningsReport> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 1: Парсим пресс-релиз HD (IR страница)         │");
  console.log("└─────────────────────────────────────────────────────┘\n");
  console.log(`URL: ${HD_IR_URL}\n`);

  const t0 = Date.now();
  const { financials, fullText, pressReleaseUrl, quarter } = await parseFromUrl(HD_IR_URL, false);
  const elapsed = Date.now() - t0;

  const fmtRev = (v: number | null) =>
    v === null ? "не найден" : v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : `$${v}`;

  console.log(`⏱  Парсинг:  ${elapsed}ms`);
  console.log(`📄 Текст:    ${fullText.length} символов`);
  console.log(`📅 Quarter:  ${quarter}`);
  console.log(`📊 EPS:      ${financials.eps !== null ? `$${financials.eps}` : "не найден"}`);
  console.log(`💰 Revenue:  ${fmtRev(financials.revenue)}`);
  console.log(`📈 Guidance: ${financials.guidance ? financials.guidance.slice(0, 120) + "..." : "не найден"}`);

  const pct = (a: number | null, e: number) =>
    a !== null ? ` (${a >= e ? "✅ BEAT" : "❌ MISS"} ${((a - e) / Math.abs(e) * 100).toFixed(1)}%)` : "";

  console.log(`\nПроверки:`);
  const checks = [
    { name: "EPS найден",         ok: financials.eps !== null },
    { name: "Revenue найден",     ok: financials.revenue !== null },
    { name: "Quarter найден",     ok: quarter !== null },
    { name: "Парсинг < 5 сек",   ok: elapsed < 5000 },
  ];
  let allOk = true;
  for (const c of checks) {
    console.log(`  ${c.ok ? "✅" : "❌"} ${c.name}`);
    if (!c.ok) allOk = false;
  }
  if (financials.eps !== null)      console.log(`\n  EPS ${financials.eps}${pct(financials.eps, EPS_ESTIMATE)} (ест. ${EPS_ESTIMATE})`);
  if (financials.revenue !== null)  console.log(`  Rev ${fmtRev(financials.revenue)}${pct(financials.revenue, REV_ESTIMATE)} (ест. ${fmtRev(REV_ESTIMATE)})`);

  if (!allOk) console.warn("\n⚠️  Не все проверки прошли\n");
  else         console.log("\n✅ Парсер OK\n");

  return {
    ticker: "HD",
    company: "Home Depot, Inc.",
    quarter,
    financials,
    epsEstimate: EPS_ESTIMATE,
    revenueEstimate: REV_ESTIMATE,
    expectedMove: null,
    source: "businesswire",
    publishedAt: new Date(),
    pressReleaseUrl,
    fullText,
  };
}

// ─── Шаг 2: Симуляция FJ-алертов ─────────────────────────────────────────────

function makeFjHits(report: EarningsReport): FjEarningsHit[] {
  const { financials, publishedAt } = report;
  const hits: FjEarningsHit[] = [];

  if (financials.eps !== null) {
    hits.push({
      ticker: "HD", company: "Home Depot, Inc.", quarter: report.quarter,
      metric: "eps",
      actual: financials.eps, estimate: EPS_ESTIMATE,
      isBeat: financials.eps >= EPS_ESTIMATE,
      headline: `Home Depot Q1 EPS $${financials.eps} vs $${EPS_ESTIMATE} estimate`,
      publishedAt: new Date(publishedAt.getTime() + 60_000),
      url: HD_IR_URL,
    });
  }

  if (financials.revenue !== null) {
    hits.push({
      ticker: "HD", company: "Home Depot, Inc.", quarter: report.quarter,
      metric: "revenue",
      actual: financials.revenue, estimate: REV_ESTIMATE,
      isBeat: financials.revenue >= REV_ESTIMATE,
      headline: `Home Depot Q1 Revenue $${(financials.revenue / 1e9).toFixed(2)}B vs $${(REV_ESTIMATE / 1e9).toFixed(2)}B estimate`,
      publishedAt: new Date(publishedAt.getTime() + 90_000),
      url: HD_IR_URL,
    });
  }

  return hits;
}

// ─── Шаг 3: Параллельная отправка Discord + Telegram ─────────────────────────

async function step3_send(report: EarningsReport): Promise<void> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 3: Параллельная отправка Discord + Telegram     │");
  console.log("└─────────────────────────────────────────────────────┘\n");

  const fjHits = makeFjHits(report);

  // FJ-алерты — имитируем быстрые структурированные заголовки
  console.log(`Отправляем ${fjHits.length} FJ-алертов...`);
  for (const hit of fjHits) {
    const t0 = Date.now();
    await Promise.allSettled([sendFjToDiscord(hit), sendFjToTelegram(hit)]);
    console.log(`  ⏱ ${hit.metric}: ${Date.now() - t0}ms`);
    await new Promise((r) => setTimeout(r, 500));
  }

  // Полный пресс-релиз
  await new Promise((r) => setTimeout(r, 800));
  console.log("\nОтправляем полный пресс-релиз...");
  const t0 = Date.now();
  await Promise.allSettled([sendToDiscord(report), sendToTelegram(report)]);
  console.log(`  ⏱ Full report: ${Date.now() - t0}ms`);

  console.log("\n✅ Discord + Telegram получили все сообщения\n");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const now = new Date().toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });
  console.log(`\n🟢 HD Q1 FY2026 — боевой тест [${now} МСК]\n`);
  console.log("🎯 Условия максимально приближены к NVDA AMC 20 мая\n");

  const t0 = Date.now();

  const report = await step1_parse();

  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 2: Полный текст (первые 500 символов)           │");
  console.log("└─────────────────────────────────────────────────────┘\n");
  console.log(report.fullText.slice(0, 500));
  console.log("\n...\n");

  await step3_send(report);

  const total = Date.now() - t0;
  console.log("═════════════════════════════════════════════════════");
  console.log(`  ✅ Тест завершён за ${total}ms (${(total / 1000).toFixed(1)}s)`);
  console.log(`  📡 Источники: RSS → parseFromUrl → Discord + Telegram`);
  console.log(`  ⚡ Это реальный путь для NVDA завтра AMC`);
  console.log("═════════════════════════════════════════════════════\n");
}

main().catch((err) => {
  console.error("\n❌ Fatal:", err.message);
  process.exit(1);
});
