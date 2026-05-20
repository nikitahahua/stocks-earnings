/**
 * E2E тест — реальные условия
 * Запуск:       npm run test:e2e
 * С Discord:    SEND=1 npm run test:e2e
 *
 * Phase 1 — Connectivity: все источники данных
 * Phase 2 — Calendar: кто отчитывается сегодня
 * Phase 3 — EDGAR company search: ищем сегодняшние 8-K/6-K для ADI и BZ
 * Phase 4 — Parse pipeline: парсим реальный отчёт
 * Phase 5 — Live monitor snapshot: 20 сек живых мониторов
 * Phase 6 — Discord send (SEND=1)
 */

import "dotenv/config";
import axios from "axios";
import RssParser from "rss-parser";
import { XMLParser } from "fast-xml-parser";
import {
  HTTP_HEADERS,
  EDGAR_HTTP_HEADERS,
  RSS_FEEDS,
  EDGAR_FEED_URL,
  EDGAR_6K_FEED_URL,
} from "../config";
import { FJ_FEED_URL } from "../monitors/financialjuice";
import { fetchEarningsCalendar } from "../calendarFetcher";
import { parseFromUrl } from "../earningsParser";
import { sendToDiscord } from "../discordClient";
import { EdgarMonitor, EdgarHit } from "../monitors/edgar";
import { RssMonitor, RssHit } from "../monitors/rss";
import { FinancialJuiceMonitor, FjEarningsHit } from "../monitors/financialjuice";
import { EarningsReport, WatchlistEntry } from "../types";
import { TickerMatcher } from "../tickerMatcher";

const SEND = process.env["SEND"] === "1";
const TODAY = new Date().toISOString().slice(0, 10);

const xmlParser = new XMLParser({ ignoreAttributes: false, processEntities: false });
const rssParser = new RssParser({ timeout: 8000, headers: HTTP_HEADERS });

function hr(title: string): void {
  console.log(`\n${"═".repeat(58)}`);
  console.log(`  ${title}`);
  console.log("═".repeat(58));
}

function msk(): string {
  return new Date().toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow" });
}

function fmtMoney(n: number): string {
  if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9)  return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6)  return `$${(n / 1e6).toFixed(1)}M`;
  return `$${n.toFixed(2)}`;
}

// ─── Phase 1: Connectivity ────────────────────────────────────────────────────

async function checkRss(name: string, url: string): Promise<boolean> {
  const t0 = Date.now();
  try {
    const feed = await rssParser.parseURL(url);
    console.log(`  ✅ [${name}] ${feed.items.length} items · ${Date.now() - t0}ms`);
    const latest = feed.items[0];
    if (latest?.title) console.log(`     📰 ${latest.title.slice(0, 80)}`);
    return true;
  } catch (e: unknown) {
    console.log(`  ❌ [${name}] ${e instanceof Error ? e.message : String(e)} · ${Date.now() - t0}ms`);
    return false;
  }
}

async function checkEdgar(label: string, url: string): Promise<boolean> {
  const t0 = Date.now();
  try {
    const res = await axios.get<string>(url, { headers: EDGAR_HTTP_HEADERS, timeout: 7000 });
    const xml = xmlParser.parse(res.data) as Record<string, unknown>;
    const feed = xml["feed"] as Record<string, unknown> | undefined;
    const entries = feed?.["entry"];
    const list: unknown[] = Array.isArray(entries) ? entries : entries ? [entries] : [];
    console.log(`  ✅ [${label}] ${list.length} filings · ${Date.now() - t0}ms`);
    const first = list[0] as Record<string, unknown> | undefined;
    if (first) console.log(`     📄 ${String(first["title"] ?? "").slice(0, 80)}`);
    return true;
  } catch (e: unknown) {
    console.log(`  ❌ [${label}] ${e instanceof Error ? e.message : String(e)} · ${Date.now() - t0}ms`);
    return false;
  }
}

