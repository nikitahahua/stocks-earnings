import axios from "axios";
import https from "https";
import { HTTP_HEADERS, DISCORD_WEBHOOK_URL } from "../config";
import { getFuturesUniverse, getSectorMap } from "./futuresUniverse";
import { getCryptoFuturesTickers } from "./cryptoFuturesUniverse";

const agent = new https.Agent({ keepAlive: true, maxSockets: 4 });

export interface DigestEntry {
  ticker: string;
  company: string;
  date: string;           // YYYY-MM-DD
  time: "bmo" | "amc" | "tbd";
  epsEstimate: number | null;
  exchanges: string[];    // биржи где есть фьючерс: ["Gate.io", "Binance", ...]
  sector: string;         // "Technology", "Healthcare", ...
  quarter: string;        // "Q1 2026", "Q4 2025", ...
}

// URL торгового экрана на каждой бирже
const EXCHANGE_URL: Record<string, (t: string) => string> = {
  "Gate.io": (t) => `https://www.gate.com/ru/tradfi/trade/${t}`,
  "MEXC":    (t) => `https://futures.mexc.com/exchange/${t}_USDT`,
  "Bitget":  (t) => `https://www.bitget.com/futures/usdt/${t}USDT`,
  "OKX":     (t) => `https://www.okx.com/trade-swap/${t.toLowerCase()}-usdt-swap`,
  "Binance": (t) => `https://www.binance.com/futures/${t}USDT`,
};

// ─── Источники данных ─────────────────────────────────────────────────────────

interface YahooRow {
  ticker: string;
  companyshortname: string;
  startdatetime: string;
  startdatetimetype: string;
  epsestimate: number | null;
}

function yahooToEntry(r: YahooRow): DigestEntry {
  const type = (r.startdatetimetype ?? "").toUpperCase();
  return {
    ticker: (r.ticker ?? "").toUpperCase(),
    company: r.companyshortname ?? "",
    date: (r.startdatetime ?? "").slice(0, 10),
    time: type === "BMO" ? "bmo" : type === "AMC" ? "amc" : "tbd",
    epsEstimate: r.epsestimate ?? null,
    exchanges: [], sector: "", quarter: "",
  };
}

async function fetchYahooRange(start: string, end: string): Promise<DigestEntry[]> {
  const entries: DigestEntry[] = [];
  let offset = 0;
  const size = 200;
  while (true) {
    const url =
      `https://query1.finance.yahoo.com/v1/finance/earning` +
      `?lang=en-US&region=US&startdt=${start}&enddt=${end}&size=${size}&offset=${offset}`;
    const resp = await axios.get<any>(url, {
      headers: { ...HTTP_HEADERS, Accept: "application/json" },
      httpsAgent: agent,
      timeout: 10000,
    });
    const rows: YahooRow[] = resp.data?.finance?.result?.[0]?.earnings ?? [];
    entries.push(...rows.map(yahooToEntry));
    if (rows.length < size) break;
    offset += size;
  }
  return entries;
}

interface NasdaqRow {
  symbol: string;
  name: string;
  time: string;
  epsForecast: string;
  fiscalQuarterEnding: string;  // "Apr/2026", "Jan/2026", etc.
}

// "Apr/2026" → "апр 2026"
const MONTH_RU: Record<string, string> = {
  Jan:"янв", Feb:"фев", Mar:"мар", Apr:"апр", May:"май", Jun:"июн",
  Jul:"июл", Aug:"авг", Sep:"сен", Oct:"окт", Nov:"ноя", Dec:"дек",
};

function parseFiscalPeriod(raw: string): string {
  if (!raw) return "";
  const [mon, yr] = raw.split("/");
  const ruMon = MONTH_RU[mon ?? ""] ?? mon ?? "";
  return `кв. ${ruMon} ${yr ?? ""}`.trim();
}

