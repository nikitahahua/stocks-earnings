import axios from "axios";
import https from "https";
import { EarningsReport, CatalystReport, CatalystType } from "./types";
import { FjEarningsHit } from "./monitors/financialjuice";
import { DISCORD_WEBHOOK_URL } from "./config";

// Один keep-alive агент для всех Discord-запросов — не пересоздаём TLS соединение
const discordAgent = new https.Agent({ keepAlive: true, maxSockets: 2 });
const discordHttp = axios.create({
  httpsAgent: discordAgent,
  timeout: 5000,
  headers: { "Content-Type": "application/json" },
});

// POST с автоматическим retry при 429 Rate Limit (до 3 попыток)
async function postToDiscord(data: object): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await discordHttp.post(DISCORD_WEBHOOK_URL, data);
      return;
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 429) {
        const retryAfter =
          parseFloat(err.response.headers["retry-after"] ?? "2") * 1000;
        console.warn(`[Discord] 429 Rate Limit — ждём ${retryAfter}ms (попытка ${attempt}/3)`);
        await new Promise((r) => setTimeout(r, retryAfter));
        continue;
      }
      throw err;
    }
  }
}

const MAX_FIELD_LEN = 1024;
const MAX_DESC_LEN = 4096;
const DISCORD_MAX_EMBEDS_PER_MSG = 1;

// Цвет embed в зависимости от beat/miss по EPS
function embedColor(report: EarningsReport): number {
  const { eps, epsEstimate } = { eps: report.financials.eps, epsEstimate: report.epsEstimate };
  if (eps !== null && epsEstimate !== null) {
    return eps >= epsEstimate ? 0x2ecc71 : 0xe74c3c; // зелёный / красный
  }
  return 0xf39c12; // оранжевый — нет данных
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
    alpaca: "Alpaca/Benzinga",
    hkex: "HKEX",
    nvidianews_rss: "NVIDIA IR (RSS)",
    nvidianews_direct: "NVIDIA IR (direct URL)",
    nvidianews: "NVIDIA IR",
  };
  return labels[source] ?? source;
}

function buildEmbed(report: EarningsReport): object {
  const { ticker, company, quarter, financials, epsEstimate, revenueEstimate, expectedMove, source, publishedAt, pressReleaseUrl } = report;

  // Non-GAAP EPS — основное сравнение (consensus всегда non-GAAP для US компаний)
  const epsNonGaapLine = financials.epsNonGaap !== null
    ? `${formatMoney(financials.epsNonGaap, "eps")}` +
      (epsEstimate !== null ? ` vs ${formatMoney(epsEstimate, "eps")} est` : "") +
      beatMiss(financials.epsNonGaap, epsEstimate, true)
    : null;

  // GAAP EPS — справочно (без beat/miss, т.к. consensus = non-GAAP)
  const epsGaapLine = `${formatMoney(financials.eps, "eps")}` +
    // Если non-GAAP не найден — сравниваем GAAP против estimate
    (epsNonGaapLine === null && epsEstimate !== null
      ? ` vs ${formatMoney(epsEstimate, "eps")} est` + beatMiss(financials.eps, epsEstimate, true)
      : "");

  // Revenue
  const yoyStr = financials.revenueYoY !== null
    ? ` | YoY +${financials.revenueYoY.toFixed(0)}%`
    : "";
  const revLine =
    `${formatMoney(financials.revenue, "revenue")}` +
    (revenueEstimate !== null ? ` vs ${formatMoney(revenueEstimate, "revenue")} est` : "") +
    beatMiss(financials.revenue, revenueEstimate, false) +
    yoyStr;

  const fields: { name: string; value: string; inline: boolean }[] = [];

  if (epsNonGaapLine) {
    fields.push({ name: "📊 EPS (Non-GAAP)", value: epsNonGaapLine, inline: false });
    fields.push({ name: "📊 EPS (GAAP)", value: epsGaapLine, inline: false });
  } else {
    fields.push({ name: "📊 EPS (GAAP)", value: epsGaapLine, inline: false });
  }

  fields.push({ name: "💰 Revenue", value: revLine, inline: false });

  if (financials.guidance) {
    fields.push({
      name: "📈 Guidance",
      value: financials.guidance.slice(0, MAX_FIELD_LEN),
      inline: false,
    });
  }

  if (expectedMove) {
    fields.push({ name: "⚡ Expected Move", value: expectedMove, inline: true });
  }

  return {
    title: `🚨 ${ticker} — ${company}${quarter ? ` | ${quarter}` : ""}`,
    color: embedColor(report),
    fields,
    footer: {
      text: `${sourceLabel(source)} • ${mskTime(publishedAt)} МСК`,
    },
    url: pressReleaseUrl,
    timestamp: publishedAt.toISOString(),
  };
}

// ─── Catalyst embed ──────────────────────────────────────────────────────────

const CATALYST_ICONS: Record<CatalystType, string> = {
  analyst_upgrade:    "🔼",
  analyst_downgrade:  "🔽",
  analyst_initiation: "🆕",
  price_target_change:"🎯",
  insider_buy:        "👤📈",
  insider_sell:       "👤📉",
  government_contract:"🏛️",
  partnership:        "🤝",
  general:            "📌",
};

const CATALYST_LABELS: Record<CatalystType, string> = {
  analyst_upgrade:    "ANALYST UPGRADE",
  analyst_downgrade:  "ANALYST DOWNGRADE",
  analyst_initiation: "ANALYST INITIATION",
  price_target_change:"PRICE TARGET CHANGE",
  insider_buy:        "INSIDER BUY",
  insider_sell:       "INSIDER SELL",
  government_contract:"GOVERNMENT CONTRACT",
  partnership:        "PARTNERSHIP / DEAL",
  general:            "CATALYST",
};

