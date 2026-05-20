import axios from "axios";
import * as cheerio from "cheerio";
import https from "https";
import { ParsedFinancials } from "./types";
import { HTTP_HEADERS, EDGAR_HTTP_HEADERS } from "./config";

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 4 });

// Для пресс-релизов на внешних сайтах (BusinessWire, GlobeNewswire и др.)
const client = axios.create({
  httpsAgent,
  timeout: 6000,
  headers: HTTP_HEADERS,
});

// Для SEC EDGAR — требует специальный User-Agent с email
const edgarClient = axios.create({
  httpsAgent,
  timeout: 6000,
  headers: EDGAR_HTTP_HEADERS,
});

// ─── Regex паттерны для извлечения финансовых данных ───────────────────────

// Паттерны для убытков (loss) — всегда возвращают отрицательное значение.
// Проверяются ДО EPS_PATTERNS, т.к. слово "loss" однозначно указывает на знак.
const LOSS_EPS_PATTERNS = [
  // "net loss per diluted share was $0.45" | "loss per share of $0.45"
  /(?:net\s+)?loss\s+per\s+(?:diluted\s+)?(?:common\s+)?share\s+(?:were|was|of|is|:)?\s*(?:HK\$?|\$)?\s*([\d,]+\.?\d*)/i,
  // "diluted net loss per share of $0.45" | "diluted loss per common share $0.45"
  /diluted\s+(?:net\s+)?loss\s+per\s+(?:common\s+)?share\s+(?:of\s+)?(?:HK\$?|\$)?\s*([\d,]+\.?\d*)/i,
  // "($0.45) per diluted share" — скобки = бухгалтерский минус
  /\(\s*(?:\$|HK\$?)?\s*([\d,]+\.?\d*)\s*\)\s+per\s+(?:diluted\s+)?(?:common\s+)?share/i,
  // "-$0.45 per diluted share" | "−$0.45 per diluted share"
  /[-−]\s*\$?\s*([\d,]+\.?\d*)\s+per\s+(?:diluted\s+)?(?:common\s+)?share/i,
  // "EPS: -$0.45" | "GAAP EPS -0.45"
  /(?:gaap\s+|non-gaap\s+)?eps\s*[:\s]\s*[-−]\s*\$?\s*([\d,]+\.?\d*)/i,
];

// EPS: "$1.46 per share" | "EPS of $1.46" | "earnings per diluted share were $1.76 and $1.62"
// HK: "basic earnings per share HK45.2 cents" (делим на 100 → HK$0.452)
const EPS_PATTERNS = [
  // "earnings per diluted share were $1.76" — GAAP значение первым (NVIDIA format)
  // "earnings per diluted common share was $1.02" — ADI/Analog Devices format (common!)
  /earnings?\s+per\s+(?:diluted\s+)?(?:common\s+)?share\s+(?:were|was|of|is|:)\s+\$?([\d,]+\.?\d*)/i,
  // "EPS of $1.46" | "EPS: $1.46" | "GAAP EPS $1.46" | "diluted EPS $1.46"
  /(?:gaap\s+|non-gaap\s+|adj(?:usted)?\s+)?eps\s*[:\s]\s*\$?([\d,]+\.?\d*)/i,
  // "$1.76 per diluted share" — требуем "diluted" чтобы не хватать "$0.01 per share" (дивиденды)
  /\$?([\d,]+\.?\d*)\s+per\s+diluted\s+share/i,
  // "Diluted earnings per share$2.40" | "Diluted earnings per share $1.76" (ADI tabular — no space before $)
  /diluted\s+earnings?\s+per\s+(?:common\s+)?share\s*[$\s]*([\d,]+\.?\d*)/i,
  // "Earnings per diluted common share — GAAP $ 1.02" — табличный формат ADI
  // [^$\d]{0,50} допускает переносы строк (iXBRL разбивает текст тегами)
  /earnings?\s+per\s+diluted\s+(?:common\s+)?share[^$\d]{0,50}\$?\s*([\d,]+\.?\d*)/i,
  // "diluted net earnings per share of $1.46" | "diluted net income per share $ 1.46"
  /diluted\s+(?:net\s+)?(?:earnings|income|loss)\s+per\s+(?:common\s+)?share\s+(?:of\s+)?(?:HK\$?|\$)?\s*([\d,]+\.?\d*)/i,
  // "net earnings per diluted share: $1.46" | "net income per diluted share $ 1.46"
  /net\s+(?:earnings|income)\s+per\s+(?:diluted\s+)?share[:\s]+(?:HK\$?|\$)?\s*([\d,]+\.?\d*)/i,
  // "earnings per share of $1.46" (общий HK/US формат — низкий приоритет)
  /earnings?\s+per\s+share\s+(?:of\s+)?(?:HK\$?)?([\d,]+\.?\d*)/i,
  // Chinese ADR "per ADS" (BZ/KANZHUN и аналоги):
  // "basic and diluted net income per ADS were RMB2.49 (US$0.36) and RMB2.44 (US$0.35), respectively"
  // Жадный [^.]{0,300} пропускает basic и находит последний US$ = diluted
  /net\s+(?:income|earnings)\s+per\s+ADS\b[^.]{0,300}US\$\s*([\d,]+\.?\d*)\s*\)\s*,\s*respectively/i,
  // Fallback: первое "per ADS ... US$X" в документе
  /per\s+(?:diluted\s+)?ADS\b[^.]{0,50}US\$\s*([\d,]+\.?\d*)/i,
  // HK cents: "HK45.2 cents per share" → делим на 100 — ДОЛЖЕН ОСТАВАТЬСЯ ПОСЛЕДНИМ
  /(?:basic|diluted)?\s*earnings?\s+per\s+(?:ordinary\s+)?share[:\s]+HK\s*([\d,]+\.?\d*)\s*cents?/i,
];

