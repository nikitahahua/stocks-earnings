import "dotenv/config";
import { parseFromUrl } from "../earningsParser";

const URL = "https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-fourth-quarter-and-fiscal-2026";

(async () => {
  const { fullText } = await parseFromUrl(URL, false);
  const low = fullText.toLowerCase();

  const keywords = ["per share", "earnings per", "diluted", "revenue", "68.", "1.62", "1.76", "net income"];
  for (const kw of keywords) {
    let idx = 0;
    while (true) {
      const found = low.indexOf(kw, idx);
      if (found === -1) break;
      console.log(`\n=== "${kw}" @ ${found} ===`);
      console.log(fullText.slice(Math.max(0, found - 150), found + 300));
      idx = found + kw.length;
      break; // только первое вхождение
    }
  }
})().catch(e => { console.error(e.message); process.exit(1); });
