/**
 * Полный end-to-end тест по AMAT Q2 2026
 *
 * 1. Ищем AMAT в живом FinancialJuice RSS (если ещё там есть)
 * 2. Парсим полный пресс-релиз с GlobeNewswire
 * 3. Отправляем всё в Discord
 *
 * Запуск: npx ts-node src/test/amat.test.ts
 */
import "dotenv/config";
import RssParser from "rss-parser";
import { parseHeadline, FJ_FEED_URL, FjEarningsHit } from "../monitors/financialjuice";
import { parseFromUrl } from "../earningsParser";
import { sendToDiscord, sendFjToDiscord } from "../discordClient";
import { EarningsReport } from "../types";

const AMAT_KEYWORDS = ["applied materials", "amat"];
const AMAT_PR_URL =
  "https://www.globenewswire.com/news-release/2026/05/14/3295316/0/en/Applied-Materials-Announces-Second-Quarter-2026-Results.html";

const rssParser = new RssParser({ timeout: 6000 });

function isMskTime(date: Date): string {
  return date.toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function isAmat(text: string): boolean {
  const t = text.toLowerCase();
  return AMAT_KEYWORDS.some(kw => t.includes(kw));
}

// ─── Шаг 1: Ищем AMAT в живом FinancialJuice RSS ─────────────────────────────

async function step1_scanFjFeed(): Promise<FjEarningsHit[]> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 1: Сканируем FinancialJuice RSS на AMAT        │");
  console.log("└─────────────────────────────────────────────────────┘\n");

  const feed = await rssParser.parseURL(FJ_FEED_URL);
  console.log(`Фид: ${feed.items.length} заголовков | обновлён: ${feed.lastBuildDate ?? "?"}\n`);

  const hits: FjEarningsHit[] = [];

  for (const item of feed.items) {
    const headline = item.title ?? "";
    if (!isAmat(headline)) continue;

    console.log(`🔍 Найден AMAT заголовок:`);
    console.log(`   "${headline}"`);
    console.log(`   Время: ${isMskTime(new Date(item.pubDate ?? ""))} МСК`);

    const parsed = parseHeadline(headline);
    console.log(`   → metric=${parsed.metric} actual=${parsed.actual} estimate=${parsed.estimate} beat=${parsed.isBeat}\n`);

    hits.push({
      ticker: "AMAT",
      company: "Applied Materials Inc.",
      headline,
      publishedAt: new Date(item.pubDate ?? Date.now()),
      url: item.link ?? FJ_FEED_URL,
      ...parsed,
    });
  }

  if (hits.length === 0) {
    console.log("⚠️  AMAT заголовков в FJ RSS нет (отчёт был 14 мая, фид хранит ~24ч)");
    console.log("   Переходим к прямому парсингу пресс-релиза.\n");
  } else {
    console.log(`✅ Найдено ${hits.length} AMAT заголовков в FJ RSS\n`);
  }

  return hits;
}

// ─── Шаг 2: Парсим полный пресс-релиз GlobeNewswire ─────────────────────────

async function step2_parsePressRelease(): Promise<EarningsReport> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 2: Парсим пресс-релиз GlobeNewswire            │");
  console.log("└─────────────────────────────────────────────────────┘\n");
  console.log(`URL: ${AMAT_PR_URL}\n`);

  const t0 = Date.now();
  const { financials, fullText, pressReleaseUrl, quarter } = await parseFromUrl(AMAT_PR_URL, false);
  const elapsed = Date.now() - t0;

  console.log(`⏱  Парсинг: ${elapsed}ms`);
  console.log(`📄 Текст: ${fullText.length} символов`);
  console.log(`📅 Quarter: ${quarter}`);
  console.log(`📊 EPS:     ${financials.eps !== null ? `$${financials.eps}` : "не найден"}`);
  console.log(`💰 Revenue: ${financials.revenue !== null ? `$${(financials.revenue / 1e9).toFixed(2)}B` : "не найден"}`);
  console.log(`📈 Guidance: ${financials.guidance ? financials.guidance.slice(0, 120) + "..." : "не найден"}\n`);

  // Валидация против известных значений AMAT Q2 2026
  const checks = [
    { name: "EPS в диапазоне $2.50–$3.60", ok: financials.eps !== null && financials.eps >= 2.5 && financials.eps <= 3.6 },
    { name: "Revenue $7.5B–$8.2B",          ok: financials.revenue !== null && financials.revenue >= 7.5e9 && financials.revenue <= 8.2e9 },
    { name: "Quarter = Q2",                  ok: quarter?.includes("Q2") ?? false },
    { name: "Guidance найден",               ok: financials.guidance !== null },
    { name: "Парсинг < 3 сек",              ok: elapsed < 3000 },
  ];

  let allOk = true;
  for (const c of checks) {
    console.log(`  ${c.ok ? "✅" : "❌"} ${c.name}`);
    if (!c.ok) allOk = false;
  }
  console.log();

  if (!allOk) throw new Error("Валидация пресс-релиза провалена");

  return {
    ticker: "AMAT",
    company: "Applied Materials Inc.",
    quarter,
    financials,
    epsEstimate: 2.68,       // consensus Q2 2026
    revenueEstimate: 7.68e9,
    expectedMove: "±5.0% — ±7.0%",
    source: "globenewswire",
    publishedAt: new Date("2026-05-14T20:00:00Z"),
    pressReleaseUrl,
    fullText,
  };
}