// Non-GAAP / adjusted EPS паттерны
const NON_GAAP_EPS_PATTERNS = [
  // "GAAP and non-GAAP earnings per diluted share were $1.76 and $1.62, respectively"
  /gaap\s+and\s+non-gaap\s+earnings?\s+per\s+diluted\s+share\s+were\s+(?:both\s+)?\$[\d,.]+\s+and\s+\$?([\d,]+\.?\d*)/i,
  // "non-GAAP earnings per diluted share were $1.62" / "was $1.62"
  /non-gaap\s+(?:diluted\s+)?earnings?\s+per\s+(?:diluted\s+)?(?:common\s+)?share\s+(?:were|was|of|is|:)\s+\$?([\d,]+\.?\d*)/i,
  // "non-GAAP diluted EPS $1.62" | "non-GAAP EPS: $1.62"
  /non-gaap\s+(?:diluted\s+)?eps\s*[:\s]\s*\$?([\d,]+\.?\d*)/i,
  // "adjusted EPS $1.62" | "adjusted diluted EPS of $1.62"
  /adj(?:usted)?\s+(?:diluted\s+)?eps\s*[:\sof]*\$?([\d,]+\.?\d*)/i,
  // "adjusted earnings per diluted share of $1.62"
  /adj(?:usted)?\s+(?:diluted\s+)?earnings?\s+per\s+(?:diluted\s+)?(?:common\s+)?share\s+(?:of\s+|were\s+|was\s+)?\$?([\d,]+\.?\d*)/i,
  // Chinese ADR adjusted "per ADS":
  // "adjusted basic and diluted net income per ADS ... RMB1.87 (US$0.27), respectively"
  /adj(?:usted)?[^.]{0,100}per\s+ADS\b[^.]{0,300}US\$\s*([\d,]+\.?\d*)\s*\)\s*,\s*respectively/i,
  // Fallback: "adjusted net income per ADS ... US$0.27"
  /adj(?:usted)?\s+(?:net\s+)?(?:income|earnings)\s+per\s+(?:diluted\s+)?ADS[^.]{0,100}US\$\s*([\d,]+\.?\d*)/i,
];

