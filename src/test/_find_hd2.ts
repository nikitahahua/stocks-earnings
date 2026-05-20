import "dotenv/config";
import axios from "axios";
import * as cheerio from "cheerio";
import { HTTP_HEADERS } from "../config";

(async () => {
  // 1. BusinessWire — HD публикует через них
  console.log("1. BusinessWire поиск HD...");
  try {
    const res = await axios.get<string>(
      "https://www.businesswire.com/news/home/search/?rpc=831&searchTerms=home+depot+quarterly+results&lang=en",
      { headers: HTTP_HEADERS, timeout: 10000, responseType: "text" }
    );
    const $ = cheerio.load(res.data);
    const links: string[] = [];
    $("a").each((_, el) => {
      const href = $(el).attr("href") ?? "";
      const text = $(el).text().toLowerCase();
      if ((text.includes("home depot") || text.includes("quarterly") || text.includes("financial")) && href.includes("businesswire")) {
        links.push(href.startsWith("http") ? href : `https://www.businesswire.com${href}`);
      }
    });
    links.slice(0, 3).forEach(l => console.log("  ", l));
  } catch (e: unknown) {
    console.log("  BW:", e instanceof Error ? e.message : String(e));
  }

  // 2. Home Depot IR прямо
  console.log("\n2. Home Depot IR страница...");
  try {
    const res = await axios.get<string>(
      "https://ir.homedepot.com/news-releases/2026",
      { headers: HTTP_HEADERS, timeout: 10000, responseType: "text" }
    );
    const $ = cheerio.load(res.data);
    const links: string[] = [];
    $("a").each((_, el) => {
      const href = $(el).attr("href") ?? "";
      const text = $(el).text().toLowerCase();
      if (text.includes("quarter") || text.includes("fiscal") || text.includes("earnings") || text.includes("results")) {
        links.push(`https://ir.homedepot.com${href}`);
      }
    });
    links.slice(0, 5).forEach(l => console.log("  ", l));
  } catch (e: unknown) {
    console.log("  IR:", e instanceof Error ? e.message : String(e));
  }

  // 3. GlobeNewswire earnings feed — уже работает
  console.log("\n3. GlobeNewswire earnings feed...");
  try {
    const res = await axios.get<string>(
      "https://www.globenewswire.com/RssFeed/keyword/earnings",
      { headers: HTTP_HEADERS, timeout: 8000, responseType: "text" }
    );
    const items = [...res.data.matchAll(/<link>(https?[^<]+)<\/link>/g)].map(m => m[1]);
    const titles = [...res.data.matchAll(/<title><!\[CDATA\[([^\]]+)\]\]><\/title>/g)].map(m => m[1]);
    titles.forEach((t, i) => {
      if (t.toLowerCase().includes("home depot") || t.toLowerCase().includes(" hd ")) {
        console.log(`  ✅ ${t}`);
        console.log(`     ${items[i + 1] ?? ""}`);
      }
    });
  } catch (e: unknown) {
    console.log("  GNW:", e instanceof Error ? e.message : String(e));
  }

  // 4. SEC EDGAR напрямую по CIK HD = 0000354950
  console.log("\n4. EDGAR прямой поиск HD (CIK=354950)...");
  try {
    const res = await axios.get<string>(
      "https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000354950&type=8-K&dateb=&owner=include&count=5&search_text=&output=atom",
      { headers: HTTP_HEADERS, timeout: 8000, responseType: "text" }
    );
    const links = [...res.data.matchAll(/<link[^>]*href="([^"]+filing-index[^"]+)"/g)].map(m => m[1]);
    links.slice(0, 3).forEach(l => console.log("  ", l));
  } catch (e: unknown) {
    console.log("  EDGAR:", e instanceof Error ? e.message : String(e));
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
