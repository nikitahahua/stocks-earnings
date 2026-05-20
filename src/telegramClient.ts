import axios from "axios";
import https from "https";
import { EarningsReport, CatalystReport, CatalystType } from "./types";
import { FjEarningsHit } from "./monitors/financialjuice";

const TG_BOT_TOKEN = process.env.TG_BOT_TOKEN ?? "";
const TG_CHAT_ID = process.env.TG_CHAT_ID ?? "";

const tgAgent = new https.Agent({ keepAlive: true, maxSockets: 2 });
const tgHttp = axios.create({
  httpsAgent: tgAgent,
  timeout: 5000,
  headers: { "Content-Type": "application/json" },
});

async function postToTelegram(text: string): Promise<void> {
  if (!TG_BOT_TOKEN || !TG_CHAT_ID) return;

  const url = `https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await tgHttp.post(url, {
        chat_id: TG_CHAT_ID,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      return;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 429) {
        const retryAfter =
          ((err.response.data as { parameters?: { retry_after?: number } })
            ?.parameters?.retry_after ?? 2) * 1000;
        console.warn(`[Telegram] 429 Rate Limit — ждём ${retryAfter}ms (попытка ${attempt}/3)`);
        await new Promise((r) => setTimeout(r, retryAfter));
        continue;
      }
      throw err;
    }
  }
}

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatMoney(val: number | null, unit: "eps" | "revenue"): string {
  if (val === null) return "N/A";
  if (unit === "eps") return `$${val.toFixed(2)}`;
  if (val >= 1e9) return `$${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  return `$${val.toFixed(0)}`;
}

function beatMiss(actual: number | null, estimate: number | null, isEps: boolean): string {
  if (actual === null || estimate === null || estimate === 0) return "";
  const delta = actual - estimate;
  const pct = (delta / Math.abs(estimate)) * 100;
  const sign = delta >= 0 ? "+" : "";
  const icon = delta >= 0 ? "✅ BEAT" : "❌ MISS";
  const deltaStr = isEps
    ? `${sign}$${Math.abs(delta).toFixed(2)}`
    : `${sign}${formatMoney(delta, "revenue")}`;
  return ` ${icon} ${deltaStr} (${sign}${pct.toFixed(1)}%)`;
}

function mskTime(date: Date): string {
  return date.toLocaleTimeString("ru-RU", {
    timeZone: "Europe/Moscow",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function sourceLabel(source: string): string {
  const labels: Record<string, string> = {
    edgar: "SEC EDGAR",
    businesswire: "Business Wire",
    prnewswire: "PR Newswire",
    globenewswire: "GlobeNewswire",
    hkex: "HKEX",
    alpaca: "Alpaca/Benzinga",
    nvidianews_rss: "NVIDIA IR (RSS)",
    nvidianews_direct: "NVIDIA IR (direct URL)",
    nvidianews: "NVIDIA IR",
  };
  return labels[source] ?? source;
}

const CATALYST_ICONS: Record<CatalystType, string> = {
  analyst_upgrade:     "🔼",
  analyst_downgrade:   "🔽",
  analyst_initiation:  "🆕",
  price_target_change: "🎯",
  insider_buy:         "👤📈",
  insider_sell:        "👤📉",
  government_contract: "🏛️",
  partnership:         "🤝",
  general:             "📌",
};

const CATALYST_LABELS: Record<CatalystType, string> = {
  analyst_upgrade:     "ANALYST UPGRADE",
  analyst_downgrade:   "ANALYST DOWNGRADE",
  analyst_initiation:  "ANALYST INITIATION",
  price_target_change: "PRICE TARGET CHANGE",
  insider_buy:         "INSIDER BUY",
  insider_sell:        "INSIDER SELL",
  government_contract: "GOVERNMENT CONTRACT",
  partnership:         "PARTNERSHIP / DEAL",
  general:             "CATALYST",
};

// ─── Earnings report ──────────────────────────────────────────────────────────

export async function sendToTelegram(report: EarningsReport): Promise<void> {
  if (!TG_BOT_TOKEN || !TG_CHAT_ID) return;

  const {
    ticker, company, quarter, financials,
    epsEstimate, revenueEstimate, source, publishedAt, pressReleaseUrl,
  } = report;

  // Non-GAAP EPS — основное сравнение
  const hasNonGaap = financials.epsNonGaap !== null;
  const epsNonGaapLine = hasNonGaap
    ? formatMoney(financials.epsNonGaap, "eps") +
      (epsEstimate !== null ? ` vs ${formatMoney(epsEstimate, "eps")} est` : "") +
      beatMiss(financials.epsNonGaap, epsEstimate, true)
    : null;

  // GAAP EPS — справочно
  const epsGaapLine = formatMoney(financials.eps, "eps") +
    (!hasNonGaap && epsEstimate !== null
      ? ` vs ${formatMoney(epsEstimate, "eps")} est` + beatMiss(financials.eps, epsEstimate, true)
      : "");

  const yoyStr = financials.revenueYoY !== null ? ` | YoY +${financials.revenueYoY.toFixed(0)}%` : "";
  const revLine =
    formatMoney(financials.revenue, "revenue") +
    (revenueEstimate !== null ? ` vs ${formatMoney(revenueEstimate, "revenue")} est` : "") +
    beatMiss(financials.revenue, revenueEstimate, false) +
    yoyStr;

  let text = `🚨 <b>${esc(ticker)} — ${esc(company)}${quarter ? ` | ${esc(quarter)}` : ""}</b>\n\n`;
  if (epsNonGaapLine) {
    text += `📊 EPS (Non-GAAP): <b>${epsNonGaapLine}</b>\n`;
    text += `📊 EPS (GAAP): <b>${epsGaapLine}</b>\n`;
  } else {
    text += `📊 EPS (GAAP): <b>${epsGaapLine}</b>\n`;
  }
  text += `💰 Revenue: <b>${revLine}</b>\n`;

  if (financials.guidance) {
    text += `📈 Guidance: ${esc(financials.guidance.slice(0, 300))}\n`;
  }

  text += `\n<a href="${pressReleaseUrl}">Пресс-релиз</a> | ${sourceLabel(source)} • ${mskTime(publishedAt)} МСК`;

  try {
    await postToTelegram(text);
    console.log(`[Telegram] ✅ Earnings ${ticker} (${source})`);
  } catch (err) {
    if (axios.isAxiosError(err)) {
      console.error(`[Telegram] ❌ Ошибка ${err.response?.status}: ${JSON.stringify(err.response?.data)}`);
    } else {
      console.error("[Telegram] ❌ Неизвестная ошибка:", err);
    }
  }
}

// ─── FinancialJuice headline ──────────────────────────────────────────────────

export async function sendFjToTelegram(hit: FjEarningsHit): Promise<void> {
  if (!TG_BOT_TOKEN || !TG_CHAT_ID) return;

  const { ticker, company, quarter, metric, actual, estimate, isBeat, headline, publishedAt, url } = hit;

  const isEps = metric === "eps";
  const beatIcon = isBeat === true ? "✅" : isBeat === false ? "❌" : "⚡";

  const fmtNum = (v: number | null): string => {
    if (v === null) return "N/A";
    if (isEps) return `$${v.toFixed(2)}`;
    if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
    return `$${v.toFixed(2)}`;
  };

  const valueLine =
    actual !== null
      ? `${fmtNum(actual)}${estimate !== null ? ` vs ${fmtNum(estimate)} est` : ""}${beatMiss(actual, estimate, isEps)}`
      : "";

  let text = `${beatIcon} <b>${esc(ticker)} — ${esc(company)}${quarter ? ` | ${esc(quarter)}` : ""} | FJ ALERT</b>\n\n`;
  if (valueLine) {
    text += `${isEps ? "📊 EPS" : "💰 Revenue"}: <b>${valueLine}</b>\n\n`;
  }
  text += `<i>${esc(headline)}</i>`;
  text += `\n\n<a href="${url}">Источник</a> • FinancialJuice • ${mskTime(publishedAt)} МСК`;

  try {
    await postToTelegram(text);
    console.log(`[Telegram] ✅ FJ ${ticker} — ${metric}`);
  } catch (err) {
    if (axios.isAxiosError(err)) {
      console.error(`[Telegram] ❌ FJ ошибка ${err.response?.status}: ${JSON.stringify(err.response?.data)}`);
    } else {
      console.error("[Telegram] ❌ FJ неизвестная ошибка:", err);
    }
  }
}

// ─── Catalyst event ───────────────────────────────────────────────────────────

export async function sendCatalystToTelegram(report: CatalystReport): Promise<void> {
  if (!TG_BOT_TOKEN || !TG_CHAT_ID) return;

  const { ticker, company, catalystType, headline, detail, source, publishedAt, url } = report;
  const icon = CATALYST_ICONS[catalystType];
  const label = CATALYST_LABELS[catalystType];

  let text = `${icon} <b>${esc(ticker)} — ${esc(company)} | ${label}</b>\n\n`;
  text += `${esc(detail || headline)}`;
  text += `\n\n<a href="${url}">Источник</a> • ${sourceLabel(source)} • ${mskTime(publishedAt)} МСК`;

  try {
    await postToTelegram(text);
    console.log(`[Telegram] ✅ Catalyst ${ticker} — ${catalystType}`);
  } catch (err) {
    if (axios.isAxiosError(err)) {
      console.error(`[Telegram] ❌ Ошибка ${err.response?.status}: ${JSON.stringify(err.response?.data)}`);
    } else {
      console.error("[Telegram] ❌ Неизвестная ошибка:", err);
    }
  }
}
