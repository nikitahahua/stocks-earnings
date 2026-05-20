/**
 * Быстрая живая проверка: RSS фиды + EDGAR + FinancialJuice
 * Запуск: npx ts-node src/test/_live_check.ts
 */
import "dotenv/config";
import RssParser from "rss-parser";
import axios from "axios";
import { XMLParser } from "fast-xml-parser";
import { HTTP_HEADERS, RSS_FEEDS, EDGAR_FEED_URL, EDGAR_6K_FEED_URL } from "../config";

const rss = new RssParser({ timeout: 8000, headers: HTTP_HEADERS });
const xmlParser = new XMLParser({ ignoreAttributes: false });

function msk() {
  return new Date().toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow" });
}

async function checkRss(name: string, url: string) {
  const t0 = Date.now();
  try {
    const feed = await rss.parseURL(url);
    const elapsed = Date.now() - t0;
    const latest = feed.items[0];
    console.log(`✅ [${name}] ${feed.items.length} items · ${elapsed}ms`);
    if (latest) console.log(`   📰 ${latest.title?.slice(0, 90)}`);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.log(`❌ [${name}] ${msg}`);
  }
}

async function checkEdgar(label: string, url: string) {
  const t0 = Date.now();
  try {
    const res = await axios.get<string>(url, { headers: HTTP_HEADERS, timeout: 6000 });
    const xml = xmlParser.parse(res.data) as Record<string, unknown>;
    const feed = xml["feed"] as Record<string, unknown> | undefined;
    const entries = feed?.["entry"];
    const list: unknown[] = Array.isArray(entries) ? entries : entries ? [entries] : [];
    const elapsed = Date.now() - t0;
    console.log(`✅ [${label}] ${list.length} filings · ${elapsed}ms`);
    const first = list[0] as Record<string, unknown> | undefined;
    if (first) console.log(`   📄 ${String(first["title"] ?? "").slice(0, 90)}`);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.log(`❌ [${label}] ${msg}`);
  }
}

async function main() {
  console.log(`\n🔍 Live check [${msk()} МСК]\n`);

  console.log("── RSS фиды ──────────────────────────────────────────");
  await Promise.allSettled(
    Object.entries(RSS_FEEDS).map(([name, url]) => checkRss(name, url))
  );

  console.log("\n── SEC EDGAR ─────────────────────────────────────────");
  await Promise.allSettled([
    checkEdgar("EDGAR 8-K", EDGAR_FEED_URL),
    checkEdgar("EDGAR 6-K", EDGAR_6K_FEED_URL),
  ]);

  console.log("\n── FinancialJuice ────────────────────────────────────");
  await checkRss("financialjuice", "https://www.financialjuice.com/feed.ashx?xy=rss");

  console.log("\n✅ Проверка завершена\n");
}

main().catch(e => { console.error(e.message); process.exit(1); });