const CATALYST_COLORS: Record<CatalystType, number> = {
  analyst_upgrade:    0x2ecc71,  // зелёный
  analyst_downgrade:  0xe74c3c,  // красный
  analyst_initiation: 0x3498db,  // синий
  price_target_change:0xf39c12,  // оранжевый
  insider_buy:        0x27ae60,  // тёмно-зелёный
  insider_sell:       0xc0392b,  // тёмно-красный
  government_contract:0x8e44ad,  // фиолетовый
  partnership:        0x16a085,  // бирюзовый
  general:            0x95a5a6,  // серый
};

function buildCatalystEmbed(report: CatalystReport): object {
  const { ticker, company, catalystType, headline, detail, source, publishedAt, url } = report;
  const icon = CATALYST_ICONS[catalystType];
  const label = CATALYST_LABELS[catalystType];

  return {
    title: `${icon} ${ticker} — ${company} | ${label}`,
    description: detail || headline,
    color: CATALYST_COLORS[catalystType],
    footer: {
      text: `${sourceLabel(source)} • ${mskTime(publishedAt)} МСК`,
    },
    url,
    timestamp: publishedAt.toISOString(),
  };
}

// ─── Отправка earnings отчёта ─────────────────────────────────────────────────

export async function sendToDiscord(report: EarningsReport): Promise<void> {
  if (!DISCORD_WEBHOOK_URL) {
    console.error("[Discord] DISCORD_WEBHOOK_URL не задан в .env");
    return;
  }

  const embed = buildEmbed(report);

  try {
    await postToDiscord({ embeds: [embed] });
    console.log(`[Discord] ✅ Earnings ${report.ticker} (${report.source})`);
  } catch (err) {
    if (axios.isAxiosError(err)) {
      console.error(`[Discord] ❌ Ошибка ${err.response?.status}: ${JSON.stringify(err.response?.data)}`);
    } else {
      console.error("[Discord] ❌ Неизвестная ошибка:", err);
    }
  }
}

// ─── Отправка catalyst события ────────────────────────────────────────────────

// ─── FinancialJuice structured headline embed ─────────────────────────────────

function fmtNum(val: number | null, isEps: boolean): string {
  if (val === null) return "N/A";
  if (isEps) return `$${val.toFixed(2)}`;
  if (val >= 1e9) return `$${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  return `$${val.toFixed(2)}`;
}

function fjBeatMiss(actual: number | null, estimate: number | null): string {
  if (actual === null || estimate === null || estimate === 0) return "";
  const pct = ((actual - estimate) / Math.abs(estimate)) * 100;
  const sign = pct >= 0 ? "+" : "";
  return pct >= 0
    ? ` ✅ BEAT ${sign}${pct.toFixed(1)}%`
    : ` ❌ MISS ${sign}${pct.toFixed(1)}%`;
}

function buildFjEmbed(hit: FjEarningsHit): object {
  const { ticker, company, quarter, metric, actual, estimate, isBeat, headline, publishedAt, url } = hit;

  const isEps = metric === "eps";
  const metricLabel = isEps ? "📊 EPS" : metric === "revenue" ? "💰 Revenue" : "📌";
  const beatIcon = isBeat === true ? "✅" : isBeat === false ? "❌" : "⚡";

  const color =
    isBeat === true ? 0x2ecc71 :
    isBeat === false ? 0xe74c3c :
    metric === "beat" ? 0x2ecc71 :
    metric === "miss" ? 0xe74c3c : 0xf39c12;

  const valueLine =
    `${fmtNum(actual, isEps)}` +
    (estimate !== null ? ` (ожид. ${fmtNum(estimate, isEps)})` : "") +
    fjBeatMiss(actual, estimate);

  const fields =
    actual !== null
      ? [{ name: metricLabel, value: valueLine, inline: false }]
      : [];

  return {
    title: `${beatIcon} ${ticker} — ${company}${quarter ? ` | ${quarter}` : ""} | FJ ALERT`,
    description: `> ${headline}`,
    color,
    fields,
    footer: { text: `FinancialJuice • ${mskTime(publishedAt)} МСК` },
    url,
    timestamp: publishedAt.toISOString(),
  };
}

export async function sendFjToDiscord(hit: FjEarningsHit): Promise<void> {
  if (!DISCORD_WEBHOOK_URL) return;

  const embed = buildFjEmbed(hit);
  try {
    await postToDiscord({ embeds: [embed] });
    console.log(`[Discord] ✅ FJ ${hit.ticker} — ${hit.metric} | ${hit.headline.slice(0, 60)}`);
  } catch (err) {
    if (axios.isAxiosError(err)) {
      console.error(`[Discord] ❌ FJ ошибка ${err.response?.status}: ${JSON.stringify(err.response?.data)}`);
    } else {
      console.error("[Discord] ❌ FJ неизвестная ошибка:", err);
    }
  }
}

// ─── Отправка catalyst события ────────────────────────────────────────────────

export async function sendCatalystToDiscord(report: CatalystReport): Promise<void> {
  if (!DISCORD_WEBHOOK_URL) return;

  const embed = buildCatalystEmbed(report);

  try {
    await postToDiscord({ embeds: [embed] });
    console.log(`[Discord] ✅ Catalyst ${report.ticker} — ${report.catalystType} (${report.source})`);
  } catch (err) {
    if (axios.isAxiosError(err)) {
      console.error(`[Discord] ❌ Ошибка ${err.response?.status}: ${JSON.stringify(err.response?.data)}`);
    } else {
      console.error("[Discord] ❌ Неизвестная ошибка:", err);
    }
  }
}