// YoY Revenue growth: "up 73% from a year ago" | "increased 65% year-over-year" | "grew 40% compared to"
const REVENUE_YOY_PATTERNS = [
  /(?:revenue|sales)[^.]{0,80}up\s+([\d.]+)%\s+(?:from\s+(?:a\s+)?year\s+ago|year[- ]over[- ]year|yoy)/i,
  /(?:revenue|sales)[^.]{0,80}increased?\s+([\d.]+)%\s+(?:year[- ]over[- ]year|yoy|from\s+(?:a\s+)?year\s+ago)/i,
  /(?:revenue|sales)[^.]{0,80}grew?\s+([\d.]+)%\s+(?:year[- ]over[- ]year|yoy|compared\s+to\s+(?:the\s+)?(?:prior|same)\s+(?:year|period))/i,
  // "up 65% from a year ago" без явного "revenue" — когда стоит рядом с числом выручки
  /up\s+([\d.]+)%\s+(?:from\s+(?:a\s+)?year\s+ago|year[- ]over[- ]year)/i,
];

// Revenue: "$94.9 billion" | "revenue of $94.9B" | "net sales of $94.9 billion"
// HK: "turnover of HK$94.9 billion" | "revenue of HK$94.9 million"
const REVENUE_PATTERNS = [
  // "revenue/sales of $68.1 billion" / "reported sales of $41.8 billion" (HD format)
  /(?:revenue|net\s+sales|sales|total\s+revenue|total\s+net\s+sales|turnover)\s+(?:of\s+|were\s+|was\s+|reported\s+)?(?:\$|HK\$|HKD\s*)?([\d,]+\.?\d*)\s*(billion|million|B|M)\b/i,
  // "$68.1 billion in revenue/sales"
  /(?:\$|HK\$|HKD\s*)?([\d,]+\.?\d*)\s*(billion|million|B|M)\s+(?:in\s+)?(?:revenue|net\s+sales|sales|turnover)/i,
  // "revenue: $68.1 billion"
  /(?:revenue|sales|turnover)[:\s]+(?:\$|HK\$|HKD\s*)?([\d,]+\.?\d*)\s*(billion|million|B|M)/i,
  // HK: "HK$94.9 billion" at start of revenue context
  /(?:HK\$|HKD)([\d,]+\.?\d*)\s*(billion|million|B|M)/i,
  // RMB / CNY: "RMB 1,234.5 million" | "RMB1.2 billion" | "CNY 1,234 million"
  /(?:RMB|CNY)\s*([\d,]+\.?\d*)\s*(billion|million|B|M)/i,
  // "总营收 XX亿" or "total revenues were RMB XX" (plain number after RMB context)
  /total\s+revenues?\s+(?:were\s+|was\s+|of\s+)?(?:RMB|CNY|US\$|\$)\s*([\d,]+\.?\d*)\s*(billion|million|B|M)/i,
];

// Guidance: ищем абзац после слов guidance/outlook/forecast
const GUIDANCE_PATTERNS = [
  // Формат AMAT: "Business Outlook ... Total revenue $ 8,950 +/- $ 500" (числа в таблице в млн)
  /business\s+outlook[\s\S]{0,600}(?:total\s+revenue|net\s+revenue)[\s\S]{0,200}(?:non-gaap|diluted\s+eps|\$\s*[\d,]+)/i,
  // "expected to be as follows" — таблица прогноза
  /expected\s+to\s+be\s+as\s+follows[\s\S]{0,400}(?:total\s+revenue|net\s+revenue)[\s\S]{0,100}\$\s*[\d,]+/i,
  // "Third/Fourth Quarter Outlook" + revenue в любом формате
  /(?:first|second|third|fourth|q[1-4])\s+quarter\s+(?:20\d{2}\s+)?(?:outlook|guidance|forecast)[\s\S]{0,400}(?:\$[\s\d,.]+(?:billion|million|B|M)?)/i,
  // "Full-year / fiscal year guidance"
  /(?:fiscal\s+year\s+\d{4}|fy\d{4}|full[- ]year|next\s+quarter)\s+(?:guidance|outlook|forecast)[^.]*\.(?:[^.]*\.){0,2}/i,
  // outlook/guidance + revenue + сумма с единицей
  /(?:guidance|outlook|forecast)[^.]{0,80}(?:revenue|net\s+sales)[^.]*\$[\d,.]+[^.]*(?:billion|million|B|M)[^.]*/i,
  // HD format: "For fiscal 2026, we expect net sales growth of approximately X%"
  /(?:for\s+fiscal\s+\d{4}|for\s+the\s+full\s+year|for\s+fiscal\s+year)\s*[,\s][^.]{0,100}(?:expect|anticipat|project)[^.]{0,200}\./i,
  // "expects / anticipates approximately $X billion"
  /(?:expects?|anticipates?|projects?)\s+[^.]{5,60}approximately\s+\$[\d,.]+\s*(?:billion|million|B|M)[^.]*\./i,
  // "Net revenue: approximately $8.95 billion"
  /net\s+revenue[:\s]+approximately\s+\$[\d,.]+\s*(?:billion|million)[^.]*\./i,
];

