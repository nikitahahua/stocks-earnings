/**
 * E2E тест парсинга пресс-релизов.
 * Проверяет что парсер находит значения (не null), не хардкодит конкретные числа.
 *
 * Запуск: npm run test:nvda-parse
 */

import { parseFromUrl, extractEps } from "../earningsParser";

// ─── Секция 1: Unit-тесты форматов EPS (без HTTP) ─────────────────────────────

interface EpsCase {
  text: string;
  expected: number;
}

const EPS_UNIT_CASES: EpsCase[] = [
  // Положительные
  { text: "GAAP and non-GAAP earnings per diluted share were $1.76 and $1.62, respectively.", expected: 1.76 },
  { text: "Diluted earnings per common share $ 1.02", expected: 1.02 },
  { text: "EPS: $2.35", expected: 2.35 },
  { text: "diluted EPS $0.89", expected: 0.89 },
  { text: "$3.14 per diluted share", expected: 3.14 },
  // Убыток — "loss" формат
  { text: "net loss per diluted share was $0.45", expected: -0.45 },
  { text: "Net loss per diluted share of $1.23", expected: -1.23 },
  { text: "diluted net loss per common share of $0.08", expected: -0.08 },
  { text: "loss per share of $0.33", expected: -0.33 },
  // Убыток — скобки (бухгалтерский стандарт)
  { text: "($0.15) per diluted share", expected: -0.15 },
  { text: "( $2.01 ) per diluted common share", expected: -2.01 },
  // Убыток — дефис
  { text: "-$0.22 per diluted share", expected: -0.22 },
  { text: "EPS: -$0.05", expected: -0.05 },
];

function runUnitTests(): boolean {
  console.log("\n══════════════════════════════════════════════════════════");
  console.log("  Секция 1 — Unit-тесты форматов EPS (без HTTP)");
  console.log("══════════════════════════════════════════════════════════");

  let passed = 0;
  let failed = 0;

  for (const tc of EPS_UNIT_CASES) {
    const result = extractEps(tc.text);
    const ok = result !== null && Math.abs(result - tc.expected) < 0.001;
    console.log(`  ${ok ? "✅" : "❌"} expected=${tc.expected}  got=${result ?? "null"}`);
    if (!ok) {
      console.log(`     текст: "${tc.text}"`);
      failed++;
    } else {
      passed++;
    }
  }

  console.log(`\n  Итог: ${passed}/${EPS_UNIT_CASES.length} прошло`);
  return failed === 0;
}

// ─── Секция 2: E2E — проверяем что парсер находит поля ────────────────────────

interface E2ECase {
  label: string;
  url: string;
  // Консенсус-оценки аналитиков на момент отчёта (внешние данные, не из пресс-релиза)
  estimates?: {
    eps?: number;
    revenue?: number;
  };
  checks: {
    eps?: "positive" | "negative" | "any";
    epsNonGaap?: boolean;
    revenue?: boolean;
    revenueYoY?: boolean;
    quarter?: boolean;
  };
}

const E2E_CASES: E2ECase[] = [
  {
    label: "NVDA Q4 FY2026 — прибыль",
    url: "https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-fourth-quarter-and-fiscal-2026",
    estimates: { eps: 1.67, revenue: 58_100_000_000 },
    checks: { eps: "positive", epsNonGaap: true, revenue: true, revenueYoY: true, quarter: true },
  },
  {
    label: "NVDA Q3 FY2026 — прибыль",
    url: "https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-third-quarter-fiscal-2026",
    estimates: { eps: 0.75, revenue: 45_000_000_000 },
    checks: { eps: "positive", revenue: true, revenueYoY: true, quarter: true },
  },
];

function fmt(n: number | null): string {
  if (n === null) return "null";
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
  return `$${n}`;
}

function beatMissStr(actual: number | null, estimate: number | null, isEps: boolean): string {
  if (actual === null || estimate === null || estimate === 0) return "";
  const delta = actual - estimate;
  const pct = (delta / Math.abs(estimate)) * 100;
  const sign = delta >= 0 ? "+" : "";
  const icon = delta >= 0 ? "✅ BEAT" : "❌ MISS";
  const deltaStr = isEps ? `${sign}$${Math.abs(delta).toFixed(2)}` : `${sign}${fmt(delta)}`;
  return ` ${icon} ${deltaStr} (${sign}${pct.toFixed(1)}%)`;
}