async function phase1(): Promise<void> {
  hr("Phase 1 — Connectivity");

  const checks: Promise<boolean>[] = [
    ...Object.entries(RSS_FEEDS).map(([name, url]) => checkRss(name, url)),
    checkEdgar("EDGAR 8-K", EDGAR_FEED_URL),
    checkEdgar("EDGAR 6-K", EDGAR_6K_FEED_URL),
    checkRss("financialjuice", FJ_FEED_URL),
  ];

  const results = await Promise.allSettled(checks);
  const ok = results.filter(r => r.status === "fulfilled" && r.value === true).length;
  console.log(`\n  Итог connectivity: ${ok}/${results.length} источников доступны`);
}

// ─── Phase 2: Earnings Calendar ───────────────────────────────────────────────

async function phase2(): Promise<Map<string, WatchlistEntry>> {
  hr("Phase 2 — Earnings Calendar");
  const watchlist = await fetchEarningsCalendar();
  console.log(`  Всего в watchlist: ${watchlist.size} компаний\n`);

  const keyTickers = ["ADI", "BZ", "NVDA"];
  for (const ticker of keyTickers) {
    const e = watchlist.get(ticker);
    if (e) {
      console.log(`  ✅ ${ticker.padEnd(6)} ${e.reportTime.padEnd(5)} eps=${String(e.epsEstimate ?? "N/A").padEnd(6)} ${e.company}`);
    } else {
      console.log(`  ❌ ${ticker} — отсутствует в watchlist`);
    }
  }

  // Диагностика: проверяем что TickerMatcher распознаёт ADI и BZ по названию компании
  console.log("\n  ── TickerMatcher диагностика ──");
  const matcher = new TickerMatcher();
  matcher.update(watchlist);
  const matchTests = [
    { text: "Analog Devices Inc. reports second quarter 2026 results", expected: "ADI" },
    { text: "$ADI Q2 2026 EPS beats estimates", expected: "ADI" },
    { text: "KANZHUN LIMITED announces results", expected: "BZ" },
    { text: "NVIDIA reports earnings after market close", expected: "NVDA" },
  ];
  for (const { text, expected } of matchTests) {
    const found = matcher.match(text);
    const ok = found === expected;
    console.log(`  ${ok ? "✅" : "❌"} "${text.slice(0, 55)}" → ${found ?? "null"}${!ok ? ` (ожидали ${expected})` : ""}`);
  }

  return watchlist;
}

// ─── Phase 3: EDGAR Company Filing Search ────────────────────────────────────

interface FilingResult {
  ticker: string;
  filingType: string;
  filedToday: boolean;
  filingDate: string;
  indexUrl: string;
}

const EARNINGS_TITLE_WORDS = ["result", "earning", "financial", "revenue", "quarter", "fiscal", "interim"];

function isEarningsFiling(title: string, summary: string): boolean {
  const t = (title + " " + summary).toLowerCase();
  return EARNINGS_TITLE_WORDS.some(w => t.includes(w));
}

