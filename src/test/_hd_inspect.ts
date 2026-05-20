import "dotenv/config";
import { parseFromUrl } from "../earningsParser";

parseFromUrl("https://ir.homedepot.com/news-releases/2026/05-19-2026-110111934", false).then(({ fullText }) => {
  ["net sales", "revenue", "billion", "39.", "38.", "million"].forEach((kw) => {
    const idx = fullText.toLowerCase().indexOf(kw);
    if (idx >= 0) {
      console.log(`\n=== "${kw}" ===`);
      console.log(fullText.slice(Math.max(0, idx - 80), idx + 200));
    }
  });
}).catch((e) => console.error(e.message));
