/**
 * Прокидывает по 1 запросу через каждый источник-монитор.
 * Запуск: npx ts-node src/test/_ping_monitors.ts
 */

import axios from "axios";
import https from "https";
import {
  EDGAR_FEED_URL,
  EDGAR_6K_FEED_URL,
  EDGAR_FORM4_URL,
  RSS_FEEDS,
  CATALYST_RSS_FEEDS,
  HTTP_HEADERS,
  EDGAR_HTTP_HEADERS,
  HKEX_SEARCH_URL,
} from "../config";
import { FJ_FEED_URL } from "../monitors/financialjuice";
import { NVIDIA_PREDICTED_URLS } from "../monitors/nvidiaIr";

const NVIDIA_RSS_URL = "https://nvidianews.nvidia.com/cats/press_release.xml";

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8 });

type Result = {
  name: string;
  url: string;
  ok: boolean;
  status: number | null;
  ms: number;
  detail: string;
};

async function ping(
  name: string,
  url: string,
  opts: { headers?: Record<string, string>; method?: "GET" | "HEAD"; expectBody?: boolean } = {}
): Promise<Result> {
  const t0 = Date.now();
  const headers = opts.headers ?? HTTP_HEADERS;
  const method = opts.method ?? "GET";

  try {
    const res = await axios.request<string>({
      url,
      method,
      headers,
      httpsAgent,
      timeout: 8000,
      responseType: "text",
      validateStatus: () => true,
    });

    const ms = Date.now() - t0;
    const status = res.status;
    const ok = status >= 200 && status < 400;

    let detail = "";
    if (method === "HEAD") {
      detail = ok ? "URL живая" : "URL ещё не опубликована";
    } else if (opts.expectBody === false) {
      detail = `${(res.data || "").length} bytes`;
    } else {
      const body = String(res.data || "");
      const lower = body.toLowerCase();
      const isXml = lower.includes("<rss") || lower.includes("<feed") || lower.includes("<?xml");
      const isHtml = lower.includes("<!doctype html") || lower.includes("<html");
      const itemCount =
        (body.match(/<item[\s>]/gi) || []).length +
        (body.match(/<entry[\s>]/gi) || []).length;

      if (status === 429) detail = "RATE LIMITED";
      else if (status >= 400) detail = `HTTP ${status}`;
      else if (itemCount > 0) detail = `${itemCount} items`;
      else if (isXml) detail = "XML без items";
      else if (isHtml) detail = `HTML ${body.length} bytes`;
      else detail = `${body.length} bytes`;
    }

    return { name, url, ok, status, ms, detail };
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    return { name, url, ok: false, status: null, ms, detail: msg };
  }
}

function print(r: Result) {
  const icon = r.ok ? "✅" : "❌";
  const statusStr = r.status === null ? "ERR" : String(r.status);
  console.log(`  ${icon} [${r.name.padEnd(28)}] ${statusStr.padStart(3)} ${String(r.ms).padStart(5)}ms · ${r.detail}`);
}

async function main() {
  console.log("\n══════════════════════════════════════════════════════════");
  console.log("  Прокидка всех мониторов — по 1 запросу");
  console.log("══════════════════════════════════════════════════════════\n");

  const tasks: Promise<Result>[] = [];

  // 1. EDGAR (SEC) — особый User-Agent
  tasks.push(ping("EDGAR 8-K feed", EDGAR_FEED_URL, { headers: EDGAR_HTTP_HEADERS }));
  tasks.push(ping("EDGAR 6-K feed", EDGAR_6K_FEED_URL, { headers: EDGAR_HTTP_HEADERS }));
  tasks.push(ping("EDGAR Form 4 feed", EDGAR_FORM4_URL, { headers: EDGAR_HTTP_HEADERS }));
  // EDGAR ticker→CIK index
  tasks.push(
    ping("EDGAR ticker index", "https://www.sec.gov/files/company_tickers.json", {
      headers: EDGAR_HTTP_HEADERS,
    })
  );

  // 2. RSS — пресс-релизы
  for (const [name, url] of Object.entries(RSS_FEEDS)) {
    tasks.push(ping(`RSS ${name}`, url));
  }

  // 3. Catalyst RSS
  for (const [name, url] of Object.entries(CATALYST_RSS_FEEDS)) {
    tasks.push(ping(`Catalyst ${name}`, url));
  }

  // 4. FinancialJuice
  tasks.push(ping("FinancialJuice RSS", FJ_FEED_URL));

  // 5. NVIDIA IR — RSS + предсказанный URL
  tasks.push(ping("NvidiaIR RSS", NVIDIA_RSS_URL));
  for (const url of NVIDIA_PREDICTED_URLS) {
    tasks.push(ping("NvidiaIR direct URL", url, { method: "HEAD" }));
  }

  // 6. HKEX search
  tasks.push(ping("HKEX search page", HKEX_SEARCH_URL));

  // 7. Yahoo Finance Calendar API + NASDAQ API (используется в calendarFetcher)
  tasks.push(
    ping(
      "Yahoo earnings API",
      `https://query2.finance.yahoo.com/v1/finance/visualization?lang=en-US&region=US&corsDomain=finance.yahoo.com`,
      { method: "HEAD" }
    )
  );
  tasks.push(
    ping(
      "NASDAQ earnings API",
      "https://api.nasdaq.com/api/calendar/earnings?date=2026-05-20",
      {
        headers: {
          ...HTTP_HEADERS,
          Accept: "application/json",
        },
      }
    )
  );

  // 8. FMP — если ключ задан
  const fmpKey = process.env.FMP_API_KEY;
  if (fmpKey) {
    tasks.push(
      ping(
        "FMP earning_calendar",
        `https://financialmodelingprep.com/api/v3/earning_calendar?from=2026-05-20&to=2026-05-27&apikey=${fmpKey}`,
        { headers: { Accept: "application/json" } }
      )
    );
  } else {
    console.log("  ⏭️  FMP пропущен — FMP_API_KEY не задан\n");
  }

  // Параллельные запросы
  const results = await Promise.all(tasks);

  // Группировка по статусу
  const ok = results.filter((r) => r.ok);
  const fail = results.filter((r) => !r.ok);

  console.log(`\n  ✅ Успешно: ${ok.length}/${results.length}\n`);
  results.forEach(print);

  if (fail.length > 0) {
    console.log(`\n  ❌ Проблемы (${fail.length}):`);
    fail.forEach((r) => {
      console.log(`     • ${r.name} → ${r.detail}`);
    });
  }

  console.log("\n══════════════════════════════════════════════════════════\n");
  process.exit(fail.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