async function findLatestFiling(
  ticker: string,
  filingType: "8-K" | "6-K"
): Promise<FilingResult | null> {
  // Берём 10 последних — 6-K часто включает нон-earnings (share transactions, etc.)
  const url =
    `https://www.sec.gov/cgi-bin/browse-edgar` +
    `?company=&CIK=${ticker}&type=${filingType}&dateb=&owner=include&count=10` +
    `&search_text=&action=getcompany&output=atom`;

  try {
    const res = await axios.get<string>(url, {
      headers: EDGAR_HTTP_HEADERS,
      timeout: 8000,
      responseType: "text",
    });

    const xml = xmlParser.parse(res.data) as Record<string, unknown>;
    const feed = xml["feed"] as Record<string, unknown> | undefined;
    const entries = feed?.["entry"];
    const list: unknown[] = Array.isArray(entries) ? entries : entries ? [entries] : [];

    if (list.length === 0) {
      console.log(`  ⚠️  ${ticker} (${filingType}) — нет filings в EDGAR ответе`);
      return null;
    }

    // Для 6-K: сначала ищем earnings-related среди последних 10, затем берём первый попавшийся
    const candidates = list as Record<string, unknown>[];
    const earningsEntry = filingType === "6-K"
      ? (candidates.find(e => isEarningsFiling(String(e["title"] ?? ""), String(e["summary"] ?? ""))) ?? candidates[0])
      : candidates[0];

    const updated = String(earningsEntry["updated"] ?? "");
    const filingDate = updated.slice(0, 10);
    const filedToday = filingDate === TODAY;
    const title = String(earningsEntry["title"] ?? "").slice(0, 70);

    // Извлекаем URL filing index из link[@href]
    const links = earningsEntry["link"];
    const linkArr = Array.isArray(links) ? links : [links];
    const href = String((linkArr[0] as Record<string, unknown>)?.["@_href"] ?? "");
    const indexUrl = href.startsWith("http") ? href : `https://www.sec.gov${href}`;

    const icon = filedToday ? "✅" : "⚠️ ";
    const earningsTag = filingType === "6-K" && isEarningsFiling(title, "") ? " [earnings]" : "";
    console.log(`  ${icon} ${ticker} (${filingType}) | filed: ${filingDate}${filedToday ? " (сегодня ✓)" : ` ≠ ${TODAY}`}${earningsTag}`);
    console.log(`     title: ${title}`);
    console.log(`     index: ${indexUrl.slice(0, 95)}`);

    if (!filedToday) {
      if (filingType === "6-K") {
        console.log(`     INFO: earnings 6-K за ${filingDate}. Если сегодня BMO — возможно ещё не подан.`);
      } else {
        console.log(`     ВНИМАНИЕ: ${filingType} за ${filingDate}, не за сегодня.`);
      }
    }

    return { ticker, filingType, filedToday, filingDate, indexUrl };
  } catch (e: unknown) {
    console.log(`  ❌ ${ticker} (${filingType}) — ошибка: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

async function phase3(): Promise<FilingResult[]> {
  hr("Phase 3 — EDGAR Company Filing Search");
  console.log(`  Ищем последние filings для ADI (8-K) и BZ (6-K)\n`);
  console.log(`  Ожидаем дату: ${TODAY}\n`);

  // ADI = US компания → 8-K
  // BZ = KANZHUN (Cayman Islands ADR) → 6-K
  // NVDA = US компания → 8-K (отчитывается AMC сегодня, верифицируем CIK и доступность)
  // Задержка 300ms между запросами — не получить 429 от SEC
  const adiResult = await findLatestFiling("ADI", "8-K");
  await new Promise(r => setTimeout(r, 300));
  const bzResult = await findLatestFiling("BZ", "6-K");
  await new Promise(r => setTimeout(r, 300));
  console.log("\n  [NVDA] Верификация CIK и доступности EDGAR:");
  const nvdaResult = await findLatestFiling("NVDA", "8-K");

  const results: FilingResult[] = [];
  if (adiResult) results.push(adiResult);
  if (bzResult) results.push(bzResult);

  if (results.length === 0) {
    console.log("\n  ❌ Ни один filing не найден — проверьте SEC доступность и тикеры");
  }

  return results;
}

// ─── Phase 4: Full Parse Pipeline ────────────────────────────────────────────

async function parseAndDisplay(
  filing: FilingResult,
  watchlist: Map<string, WatchlistEntry>
): Promise<EarningsReport | null> {
  const entry = watchlist.get(filing.ticker);
  const t0 = Date.now();

  console.log(`\n  ─── ${filing.ticker} (${filing.filingType}) ───`);
  console.log(`  index URL: ${filing.indexUrl.slice(0, 90)}`);

  let parsed: Awaited<ReturnType<typeof parseFromUrl>>;
  try {
    parsed = await parseFromUrl(filing.indexUrl, true);
  } catch (e: unknown) {
    console.log(`  ❌ parseFromUrl ошибка: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }

  const ms = Date.now() - t0;
  const { financials, fullText, pressReleaseUrl, quarter } = parsed;

  console.log(`  ⏱  ${ms}ms | текст: ${fullText.length} симв`);
  console.log(`  📅 Quarter: ${quarter ?? "❌ не найден"}`);
  console.log(`  📄 pressReleaseUrl: ${pressReleaseUrl.slice(0, 90)}`);

  // EPS
  if (financials.eps !== null) {
    const est = entry?.epsEstimate ?? null;
    if (est !== null) {
      const diff = ((financials.eps - est) / Math.abs(est)) * 100;
      const verdict = diff >= 0 ? `✅ BEAT +${diff.toFixed(1)}%` : `❌ MISS ${diff.toFixed(1)}%`;
      console.log(`  📊 EPS: $${financials.eps.toFixed(2)} (est $${est}) — ${verdict}`);
    } else {
      console.log(`  📊 EPS: $${financials.eps.toFixed(2)} (estimate не задан)`);
    }
  } else {
    console.log(`  📊 EPS: ❌ не найден`);
    if (fullText.length > 0) {
      // Ищем ближайший контекст вокруг "diluted" или "per share" в полном тексте
      const kw = ["per diluted share", "diluted common share", "earnings per share", "diluted earnings", "loss per share", "per ADS", "per ads"];
      let found = false;
      for (const k of kw) {
        const idx = fullText.toLowerCase().indexOf(k);
        if (idx !== -1) {
          console.log(`     Контекст "${k}" (pos ${idx}):`);
          console.log(`     "${fullText.slice(Math.max(0, idx - 60), idx + 120)}"`);
          found = true;
          break;
        }
      }
      if (!found) {
        console.log(`     Диагностика — первые 500 симв:`);
        console.log(`     "${fullText.slice(0, 500)}"`);
      }
    } else {
      console.log(`     КРИТИЧНО: fullText пустой — exhibit 99.1 не найден или fetch упал`);
    }
  }

  // Revenue
  if (financials.revenue !== null) {
    const est = entry?.revenueEstimate ?? null;
    if (est !== null) {
      const diff = ((financials.revenue - est) / Math.abs(est)) * 100;
      const verdict = diff >= 0 ? `✅ BEAT +${diff.toFixed(1)}%` : `❌ MISS ${diff.toFixed(1)}%`;
      console.log(`  💰 Revenue: ${fmtMoney(financials.revenue)} (est ${fmtMoney(est)}) — ${verdict}`);
    } else {
      console.log(`  💰 Revenue: ${fmtMoney(financials.revenue)} (estimate не задан)`);
    }
  } else {
    console.log(`  💰 Revenue: ❌ не найден`);
  }

  // Guidance
  if (financials.guidance) {
    console.log(`  📈 Guidance: ${financials.guidance.slice(0, 130)}...`);
  } else {
    console.log(`  📈 Guidance: не найден`);
  }

  const report: EarningsReport = {
    ticker: filing.ticker,
    company: entry?.company ?? filing.ticker,
    quarter,
    financials,
    epsEstimate: entry?.epsEstimate ?? null,
    revenueEstimate: entry?.revenueEstimate ?? null,
    expectedMove: entry?.expectedMove ?? null,
    source: "edgar",
    publishedAt: new Date(),
    pressReleaseUrl,
    fullText,
  };

  return report;
}

async function phase4(
  filings: FilingResult[],
  watchlist: Map<string, WatchlistEntry>
): Promise<EarningsReport[]> {
  hr("Phase 4 — Full Parse Pipeline");

  if (filings.length === 0) {
    console.log("  ⚠️  Нет filings для парсинга (Phase 3 вернула пусто)");
    return [];
  }

  const reports: EarningsReport[] = [];
  for (const filing of filings) {
    const report = await parseAndDisplay(filing, watchlist);
    if (report) reports.push(report);
  }

  return reports;
}

// ─── Phase 5: Live Monitor Snapshot (20 seconds) ──────────────────────────────

async function phase5(watchlist: Map<string, WatchlistEntry>): Promise<void> {
  hr("Phase 5 — Live Monitor Snapshot (20 секунд)");
  console.log("  Запускаем EDGAR + RSS + FJ мониторы...\n");

  const edgar = new EdgarMonitor();
  const rss = new RssMonitor();
  const fj = new FinancialJuiceMonitor();

  edgar.updateWatchlist(watchlist);
  rss.updateWatchlist(watchlist);
  fj.updateWatchlist(watchlist);

  const hits: string[] = [];

  edgar.on("hit", (hit: EdgarHit) => {
    console.log(`  🔔 EDGAR: ${hit.ticker} — ${hit.companyName} | ${hit.filingIndexUrl.slice(0, 65)}`);
    hits.push(`EDGAR:${hit.ticker}`);
  });

  rss.on("hit", (hit: RssHit) => {
    console.log(`  🔔 RSS [${hit.source}]: ${hit.ticker} — ${hit.title.slice(0, 65)}`);
    hits.push(`RSS:${hit.ticker}`);
  });

  fj.on("hit", (hit: FjEarningsHit) => {
    console.log(`  🔔 FJ: ${hit.ticker} — ${hit.headline.slice(0, 70)}`);
    hits.push(`FJ:${hit.ticker}`);
  });

  console.log("  [EDGAR] Резолвим CIK-индекс...");
  await edgar.resolveCiks();
  console.log("  [EDGAR] CIK готов\n");

  edgar.start();
  rss.start();
  fj.start();

  // Считаем секунды
  const interval = setInterval(() => {
    process.stdout.write(".");
  }, 2000);

  await new Promise(r => setTimeout(r, 20_000));

  clearInterval(interval);
  process.stdout.write("\n");

  edgar.stop();
  rss.stop();
  fj.stop();

  console.log(`\n  За 20 сек зафиксировано хитов: ${hits.length}`);
  if (hits.length === 0) {
    console.log("  ℹ️  0 хитов — нормально: BMO компании уже отчитались, AMC ещё нет.");
  } else {
    for (const h of hits) console.log(`    • ${h}`);
  }
}

// ─── Phase 6: Discord Send ────────────────────────────────────────────────────

async function phase6(reports: EarningsReport[]): Promise<void> {
  hr("Phase 6 — Discord Send");

  if (!SEND) {
    console.log("  ⏭️  Пропущено. Для реальной отправки запустите:");
    console.log("     SEND=1 npm run test:e2e");
    return;
  }

  if (reports.length === 0) {
    console.log("  ⚠️  Нет отчётов для отправки (Phase 4 не спарсила ни одного)");
    return;
  }

  for (const report of reports) {
    console.log(`  📤 Отправляем ${report.ticker} в Discord...`);
    try {
      await sendToDiscord(report);
      console.log(`  ✅ ${report.ticker} — отправлено`);
    } catch (e: unknown) {
      console.log(`  ❌ ${report.ticker} — ошибка отправки: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n${"═".repeat(58)}`);
  console.log(`  E2E TEST — реальные условия [${msk()} МСК]`);
  console.log(`  Дата: ${TODAY}`);
  console.log(`  BMO уже: ADI (Analog Devices), BZ (KANZHUN)`);
  console.log(`  AMC сегодня: NVDA (NVIDIA)`);
  console.log("═".repeat(58));

  await phase1();
  const watchlist = await phase2();
  const filings = await phase3();
  const reports = await phase4(filings, watchlist);
  await phase5(watchlist);
  await phase6(reports);

  console.log(`\n${"═".repeat(58)}`);
  console.log(`  ✅ E2E тест завершён [${msk()} МСК]`);
  console.log("═".repeat(58) + "\n");
}

main().catch(e => {
  console.error("\nFatal:", e);
  process.exit(1);
});