// ─── Шаг 3: Отправляем всё в Discord ─────────────────────────────────────────

async function step3_sendDiscord(
  fjHits: FjEarningsHit[],
  report: EarningsReport
): Promise<void> {
  console.log("┌─────────────────────────────────────────────────────┐");
  console.log("│  ШАГ 3: Отправляем в Discord                        │");
  console.log("└─────────────────────────────────────────────────────┘\n");

  // Сначала FJ-алерты (структурированные заголовки)
  if (fjHits.length > 0) {
    console.log(`Отправляем ${fjHits.length} FJ-алертов...`);
    for (const hit of fjHits) {
      await sendFjToDiscord(hit);
      await new Promise(r => setTimeout(r, 700));
    }
  } else {
    // Если FJ пустой — симулируем как они выглядели бы 14 мая
    console.log("FJ RSS пустой — отправляем реконструированные алерты от 14 мая...");
    const mockAlerts: FjEarningsHit[] = [
      {
        ticker: "AMAT", company: "Applied Materials Inc.", quarter: "Q2 2026",
        metric: "revenue", actual: 7.91e9, estimate: 7.67e9, isBeat: true,
        headline: "Applied Materials 2Q Net Revenue $7.91B, estimate $7.67B",
        publishedAt: new Date("2026-05-14T20:01:00Z"), url: FJ_FEED_URL,
      },
      {
        ticker: "AMAT", company: "Applied Materials Inc.", quarter: "Q2 2026",
        metric: "eps", actual: 2.86, estimate: 2.68, isBeat: true,
        headline: "Applied Materials 2Q Adj EPS $2.86, estimate $2.68",
        publishedAt: new Date("2026-05-14T20:01:15Z"), url: FJ_FEED_URL,
      },
      {
        ticker: "AMAT", company: "Applied Materials Inc.", quarter: "Q2 2026",
        metric: "beat", actual: null, estimate: null, isBeat: true,
        headline: "Applied Materials 2Q Adj EPS beats estimates",
        publishedAt: new Date("2026-05-14T20:01:30Z"), url: FJ_FEED_URL,
      },
    ];

    for (const hit of mockAlerts) {
      await sendFjToDiscord(hit);
      await new Promise(r => setTimeout(r, 700));
    }
  }

  // Затем полный пресс-релиз
  await new Promise(r => setTimeout(r, 1000));
  console.log("\nОтправляем полный пресс-релиз (GlobeNewswire)...");
  await sendToDiscord(report);

  console.log("\n✅ Всё отправлено в Discord\n");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("\n🔬 AMAT Q2 2026 — полный end-to-end тест\n");

  const t0 = Date.now();

  const fjHits = await step1_scanFjFeed();
  const report = await step2_parsePressRelease();
  await step3_sendDiscord(fjHits, report);

  const total = Date.now() - t0;
  console.log("═════════════════════════════════════════════════════");
  console.log(`  ✅ Тест пройден за ${total}ms`);
  console.log("═════════════════════════════════════════════════════\n");
}

main().catch(err => {
  console.error("\n❌ Fatal:", err.message);
  process.exit(1);
});