async function runE2ECase(tc: E2ECase): Promise<boolean> {
  console.log(`\n  ─── ${tc.label} ───`);
  console.log(`  URL: ${tc.url}`);

  const t0 = Date.now();
  let passed = true;

  try {
    const { financials, quarter } = await parseFromUrl(tc.url, false);
    console.log(`  ⏱  ${Date.now() - t0}ms`);

    // EPS
    if (tc.checks.eps) {
      const found = financials.eps !== null;
      const signOk =
        tc.checks.eps === "any" ? true :
        tc.checks.eps === "positive" ? (financials.eps ?? 0) > 0 :
        (financials.eps ?? 0) < 0;
      const ok = found && signOk;
      const estStr = tc.estimates?.eps != null ? ` vs est $${tc.estimates.eps}` : "";
      const bm = beatMissStr(financials.eps, tc.estimates?.eps ?? null, true);
      console.log(`  📊 EPS (GAAP): ${financials.eps !== null ? `$${financials.eps}` : "null"}${estStr}${bm}  ${ok ? "✅" : "❌"}`);
      if (!ok) { passed = false; console.log(`     ⚠️  EPS не найден`); }
    }

    // Non-GAAP EPS
    if (tc.checks.epsNonGaap) {
      const ok = financials.epsNonGaap !== null;
      console.log(`  📊 EPS Non-GAAP: ${financials.epsNonGaap !== null ? `$${financials.epsNonGaap}` : "null"}  ${ok ? "✅" : "❌"}`);
      if (!ok) passed = false;
    }

    // Revenue
    if (tc.checks.revenue) {
      const ok = financials.revenue !== null;
      const estStr = tc.estimates?.revenue != null ? ` vs est ${fmt(tc.estimates.revenue)}` : "";
      const bm = beatMissStr(financials.revenue, tc.estimates?.revenue ?? null, false);
      console.log(`  💰 Revenue: ${fmt(financials.revenue)}${estStr}${bm}  ${ok ? "✅" : "❌"}`);
      if (!ok) passed = false;
    }

    // YoY
    if (tc.checks.revenueYoY) {
      const ok = financials.revenueYoY !== null;
      console.log(`  📈 Revenue YoY: ${financials.revenueYoY !== null ? `+${financials.revenueYoY.toFixed(0)}%` : "null"}  ${ok ? "✅" : "❌"}`);
      if (!ok) passed = false;
    }

    // Quarter
    if (tc.checks.quarter) {
      const ok = quarter !== null;
      console.log(`  📅 Quarter: ${quarter ?? "null"}  ${ok ? "✅" : "❌"}`);
      if (!ok) passed = false;
    }

    // Guidance всегда выводим информационно
    if (financials.guidance) {
      console.log(`  🗓  Guidance: ${financials.guidance.slice(0, 120)}...`);
    }

  } catch (err) {
    console.log(`  ❌ Ошибка: ${err}`);
    passed = false;
  }

  console.log(`  ${passed ? "✅ PASSED" : "❌ FAILED"}`);
  return passed;
}

async function runE2ETests(): Promise<boolean> {
  console.log("\n══════════════════════════════════════════════════════════");
  console.log("  Секция 2 — E2E: парсер находит поля (не null)");
  console.log("══════════════════════════════════════════════════════════");

  let allPassed = true;
  for (const tc of E2E_CASES) {
    const ok = await runE2ECase(tc);
    if (!ok) allPassed = false;
  }
  return allPassed;
}

async function main() {
  const unitOk = runUnitTests();
  const e2eOk = await runE2ETests();
  const allOk = unitOk && e2eOk;

  console.log("\n══════════════════════════════════════════════════════════");
  console.log(allOk ? "  ✅ Все тесты прошли" : "  ❌ Есть провалы — см. диагностику выше");
  console.log("══════════════════════════════════════════════════════════\n");

  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