const QUARTER_PATTERN =
  /(?:(first|second|third|fourth|q[1-4])\s+(?:quarter|q)\s*(?:of\s+)?(?:fiscal\s+)?(\d{4})|(\d{4})\s+(first|second|third|fourth|q[1-4])\s+quarter)/i;

const QUARTER_WORDS: Record<string, string> = { first: "Q1", second: "Q2", third: "Q3", fourth: "Q4" };

function parseNumber(value: string, unit: string): number {
  const num = parseFloat(value.replace(/,/g, ""));
  const u = unit.toLowerCase();
  if (u === "billion" || u === "b") return num * 1e9;
  if (u === "million" || u === "m") return num * 1e6;
  return num;
}

export function extractEps(text: string): number | null {
  // Loss patterns first — слово "loss" однозначно говорит о знаке
  for (const pattern of LOSS_EPS_PATTERNS) {
    const m = text.match(pattern);
    if (m?.[1]) {
      const val = parseFloat(m[1].replace(/,/g, ""));
      if (!isNaN(val) && val < 1000) return -val;
    }
  }
  // Положительные паттерны
  for (let i = 0; i < EPS_PATTERNS.length; i++) {
    const m = text.match(EPS_PATTERNS[i]);
    if (m?.[1]) {
      let val = parseFloat(m[1].replace(/,/g, ""));
      if (isNaN(val)) continue;
      // Последний паттерн — HK cents
      if (i === EPS_PATTERNS.length - 1) val = val / 100;
      if (val < 1000) return val;
    }
  }
  return null;
}

function extractNonGaapEps(text: string): number | null {
  for (const pattern of NON_GAAP_EPS_PATTERNS) {
    const m = text.match(pattern);
    if (m?.[1]) {
      const val = parseFloat(m[1].replace(/,/g, ""));
      if (!isNaN(val) && val < 1000) return val;
    }
  }
  return null;
}

function extractRevenue(text: string): number | null {
  for (const pattern of REVENUE_PATTERNS) {
    const m = text.match(pattern);
    if (m?.[1] && m?.[2]) {
      return parseNumber(m[1], m[2]);
    }
  }
  return null;
}

function extractRevenueYoY(text: string): number | null {
  for (const pattern of REVENUE_YOY_PATTERNS) {
    const m = text.match(pattern);
    if (m?.[1]) {
      const val = parseFloat(m[1]);
      if (!isNaN(val) && val > 0 && val < 10000) return val;
    }
  }
  return null;
}

function extractGuidance(text: string): string | null {
  for (const pattern of GUIDANCE_PATTERNS) {
    const m = text.match(pattern);
    if (m?.[0]) return m[0].trim().slice(0, 300);
  }
  return null;
}

function extractQuarter(text: string): string | null {
  // Priority 1: "results for [quarter]" or "[quarter] results" — definitive reported quarter
  const resultMatch = text.match(
    /(?:results?\s+for\s+(?:the\s+)?(first|second|third|fourth|q[1-4])\s+quarter\s+(?:(?:and\s+)?fiscal\s+(?:year\s+)?(\d{4})|(?:of\s+)?fiscal\s+(\d{4}))?|(first|second|third|fourth|q[1-4])\s+quarter\s+(?:of\s+fiscal\s+|fiscal\s+)?(\d{4})\s+results?)/i
  );
  if (resultMatch) {
    const qWord = ((resultMatch[1] ?? resultMatch[4]) ?? "").toLowerCase();
    const q = QUARTER_WORDS[qWord] ?? qWord.toUpperCase();
    const year = resultMatch[2] ?? resultMatch[3] ?? resultMatch[5] ?? "";
    return (q && year) ? `${q} FY${year}` : q || null;
  }

  // Priority 2: Search only in text before any "outlook/guidance" section to avoid guidance quarter
  const outIdx = text.search(/\boutlook\b|\bguidance\b|\bforecast\b/i);
  const searchText = outIdx > 200 ? text.slice(0, outIdx) : text;

  const m = searchText.match(QUARTER_PATTERN);
  if (!m) return null;
  const q = (m[1] ?? m[4] ?? "").toUpperCase()
    .replace("FIRST", "Q1").replace("SECOND", "Q2")
    .replace("THIRD", "Q3").replace("FOURTH", "Q4");
  const year = m[2] ?? m[3] ?? "";
  return `${q} ${year}`.trim() || null;
}

