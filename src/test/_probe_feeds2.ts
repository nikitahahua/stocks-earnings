import "dotenv/config";
import RssParser from "rss-parser";
import { HTTP_HEADERS } from "../config";

const rss = new RssParser({ timeout: 8000, headers: HTTP_HEADERS });

const candidates: Record<string, string> = {
  "gnw_subj_6 (Financial Services?)": "https://www.globenewswire.com/RssFeed/subjectcode/6",
  "gnw_subj_1 (?)":                   "https://www.globenewswire.com/RssFeed/subjectcode/1",
  "gnw_keyword_earnings":             "https://www.globenewswire.com/RssFeed/keyword/earnings",
  "nasdaq_original":                  "https://www.nasdaq.com/feed/nasdaq-original/rss.xml",
};

(async () => {
  for (const [name, url] of Object.entries(candidates)) {
    try {
      const feed = await rss.parseURL(url);
      console.log(`\n✅ ${name} — ${feed.items.length} items`);
      feed.items.slice(0, 3).forEach(item =>
        console.log(`   • ${item.title?.slice(0, 90)}`)
      );
    } catch (e: unknown) {
      console.log(`\n❌ ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
})().catch(e => { console.error(e.message); process.exit(1); });
