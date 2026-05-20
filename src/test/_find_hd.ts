import "dotenv/config";
import axios from "axios";
import { XMLParser } from "fast-xml-parser";
import RssParser from "rss-parser";
import { HTTP_HEADERS, EDGAR_FEED_URL, RSS_FEEDS } from "../config";

const xmlParser = new XMLParser({ ignoreAttributes: false });
const rss = new RssParser({ timeout: 8000, headers: HTTP_HEADERS });

(async () => {
  console.log("🔍 Ищем HD (Home Depot) во всех источниках...\n");

  // 1. EDGAR 8-K feed
  try {
    const res = await axios.get<string>(EDGAR_FEED_URL, { headers: HTTP_HEADERS, timeout: 6000 });
    const xml = xmlParser.parse(res.data) as Record<string, unknown>;
    const entries = (xml["feed"] as Record<string, unknown>)?.["entry"];
    const list: unknown[] = Array.isArray(entries) ? entries : entries ? [entries] : [];
    const hd = list.filter((e) => {
      const t = String((e as Record<string, unknown>)["title"] ?? "").toLowerCase();
      const s = String((e as Record<string, unknown>)["summary"] ?? "").toLowerCase();
      return t.includes("home depot") || s.includes("home depot");
    });
    console.log(`EDGAR 8-K: ${hd.length} совпадений`);
    hd.forEach((e) => {
      const entry = e as Record<string, unknown>;
      const links = entry["link"];
      const href = (Array.isArray(links) ? links[0] : links) as Record<string, unknown>;
      console.log(`  📄 ${String(entry["title"]).slice(0, 80)}`);
      console.log(`     ${String(href?.["@_href"] ?? "")}`);
    });
  } catch (e: unknown) {
    console.log(`EDGAR: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 2. RSS feeds
  console.log("\nRSS фиды:");
  for (const [name, url] of Object.entries(RSS_FEEDS)) {
    try {
      const feed = await rss.parseURL(url);
      const hd = feed.items.filter((i) => {
        const t = (i.title ?? "").toLowerCase();
        const s = (i.contentSnippet ?? i.content ?? "").toLowerCase();
        return t.includes("home depot") || s.includes("home depot") || t.includes(" hd ") || t.includes("$hd");
      });
      if (hd.length > 0) {
        console.log(`  ✅ [${name}] ${hd.length} совпадений:`);
        hd.forEach((i) => {
          console.log(`     📰 ${i.title?.slice(0, 80)}`);
          console.log(`        ${i.link}`);
        });
      }
    } catch { /* skip */ }
  }

  // 3. EDGAR company search — найдём CIK HD
  console.log("\nEDGAR CIK поиск для HD:");
  try {
    const res = await axios.get<string>(
      "https://www.sec.gov/cgi-bin/browse-edgar?company=&CIK=HD&type=8-K&dateb=&owner=include&count=5&search_text=&action=getcompany&output=atom",
      { headers: HTTP_HEADERS, timeout: 6000, responseType: "text" }
    );
    const xml = xmlParser.parse(res.data) as Record<string, unknown>;
    const feed = xml["feed"] as Record<string, unknown>;
    const entries = feed?.["entry"];
    const list: unknown[] = Array.isArray(entries) ? entries : entries ? [entries] : [];
    list.slice(0, 3).forEach((e) => {
      const entry = e as Record<string, unknown>;
      const links = entry["link"];
      const href = (Array.isArray(links) ? links[0] : links) as Record<string, unknown>;
      console.log(`  📄 ${String(entry["title"] ?? "").slice(0, 70)}`);
      console.log(`     ${String(href?.["@_href"] ?? "")}`);
    });
  } catch (e: unknown) {
    console.log(`EDGAR CIK: ${e instanceof Error ? e.message : String(e)}`);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