async function fetchNasdaqDay(date: string): Promise<DigestEntry[]> {
  const resp = await axios.get<any>(
    `https://api.nasdaq.com/api/calendar/earnings?date=${date}`,
    {
      headers: {
        ...HTTP_HEADERS,
        Origin: "https://www.nasdaq.com",
        Referer: "https://www.nasdaq.com/market-activity/earnings",
      },
      httpsAgent: agent,
      timeout: 8000,
    }
  );
  const rows: NasdaqRow[] = resp.data?.data?.rows ?? [];
  return rows.map((r) => {
    const t = r.time?.toLowerCase() ?? "";
    const eps = parseFloat(r.epsForecast?.replace(/[$,]/g, "") ?? "");
    return {
      ticker: (r.symbol ?? "").toUpperCase(),
      company: r.name ?? "",
      date,
      time: t.includes("before") ? "bmo" : t.includes("after") ? "amc" : "tbd",
      epsEstimate: isNaN(eps) ? null : eps,
      exchanges: [], sector: "",
      quarter: parseFiscalPeriod(r.fiscalQuarterEnding ?? ""),
    };
  });
}

// ─── Утилиты ─────────────────────────────────────────────────────────────────


function addDays(date: Date, n: number): Date {
  const d = new Date(date);
  d.setUTCDate(d.getUTCDate() + n);
  return d;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function isWeekend(dateStr: string): boolean {
  const day = new Date(dateStr + "T12:00:00Z").getUTCDay();
  return day === 0 || day === 6;
}

// ─── Основной fetcher ─────────────────────────────────────────────────────────

export async function fetchUpcomingEarnings(days = 14): Promise<Map<string, DigestEntry[]>> {
  // 1. Universe + сектора
  const [sp500, sectorMap] = await Promise.all([getFuturesUniverse(), getSectorMap()]);

  // 2. Получаем тикеры доступные на крипто-биржах (фильтр по sp500 = исключаем крипту)
  const { tickers: cryptoTickers, byExchange } = await getCryptoFuturesTickers(sp500);

  if (cryptoTickers.size === 0) {
    console.warn("[Digest] Крипто-биржи вернули 0 акций, используем S&P500+NDX");
    for (const t of sp500) cryptoTickers.add(t);
  }

  // Логируем сводку по биржам
  for (const [ex, list] of Object.entries(byExchange)) {
    if (list.length > 0) console.log(`  ${ex}: ${list.join(", ")}`);
  }

  // 3. Загружаем earnings calendar на N дней
  const start = new Date();
  const end = addDays(start, days);
  let rawEntries: DigestEntry[] = [];

  try {
    rawEntries = await fetchYahooRange(isoDate(start), isoDate(end));
    console.log(`[Digest] Yahoo: ${rawEntries.length} записей`);
  } catch {
    console.warn("[Digest] Yahoo недоступен → Nasdaq (per-day)");
    for (let i = 0; i <= days; i++) {
      const d = addDays(start, i);
      const ds = isoDate(d);
      if (isWeekend(ds)) continue;
      try { rawEntries.push(...(await fetchNasdaqDay(ds))); } catch { /* skip */ }
    }
    console.log(`[Digest] Nasdaq: ${rawEntries.length} записей`);
  }

  // Строим обратный индекс: ticker → список бирж
  const tickerToExchanges = new Map<string, string[]>();
  for (const [exchange, list] of Object.entries(byExchange)) {
    for (const t of list) {
      const arr = tickerToExchanges.get(t) ?? [];
      arr.push(exchange);
      tickerToExchanges.set(t, arr);
    }
  }

  // 4. Фильтруем: только крипто-биржи + рабочие дни; заполняем exchanges, sector, quarter
  const filtered = rawEntries
    .filter((e) => e.ticker && e.date && !isWeekend(e.date) && cryptoTickers.has(e.ticker))
    .map((e) => ({
      ...e,
      exchanges: tickerToExchanges.get(e.ticker) ?? [],
      sector:    sectorMap.get(e.ticker) ?? "",
      // quarter уже проставлен из fiscalQuarterEnding (Nasdaq) или остаётся "" (Yahoo)
    }));
  console.log(`[Digest] После фильтра (крипто-биржи): ${filtered.length} отчётов`);

  // 5. Группируем по дате
  const byDate = new Map<string, DigestEntry[]>();
  for (const e of filtered) {
    const list = byDate.get(e.date) ?? [];
    list.push(e);
    byDate.set(e.date, list);
  }

  return byDate;
}

// ─── Discord: одно сообщение со всеми датами ─────────────────────────────────

function fmtDate(dateStr: string, fmt: "short" | "medium"): string {
  const d = new Date(dateStr + "T12:00:00Z");
  if (fmt === "short") {
    return d.toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  }
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });
}

