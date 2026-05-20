import "dotenv/config";
import axios from "axios";
import RssParser from "rss-parser";
import { HTTP_HEADERS } from "../config";

const rss = new RssParser({ timeout: 8000, headers: HTTP_HEADERS });

const candidates: Record<string, string> = {
  // RSS варианты
  "rss_original":     "https://www.nasdaq.com/feed/nasdaq-original/rss.xml",
  "rss_press":        "https://www.nasdaq.com/feed/rssoutput.aspx?cat=earningsreports",
  "rss_earnings":     "https://www.nasdaq.com/feed/rssoutput.aspx?cat=earnings",
  "rss_news":         "https://www.nasdaq.com/feed/rssoutput.aspx?cat=news",
  // API эндпоинты
  "api_earnings":     "https://api.nasdaq.com/api/calendar/earnings?date=2026-05-19",
  "api_news":         "https://api.nasdaq.com/api/news/articles?type=press_release&limit=20",
  "api_quotes":       "https://api.nasdaq.com/api/quote/NVDA/info?assetClass=stocks",
  // Пресс-релизы напрямую
  "press_releases":   "https://www.nasdaq.com/news-and-insights/topic/press-releases",
};

(async () => {
  const results = await Promise.allSettled(
    Object.entries(candidates).map(async ([name, url]) => {
      const r = await axios.get<string>(url, {
        headers: { ...HTTP_HEADERS, Accept: "application/json, text/xml, */*" },
        timeout: 7000,
        validateStatus: () => true,
        responseType: "text",
      });
      const preview = r.data.slice(0, 150).replace(/\s+/g, " ").trim();
      return { name, status: r.status, preview };
    })
  );

  for (const r of results) {
    if (r.status === "fulfilled") {
      const { name, status, preview } = r.value;
      const icon = status === 200 ? "✅" : "❌";
      console.log(`${icon} [${status}] ${name}`);
      if (status === 200) console.log(`   ${preview}`);
    }
  }

  // Отдельно проверим RSS парсером те что вернули 200
  console.log("\n── RSS parse attempt ─────────────────────────────────");
  for (const url of [
    "https://www.nasdaq.com/feed/nasdaq-original/rss.xml",
    "https://www.nasdaq.com/feed/rssoutput.aspx?cat=earningsreports",
  ]) {
    try {
      const feed = await rss.parseURL(url);
      console.log(`✅ ${url.split("/").pop()} — ${feed.items.length} items`);
      feed.items.slice(0, 3).forEach(i => console.log(`   • ${i.title?.slice(0, 80)}`));
    } catch (e: unknown) {
      console.log(`❌ ${url.split("/").pop()}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
})().catch(e => { console.error(e.message); process.exit(1); });
