/**
 * Тест FinancialJuice headline парсера + live RSS фида
 * Запуск: npx ts-node src/test/fj.test.ts
 */
import "dotenv/config";
import { parseHeadline, FJ_FEED_URL } from "../monitors/financialjuice";
import { sendFjToDiscord } from "../discordClient";
import { FjEarningsHit } from "../monitors/financialjuice";
import RssParser from "rss-parser";

// ─── 1. Unit-тесты парсера заголовков ────────────────────────────────────────

interface HeadlineCase {
  headline: string;
  expectedMetric: string;
  expectedActual: number | null;
  expectedEstimate: number | null;
  expectedBeat: boolean | null;
  expectedQuarter: string | null;
}

const HEADLINE_CASES: HeadlineCase[] = [
  {
    headline: "Applied Materials Q2 Revenue $7.91B vs $7.67B estimate",
    expectedMetric: "revenue",
    expectedActual: 7.91e9,
    expectedEstimate: 7.67e9,
    expectedBeat: null,
    expectedQuarter: "Q2",
  },
  {
    headline: "Applied Materials Q2 EPS $2.86 vs $2.68 estimate",
    expectedMetric: "eps",
    expectedActual: 2.86,
    expectedEstimate: 2.68,
    expectedBeat: null,
    expectedQuarter: "Q2",
  },
  {
    headline: "Applied Materials Q2 adjusted EPS beats estimates",
    expectedMetric: "beat",
    expectedActual: null,
    expectedEstimate: null,
    expectedBeat: true,
    expectedQuarter: "Q2",
  },
  {
    headline: "Apple Q3 2026 Revenue $94.9B vs $94.4B estimate",
    expectedMetric: "revenue",
    expectedActual: 94.9e9,
    expectedEstimate: 94.4e9,
    expectedBeat: null,
    expectedQuarter: "Q3 2026",
  },
  {
    headline: "Mastercard second quarter earnings per share $3.33 vs $3.24 estimate",
    expectedMetric: "eps",
    expectedActual: 3.33,
    expectedEstimate: 3.24,
    expectedBeat: null,
    expectedQuarter: "Q2",
  },
  {
    headline: "ConocoPhillips Q2 Revenue misses estimates at $13.2B vs $14.1B",
    expectedMetric: "revenue",
    expectedActual: 13.2e9,
    expectedEstimate: 14.1e9,
    expectedBeat: false,
    expectedQuarter: "Q2",
  },
];

function approxEqual(a: number | null, b: number | null, tol = 0.02): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) / Math.max(Math.abs(b), 1) < tol;
}

let passed = 0; let failed = 0;

function check(condition: boolean, msg: string): void {
  if (condition) { console.log(`  ✅ ${msg}`); passed++; }
  else           { console.log(`  ❌ ${msg}`); failed++; }
}

function runUnitTests(): void {
  console.log("════════════════════════════════════════════════");
  console.log("  FJ HEADLINE PARSER — unit тесты              ");
  console.log("════════════════════════════════════════════════\n");

  for (const tc of HEADLINE_CASES) {
    console.log(`📝 "${tc.headline}"`);
    const result = parseHeadline(tc.headline);
    console.log(`   metric=${result.metric} actual=${result.actual} estimate=${result.estimate} beat=${result.isBeat} quarter=${result.quarter}`);

    check(result.metric === tc.expectedMetric, `metric = "${tc.expectedMetric}"`);
    check(approxEqual(result.actual, tc.expectedActual), `actual ≈ ${tc.expectedActual}`);
    check(approxEqual(result.estimate, tc.expectedEstimate), `estimate ≈ ${tc.expectedEstimate}`);
    check(result.isBeat === tc.expectedBeat, `isBeat = ${tc.expectedBeat}`);
    check(
      tc.expectedQuarter === null || (result.quarter?.includes(tc.expectedQuarter.replace(" ", "")) ?? false) || result.quarter === tc.expectedQuarter,
      `quarter содержит "${tc.expectedQuarter}"`
    );
    console.log();
  }

  console.log(`Unit tests: ${passed} ✅ | ${failed} ❌\n`);
}

// ─── 2. Live RSS тест — читаем реальный фид и выводим ──────────────────────────

async function runLiveTest(): Promise<void> {
  console.log("════════════════════════════════════════════════");
  console.log("  FJ LIVE RSS — последние 10 заголовков         ");
  console.log("════════════════════════════════════════════════\n");

  const parser = new RssParser({ timeout: 5000 });
  const feed = await parser.parseURL(FJ_FEED_URL);

  console.log(`Обновлён: ${feed.lastBuildDate ?? "неизвестно"}`);
  console.log(`Всего в фиде: ${feed.items.length} заголовков\n`);

  for (const item of feed.items.slice(0, 10)) {
    console.log(`[${new Date(item.pubDate ?? "").toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow" })} МСК] ${item.title}`);
  }
  console.log();
}

// ─── 3. Discord тест — отправляем mock AMAT алерт ─────────────────────────────

async function runDiscordTest(): Promise<void> {
  console.log("════════════════════════════════════════════════");
  console.log("  FJ DISCORD — тестовый алерт AMAT Q2           ");
  console.log("════════════════════════════════════════════════\n");

  const mockHits: FjEarningsHit[] = [
    {
      ticker: "AMAT",
      company: "Applied Materials Inc.",
      quarter: "Q2 2026",
      metric: "revenue",
      actual: 7.91e9,
      estimate: 7.67e9,
      isBeat: true,
      headline: "Applied Materials Q2 Revenue $7.91B vs $7.67B estimate",
      publishedAt: new Date("2026-05-14T20:01:00Z"),
      url: "https://www.financialjuice.com/feed.ashx?xy=rss",
    },
    {
      ticker: "AMAT",
      company: "Applied Materials Inc.",
      quarter: "Q2 2026",
      metric: "eps",
      actual: 2.86,
      estimate: 2.68,
      isBeat: true,
      headline: "Applied Materials Q2 adjusted EPS $2.86 vs $2.68 estimate",
      publishedAt: new Date("2026-05-14T20:01:10Z"),
      url: "https://www.financialjuice.com/feed.ashx?xy=rss",
    },
  ];

  for (const hit of mockHits) {
    await sendFjToDiscord(hit);
    await new Promise(r => setTimeout(r, 800));
  }

  console.log("✅ FJ алерты отправлены в Discord\n");
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  runUnitTests();
  await runLiveTest();
  await runDiscordTest();

  console.log("════════════════════════════════════════════════");
  console.log(`  Итог: ${passed} ✅ unit | live ✅ | discord ✅`);
  console.log("════════════════════════════════════════════════");

  if (failed > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