export async function sendDigestToDiscord(byDate: Map<string, DigestEntry[]>): Promise<void> {
  const sortedDates = [...byDate.keys()].sort();

  if (sortedDates.length === 0) {
    console.log("[Digest] Нет отчётов — нечего отправлять");
    return;
  }

  let totalCompanies = 0;
  const fields: object[] = [];

  for (const date of sortedDates) {
    const entries = byDate.get(date)!;
    totalCompanies += entries.length;

    // Сортируем: сначала AMC, потом BMO, потом TBD
    const sorted = [
      ...entries.filter((e) => e.time === "amc"),
      ...entries.filter((e) => e.time === "bmo"),
      ...entries.filter((e) => e.time === "tbd"),
    ];

    const lines: string[] = [];
    for (const e of sorted) {
      const icon = e.time === "bmo" ? "🌅" : e.time === "amc" ? "🌙" : "⏰";
      const eps  = e.epsEstimate !== null ? `  EPS $${e.epsEstimate.toFixed(2)} est` : "";

      // Строка 1: тикер, компания, EPS
      lines.push(`${icon} \`${e.ticker.padEnd(5)}\` **${e.company.slice(0, 26)}**${eps}`);

      // Строка 2: описание — сектор + квартал
      const desc: string[] = [];
      if (e.sector)  desc.push(e.sector);
      if (e.quarter) desc.push(`отчёт за ${e.quarter}`);
      if (desc.length > 0) lines.push(`↳ ${desc.join("  ·  ")}`);

      // Строка 3: ссылки на биржи
      const SHORT: Record<string, string> = {
        "Gate.io": "Gate", "MEXC": "MEXC", "Bitget": "Bitget",
        "OKX": "OKX", "Binance": "Binance",
      };
      const links = e.exchanges
        .filter((ex) => EXCHANGE_URL[ex])
        .map((ex) => `[${SHORT[ex] ?? ex}](${EXCHANGE_URL[ex](e.ticker)})`);
      if (links.length > 0) lines.push(links.join(" · "));

      lines.push(""); // разделитель между компаниями
    }
    // Убираем последний пустой разделитель
    if (lines[lines.length - 1] === "") lines.pop();

    fields.push({
      name: `📅 ${fmtDate(date, "short")}`,
      value: lines.join("\n").slice(0, 1024),
      inline: false,
    });
  }

  const first = sortedDates[0];
  const last = sortedDates[sortedDates.length - 1];
  const nowET = new Date().toLocaleString("ru-RU", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
  });

  const embed = {
    title: `📊 Earnings — ${fmtDate(first, "medium")} – ${fmtDate(last, "medium")}`,
    description:
      `Акции из **S&P 500 / NASDAQ 100** с фьючерсами на крипто-биржах\n` +
      `Binance · Bitget · Gate · MEXC · OKX\n\n` +
      `🌙 AMC = после закрытия  ·  🌅 BMO = до открытия`,
    color: 0x5865f2,
    fields,
    footer: {
      text: `${totalCompanies} компаний · ${sortedDates.length} торг. дней · ${nowET} ET`,
    },
    timestamp: new Date().toISOString(),
  };

  await axios.post(
    DISCORD_WEBHOOK_URL,
    { embeds: [embed] },
    { headers: { "Content-Type": "application/json" }, timeout: 5000 }
  );

  console.log(
    `[Digest] ✅ 1 сообщение · ${totalCompanies} компаний · ${sortedDates.length} дней`
  );
}

// ─── Точка входа ─────────────────────────────────────────────────────────────

export async function runDailyDigest(): Promise<void> {
  console.log("[Digest] 🌅 Ежедневный дайджест earnings...");
  try {
    const byDate = await fetchUpcomingEarnings(14);
    await sendDigestToDiscord(byDate);
  } catch (err) {
    console.error("[Digest] ❌", err instanceof Error ? err.message : err);
  }
}
