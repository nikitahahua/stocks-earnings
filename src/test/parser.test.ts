/**
 * Тест парсера на реальном пресс-релизе AMAT Q2 2026
 * Запуск: npx ts-node src/test/parser.test.ts
 */
import { parseFromUrl } from "../earningsParser";

interface TestCase {
  name: string;
  url: string;
  isEdgarIndex: boolean;
  expect: {
    ticker: string;
    quarter: string | null;
    epsMin: number;
    epsMax: number;
    revenueMin: number;   // в долларах
    revenueMax: number;
    hasGuidance: boolean;
  };
}

const TESTS: TestCase[] = [
  {
    name: "AMAT Q2 2026 — GlobeNewswire (основной источник)",
    url: "https://www.globenewswire.com/news-release/2026/05/14/3295316/0/en/Applied-Materials-Announces-Second-Quarter-2026-Results.html",
    isEdgarIndex: false,
    expect: {
      ticker: "AMAT",
      quarter: "Q2 2026",
      epsMin: 2.50,
      epsMax: 3.60,        // non-GAAP $2.86 или GAAP $3.51
      revenueMin: 7.5e9,
      revenueMax: 8.2e9,   // $7.91B
      hasGuidance: true,
    },
  },
  {
    name: "AMAT Q2 2026 — StockTitan (резервный источник)",
    url: "https://www.stocktitan.net/news/AMAT/applied-materials-announces-second-quarter-2026-y205hrnxvpxb.html",
    isEdgarIndex: false,
    expect: {
      ticker: "AMAT",
      quarter: "Q2 2026",
      epsMin: 2.50,
      epsMax: 3.60,
      revenueMin: 7.5e9,
      revenueMax: 8.2e9,
      hasGuidance: true,
    },
  },
];

// ─── Утилиты ─────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  return `$${n.toFixed(2)}`;
}

let passed = 0;
let failed = 0;

function assert(condition: boolean, msg: string): void {
  if (condition) {
    console.log(`  ✅ ${msg}`);
    passed++;
  } else {
    console.log(`  ❌ ${msg}`);
    failed++;
  }
}

// ─── Запуск тестов ────────────────────────────────────────────────────────────

async function runTests(): Promise<void> {
  console.log("═══════════════════════════════════════════════════");
  console.log("  EARNINGS PARSER — тесты на реальных данных AMAT  ");
  console.log("═══════════════════════════════════════════════════\n");

  for (const tc of TESTS) {
    console.log(`🔍 ${tc.name}`);
    console.log(`   URL: ${tc.url}\n`);

    const t0 = Date.now();
    let result: Awaited<ReturnType<typeof parseFromUrl>>;

    try {
      result = await parseFromUrl(tc.url, tc.isEdgarIndex);
    } catch (err) {
      console.log(`  ❌ Ошибка при запросе: ${(err as Error).message}\n`);
      failed++;
      continue;
    }

    const elapsed = Date.now() - t0;
    const { financials, quarter, fullText } = result;

    console.log(`  ⏱  Парсинг за ${elapsed}ms`);
    console.log(`  📄 Текст: ${fullText.length} символов`);
    console.log(`  📊 EPS: ${financials.eps !== null ? `$${financials.eps}` : "не найден"}`);
    console.log(`  💰 Revenue: ${financials.revenue !== null ? fmt(financials.revenue) : "не найден"}`);
    console.log(`  📅 Quarter: ${quarter ?? "не найден"}`);
    console.log(`  📈 Guidance: ${financials.guidance ? financials.guidance.slice(0, 80) + "..." : "не найден"}`);
    console.log();

    // Проверки
    assert(fullText.length > 500, `текст пресс-релиза получен (${fullText.length} симв.)`);

    assert(
      financials.eps !== null && financials.eps >= tc.expect.epsMin && financials.eps <= tc.expect.epsMax,
      `EPS в диапазоне ${tc.expect.epsMin}–${tc.expect.epsMax} (получен: ${financials.eps})`
    );

    assert(
      financials.revenue !== null &&
        financials.revenue >= tc.expect.revenueMin &&
        financials.revenue <= tc.expect.revenueMax,
      `Revenue в диапазоне ${fmt(tc.expect.revenueMin)}–${fmt(tc.expect.revenueMax)} (получен: ${financials.revenue !== null ? fmt(financials.revenue) : "null"})`
    );

    assert(
      tc.expect.quarter === null || quarter === tc.expect.quarter,
      `Quarter = "${tc.expect.quarter}" (получен: "${quarter}")`
    );

    assert(
      !tc.expect.hasGuidance || financials.guidance !== null,
      `Guidance найден`
    );

    assert(elapsed < 5000, `Парсинг быстрее 5 секунд (${elapsed}ms)`);

    console.log();
  }

  // ─── Итог ──────────────────────────────────────────────────────────────────
  console.log("═══════════════════════════════════════════════════");
  console.log(`  Результат: ${passed} ✅ прошло | ${failed} ❌ провалено`);
  console.log("═══════════════════════════════════════════════════");

  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
