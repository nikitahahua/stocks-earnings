import "dotenv/config";
import axios from "axios";
import { HTTP_HEADERS } from "../config";

const candidates: Record<string, string> = {
  // GlobeNewswire subject codes
  gnw_subj_EPS:     "https://www.globenewswire.com/RssFeed/subjectcode/EPS",
  gnw_subj_eps:     "https://www.globenewswire.com/RssFeed/subjectcode/eps",
  gnw_subj_6:       "https://www.globenewswire.com/RssFeed/subjectcode/6",
  gnw_subj_1:       "https://www.globenewswire.com/RssFeed/subjectcode/1",
  gnw_keyword:      "https://www.globenewswire.com/RssFeed/keyword/earnings",
  gnw_rss_list:     "https://www.globenewswire.com/Rss/List",
  // NASDAQ alternatives
  nasdaq_articles:  "https://www.nasdaq.com/articles/rss.xml",
  nasdaq_original:  "https://www.nasdaq.com/feed/nasdaq-original/rss.xml",
  nasdaq_news:      "https://www.nasdaq.com/news/rss.aspx",
  nasdaq_press:     "https://www.nasdaq.com/press-release/rss.xml",
};

(async () => {
  const results = await Promise.allSettled(
    Object.entries(candidates).map(async ([name, url]) => {
      const r = await axios.get<string>(url, {
        headers: HTTP_HEADERS,
        timeout: 7000,
        validateStatus: () => true,
        responseType: "text",
      });
      const preview = r.data.slice(0, 120).replace(/\s+/g, " ");
      return { name, status: r.status, preview };
    })
  );

  for (const r of results) {
    if (r.status === "fulfilled") {
      const { name, status, preview } = r.value;
      const icon = status === 200 ? "✅" : "❌";
      console.log(`${icon} [${status}] ${name}`);
      if (status === 200) console.log(`   ${preview}`);
    } else {
      console.log(`❌ [ERR] ${r.reason?.message}`);
    }
  }
})().catch(e => { console.error(e.message); process.exit(1); });
