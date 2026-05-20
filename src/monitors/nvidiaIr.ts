import axios from "axios";
import { XMLParser } from "fast-xml-parser";
import { EventEmitter } from "events";
import https from "https";
import { HTTP_HEADERS } from "../config";
import { RssHit } from "./rss";

const NVIDIA_RSS_URL = "https://nvidianews.nvidia.com/cats/press_release.xml";
const POLL_MS = 200;

// Predicted press release URLs for upcoming NVDA earnings.
// Pattern: https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-{quarter}-fiscal-{year}
// Update before each earnings date. Entries are removed once detected.
export const NVIDIA_PREDICTED_URLS: string[] = [
  "https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-first-quarter-fiscal-2027",
];

const EARNINGS_KW = [
  "financial results",
  "earnings",
  "cfo commentary",
  "quarterly",
  "revenue",
  "fiscal",
  "quarter",
  "q1 ", "q2 ", "q3 ", "q4 ",
];

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 4 });

const client = axios.create({
  httpsAgent,
  timeout: 6000,
  headers: HTTP_HEADERS,
});

interface RssItem {
  title?: string;
  link?: string;
  pubDate?: string;
  guid?: string | { "#text": string; "@_isPermaLink"?: string };
}

export class NvidiaIrMonitor extends EventEmitter {
  private seenGuids = new Set<string>();
  private rssTimer: NodeJS.Timeout | null = null;
  // URLs still being polled (removed once they go live)
  private pendingUrls = new Set<string>(NVIDIA_PREDICTED_URLS);
  private urlTimers = new Map<string, NodeJS.Timeout>();

  start(): void {
    void this.pollRssCycle();
    for (const url of this.pendingUrls) {
      void this.pollUrlCycle(url);
    }
  }

  stop(): void {
    if (this.rssTimer) clearTimeout(this.rssTimer);
    this.rssTimer = null;
    for (const t of this.urlTimers.values()) clearTimeout(t);
    this.urlTimers.clear();
  }

  // ─── RSS poller ────────────────────────────────────────────────────────────

  private async pollRssCycle(): Promise<void> {
    try {
      await this.pollRss();
    } catch {
      // network error — retry
    }
    this.rssTimer = setTimeout(() => void this.pollRssCycle(), POLL_MS);
  }

  private async pollRss(): Promise<void> {
    const res = await client.get<string>(NVIDIA_RSS_URL, { responseType: "text" });

    const parser = new XMLParser({ ignoreAttributes: false, processEntities: false });
    const parsed = parser.parse(res.data) as {
      rss?: { channel?: { item?: RssItem | RssItem[] } };
    };

    const raw = parsed.rss?.channel?.item;
    if (!raw) return;

    const items = Array.isArray(raw) ? raw : [raw];

    for (const item of items) {
      const guid =
        (typeof item.guid === "object" ? item.guid["#text"] : item.guid) ??
        item.link ??
        item.title ??
        "";

      if (this.seenGuids.has(guid)) continue;
      this.seenGuids.add(guid);

      const titleLower = (item.title ?? "").toLowerCase();
      if (!EARNINGS_KW.some((kw) => titleLower.includes(kw))) continue;

      const link = item.link ?? NVIDIA_RSS_URL;
      // If URL poller already caught it, skip duplicate
      if (this.seenGuids.has(`url:${link}`)) continue;

      this.emitHit(item.title ?? "", link, new Date(item.pubDate ?? Date.now()), "nvidianews_rss");
    }
  }

  // ─── Direct URL poller ─────────────────────────────────────────────────────

  private async pollUrlCycle(url: string): Promise<void> {
    if (!this.pendingUrls.has(url)) return; // already fired

    try {
      await this.checkUrl(url);
    } catch {
      // 404 / network — keep polling
    }

    if (this.pendingUrls.has(url)) {
      this.urlTimers.set(url, setTimeout(() => void this.pollUrlCycle(url), POLL_MS));
    }
  }

  private async checkUrl(url: string): Promise<void> {
    // NVIDIA uses a soft 404: unknown URLs return 200 but serve the generic "News Archive" page.
    // Must GET and check the <title> to know if the real press release is live.
    const res = await client.get<string>(url, { responseType: "text", validateStatus: () => true });
    if (res.status !== 200) return;

    const titleMatch = (res.data as string).match(/<title>(.*?)<\/title>/i);
    const title = titleMatch?.[1] ?? "";
    if (title.includes("News Archive")) return; // not live yet

    // Page is live — stop polling this URL
    this.pendingUrls.delete(url);
    const t = this.urlTimers.get(url);
    if (t) { clearTimeout(t); this.urlTimers.delete(url); }

    // Mark so RSS poller won't double-fire
    this.seenGuids.add(`url:${url}`);

    this.emitHit("NVIDIA Financial Results", url, new Date(), "nvidianews_direct");
  }

  // ─── Shared emit ──────────────────────────────────────────────────────────

  private emitHit(title: string, link: string, pubDate: Date, source: string): void {
    const hit: RssHit = {
      ticker: "NVDA",
      companyName: "NVIDIA Corporation",
      title,
      link,
      pubDate,
      source,
      snippet: title,
    };
    this.emit("hit", hit);
  }
}