// ─── Получение полного текста пресс-релиза ─────────────────────────────────

async function fetchPressRelease(url: string, useEdgarClient = false): Promise<string> {
  const http = useEdgarClient ? edgarClient : client;
  const res = await http.get<string>(url, { responseType: "text" });
  const $ = cheerio.load(res.data);

  // Убираем навигацию, скрипты, стили
  $("nav, header, footer, script, style, noscript, aside, .nav, .menu, .header, .footer, .sidebar").remove();

  // Приоритетные контейнеры для пресс-релизов
  const selectors = [
    "article",
    ".press-release",
    ".release-body",
    ".bw-release-story",  // Business Wire
    ".prnews-release",    // PR Newswire
    "#release-body",
    "main",
    ".content",
    "body",
  ];

  for (const sel of selectors) {
    const el = $(sel);
    if (el.length && el.text().trim().length > 200) {
      return el.text().replace(/\s+/g, " ").trim();
    }
  }

  return $("body").text().replace(/\s+/g, " ").trim();
}

// ─── Для EDGAR: находим exhibit 99.1 (пресс-релиз) ─────────────────────────

async function fetchEdgarPressRelease(indexUrl: string): Promise<{ url: string; text: string }> {
  const res = await edgarClient.get<string>(indexUrl, { responseType: "text" });
  const $ = cheerio.load(res.data);

  let exhibitUrl = "";
  $("a").each((_, el) => {
    if (exhibitUrl) return;
    const href = $(el).attr("href") ?? "";
    if (!href || href.startsWith("#")) return;
    const linkText = $(el).text().toLowerCase();
    // Проверяем текст ссылки И весь <tr> — тип "EX-99.1" часто в соседней ячейке, не в <a>
    const rowText = $(el).closest("tr").text().toLowerCase();
    if (
      linkText.includes("ex-99") || linkText.includes("exhibit 99") ||
      href.toLowerCase().includes("ex99") ||
      rowText.includes("ex-99.1") || rowText.includes("ex-99")
    ) {
      exhibitUrl = href.startsWith("http") ? href : `https://www.sec.gov${href}`;
    }
  });

  if (!exhibitUrl) {
    return { url: indexUrl, text: await fetchPressRelease(indexUrl, true) };
  }

  // Exhibit 99.1 тоже на sec.gov — используем EDGAR-клиент
  const isSecUrl = exhibitUrl.includes("sec.gov");
  return { url: exhibitUrl, text: await fetchPressRelease(exhibitUrl, isSecUrl) };
}

// ─── Публичный интерфейс ────────────────────────────────────────────────────

export async function parseFromUrl(
  url: string,
  isEdgarIndex = false
): Promise<{ financials: ParsedFinancials; fullText: string; pressReleaseUrl: string; quarter: string | null }> {
  let text = "";
  let pressReleaseUrl = url;

  if (isEdgarIndex) {
    const result = await fetchEdgarPressRelease(url);
    text = result.text;
    pressReleaseUrl = result.url;
  } else {
    text = await fetchPressRelease(url);
  }

  return {
    financials: {
      eps: extractEps(text),
      epsNonGaap: extractNonGaapEps(text),
      revenue: extractRevenue(text),
      revenueYoY: extractRevenueYoY(text),
      guidance: extractGuidance(text),
    },
    fullText: text,
    pressReleaseUrl,
    quarter: extractQuarter(text),
  };
}
