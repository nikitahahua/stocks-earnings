/**
 * Тест отправки реального отчёта AMAT в Discord
 * Запуск: npx ts-node src/test/discord.test.ts
 */
import "dotenv/config";
import { sendToDiscord, sendCatalystToDiscord } from "../discordClient";
import { EarningsReport, CatalystReport } from "../types";

async function run(): Promise<void> {
  console.log("📤 Отправка тестовых сообщений в Discord...\n");

  // ─── 1. Earnings отчёт — AMAT Q2 2026 ─────────────────────────────────────
  const earningsReport: EarningsReport = {
    ticker: "AMAT",
    company: "Applied Materials Inc.",
    quarter: "Q2 2026",
    financials: {
      eps: 2.86,
      epsNonGaap: 3.22,
      revenue: 7.91e9,
      revenueYoY: 7,
      guidance: "Q3 2026: Revenue $8.95B ±$500M, Non-GAAP EPS $3.36 ±$0.20 (рост ~36% г/г)",
    },
    epsEstimate: 2.68,
    revenueEstimate: 7.68e9,
    expectedMove: "±5.0% — ±7.0%",
    source: "globenewswire",
    publishedAt: new Date("2026-05-14T20:00:00Z"),
    pressReleaseUrl:
      "https://www.globenewswire.com/news-release/2026/05/14/3295316/0/en/Applied-Materials-Announces-Second-Quarter-2026-Results.html",
    fullText:
      `Applied Materials, Inc. today reported results for its second quarter ended April 27, 2026.

Second Quarter Results:
Net revenue: $7.91 billion (record), up 7% year over year
Non-GAAP gross margin: 49.9%
Non-GAAP operating income: $2.52 billion, or 31.9% of revenue
Non-GAAP earnings per share (EPS): $2.86, up from $2.09 prior year (GAAP EPS: $3.51)
GAAP operating income: $2.18 billion

Dividend increased 15% — ninth consecutive year of increases.

Third Quarter Outlook:
Net revenue: approximately $8.95 billion ±$500 million
Non-GAAP EPS: approximately $3.36 ±$0.20
Semiconductor equipment business expected to grow more than 30% in calendar 2026.`,
  };

  await sendToDiscord(earningsReport);
  console.log("✅ Earnings embed отправлен\n");

  // Небольшая пауза чтобы не попасть под rate limit Discord (5 msg / 2 sec)
  await new Promise((r) => setTimeout(r, 1000));

  // ─── 2. Analyst upgrade — Wedbush на Oracle (как 13 мая) ──────────────────
  const catalystUpgrade: CatalystReport = {
    ticker: "ORCL",
    company: "Oracle Corporation",
    catalystType: "price_target_change",
    headline: "Wedbush raises Oracle price target to $275 from $225, maintains Outperform",
    detail:
      "Wedbush analyst Dan Ives raised his price target on Oracle to $275 from $225, reaffirming Outperform. " +
      "Oracle's backlog grew to $553B (+438% YoY), including a $300B cloud contract with OpenAI. " +
      "OCI revenue +84% YoY to $4.88B. Market is misreading capex cycle as risk — it is contract-backed confirmed demand.",
    source: "benzinga_ratings",
    publishedAt: new Date("2026-05-13T13:30:00Z"),
    url: "https://www.benzinga.com/analyst-ratings/orcl",
  };

  await sendCatalystToDiscord(catalystUpgrade);
  console.log("✅ Analyst upgrade embed отправлен\n");

  await new Promise((r) => setTimeout(r, 1000));

  // ─── 3. Government contract — Oracle Pentagon (как 1 мая) ─────────────────
  const catalystContract: CatalystReport = {
    ticker: "ORCL",
    company: "Oracle Corporation",
    catalystType: "government_contract",
    headline: "Oracle Secures Pentagon Clearance for Classified AI Networks (IL6/IL7)",
    detail:
      "DoD announced Oracle as one of 8 firms cleared to deploy AI on classified networks at IL6/IL7 levels. " +
      "Oracle operates 10 government-dedicated cloud regions supporting Top Secret and SAP workloads. " +
      "Акция выросла ~6% после объявления.",
    source: "nasdaq_news",
    publishedAt: new Date("2026-05-01T14:00:00Z"),
    url: "https://www.oracle.com/news/announcement/the-department-of-war-announces-agreement-with-oracle-2026-05-01/",
  };

  await sendCatalystToDiscord(catalystContract);
  console.log("✅ Government contract embed отправлен\n");

  console.log("═══════════════════════════════════════════════════");
  console.log("  Все тестовые сообщения отправлены в Discord ✅   ");
  console.log("═══════════════════════════════════════════════════");
}

run().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
