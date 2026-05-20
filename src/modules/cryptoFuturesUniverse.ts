/**
 * Запрашивает публичные API пяти крипто-бирж и возвращает
 * множество тикеров акций, которые там доступны в виде фьючерсов/перпов.
 *
 * Метод: берём все инструменты каждой биржи → оставляем только те,
 * чей base-тикер входит в S&P 500 / NASDAQ 100 (переданный universe).
 * Крипто-символы (BTC, ETH, SOL …) в universe не попадают → коллизий нет.
 */
import axios from "axios";
import https from "https";
import fs from "fs";
import path from "path";
import { HTTP_HEADERS } from "../config";

const CACHE_PATH = path.join(__dirname, "../../.crypto-futures-cache.json");
const CACHE_TTL = 24 * 3600 * 1000; // обновляем раз в сутки

const agent = new https.Agent({ keepAlive: true, maxSockets: 4 });
const req = (url: string) =>
  axios.get<any>(url, { headers: HTTP_HEADERS, httpsAgent: agent, timeout: 8000 });

// Crypto symbols that collide with real stock tickers in the NASDAQ screener.
// These must be excluded so crypto perps don't appear as stock futures.
const CRYPTO_BLACKLIST = new Set([
  // Layer 1
  "BTC","ETH","BNB","SOL","ADA","XRP","DOT","AVAX","NEAR","APT","SUI","TON","TRX","EOS",
  "XLM","ALGO","HBAR","ICP","FTM","ONE","EGLD","FLOW","KAVA","CELO","GLMR","MOVR","ROSE",
  "ZIL","ICX","IOTA","VET","ONT","NEO","WAVES","LSK","STRK","ZETA","SEI","INJ","TIA","DYM",
  "MANTA","ALT","JUP","W","OMNI","SAFE","ENA","EIGEN","SCR","SWELL","BERA","SONIC","IP",
  // Layer 2 / rollups
  "MATIC","OP","ARB","IMX","METIS","BOBA","CELR","LRC","OMG","SKL","CTSI","COTI","KARRAT",
  // DeFi
  "UNI","AAVE","COMP","MKR","SNX","CRV","YFI","SUSHI","CAKE","BAL","ALPHA","RUNE","OSMO",
  "DYDX","GMX","GNS","PERP","UMEE","BAND","API3","ANKR","STPT","FXS","CVX","FLM","PENDLE",
  "AXL","BIFI","LQTY","ORCA","RAY","SRM","MNGO","COPE","FIDA","STEP","MEDIA","TULIP",
  // Meme / misc
  "DOGE","SHIB","PEPE","FLOKI","BONK","WIF","MEME","NEIRO","GOAT","PNUT","ACT","MOODENG",
  "TURBO","BRETT","DOGS","HMSTR","BLUM","1000PEPE","1000SHIB","1000BONK","1000FLOKI",
  // Stablecoins / wrapped
  "USDT","USDC","BUSD","DAI","TUSD","USDP","GUSD","FRAX","LUSD","CUSD","CEUR","SUSD",
  "WBTC","WETH","STETH","CBETH","RETH","WBNB","WAVAX","WSOL",
  // CEX tokens
  "FTT","OKB","HT","KCS","GT","CRO","MX","BGB","LEO","WBT","LAUNCHCOIN",
  // Oracle / infra
  "LINK","GRT","FIL","AR","STORJ","OCEAN","NMR","RLC","LPT","GLM","FLUX","AIOZ","RNDR",
  "AKT","HNT","MOBILE","IOT","WLD","TAO","FET","AGIX","OCEAN","PAAL","ARKM","KAITO",
  // Privacy
  "XMR","ZEC","DASH","ZEN","SCRT","DUSK","BEAM","GRIN","FIRO",
  // Exchange / trading
  "LTC","BCH","BSV","BTG","ZRX","KNC","IDEX","ENJ","MANA","SAND","AXS","ILV","GALA",
  "CHZ","FLOW","ALICE","TLM","SLP","SKILL","HERO","YGG","GHST","AUDIO","SUPER","NFT",
  // L0 / bridges
  "STG","CELR","SYNAPSE","HOP","ACE","OMNI","LZ",
  // Liquid staking
  "LDO","RPL","SSV","SWISE","ANKR","DETH","FRXETH",
  // Cosmos ecosystem
  "ATOM","OSMO","JUNO","SCRT","AKT","STARS","EVMOS","UMEE","HUAHUA","STRD","LUNA","LUNC",
  // Misc mid/small cap crypto that overlap stock tickers
  "SUN","HOT","WIN","BTT","JST","NFT","KEY","ACT","REP","GAS","BNT","MLN","REN","BADGER",
  "ALPHA","FARM","HEGIC","COVER","BOND","IDLE","PICKLE","CREAM","WING","FOR","FAIR","LAB",
  "PI","PUMP","GRASS","PAWS","HAMSTER","MAJOR","DOGS","NOTCOIN","NOT","TOMARKET","CATS",
  "HMSTR","CATI","BLUM","AIDOGE","BOME","MYRO","POPCAT","PONKE","MEW","SLERF","TRUMP","MELANIA",
  // Futures-specific base tokens that are pure crypto
  "ENS","LIT","SFP","CTXC","BURGER","BAKE","XVS","ALPACA","VIDT","POLS","AKRO","DEGO",
  "TWT","MDX","AUTO","EPS","CHESS","BSW","MULTI","DODO","HARD","BOTS","QNT","ACH","XVG",
  "BETA","ILA","PHA","PUNDIX","TRU","DUSK","BEL","FORTH","OXT","MFT","CKB","XEM","NANO",
  "MITH","TROY","VITE","WIN","PERL","TCT","CTSI","STMX","DOCK","TOMO","ARDR","STRAT",
  "LOOM","BTS","GXS","TNT","WPR","POA","SYS","GTO","SNT","FUEL","APPC","BLZ","CND","RCN",
  "MOD","TNB","MDA","CHAT","AMB","NULS","OST","XZC","QSP","WABI","CMT","BCPT","SNGLS",
  "DLT","POE","SUB","YOYO","AION","RPX","PIVX","CLOAK","BTM","DNT","MTH","VIBE","CDT",
  "MANA","ENJ","WTC","THETA","TFUEL","VTHO","CVC","IOST","STEEM","SC","DCR","XVG","ZRX",
  // Additional common ones
  "VIB","CELR","MTL","ERD","FUN","DATA","COCOS","FOR","IRIS","TROY","WAN","TRIG","FIRO",
  "HIVE","STEEM","STX","KSM","RVN","DGB","SYS","ARDR","XDC","ZIL","MINA","CFX","KLAY",
]);

function isNotCrypto(ticker: string): boolean {
  return !CRYPTO_BLACKLIST.has(ticker.toUpperCase());
}

// ─── Парсеры по биржам ────────────────────────────────────────────────────────

async function gateio(universe: Set<string>): Promise<{ name: string; tickers: string[] }> {
  // GET /api/v4/futures/usdt/contracts → [{ name: "TSLA_USDT" }]
  const data: Array<{ name: string }> = (await req(
    "https://api.gateio.ws/api/v4/futures/usdt/contracts"
  )).data;
  const tickers = data
    .map((c) => c.name?.split("_")[0]?.toUpperCase())
    .filter((t): t is string => !!t && universe.has(t) && isNotCrypto(t));
  return { name: "Gate.io", tickers: [...new Set(tickers)] };
}

async function mexc(universe: Set<string>): Promise<{ name: string; tickers: string[] }> {
  // GET /api/v1/contract/detail → { data: [{ symbol: "TSLA_USDT" }] }
  const data: Array<{ symbol: string }> = (await req(
    "https://contract.mexc.com/api/v1/contract/detail"
  )).data?.data ?? [];
  const tickers = data
    .map((c) => c.symbol?.split("_")[0]?.toUpperCase())
    .filter((t): t is string => !!t && universe.has(t) && isNotCrypto(t));
  return { name: "MEXC", tickers: [...new Set(tickers)] };
}

async function bitget(universe: Set<string>): Promise<{ name: string; tickers: string[] }> {
  // GET /api/v2/mix/market/contracts?productType=USDT-FUTURES → { data: [{ baseCoin: "TSLA" }] }
  const data: Array<{ baseCoin: string }> = (await req(
    "https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES"
  )).data?.data ?? [];
  const tickers = data
    .map((c) => c.baseCoin?.toUpperCase())
    .filter((t): t is string => !!t && universe.has(t) && isNotCrypto(t));
  return { name: "Bitget", tickers: [...new Set(tickers)] };
}

async function okx(universe: Set<string>): Promise<{ name: string; tickers: string[] }> {
  // GET /api/v5/public/instruments?instType=SWAP → { data: [{ instId: "TSLA-USDT-SWAP" }] }
  const data: Array<{ instId: string }> = (await req(
    "https://www.okx.com/api/v5/public/instruments?instType=SWAP"
  )).data?.data ?? [];
  const tickers = data
    .map((c) => c.instId?.split("-")[0]?.toUpperCase())
    .filter((t): t is string => !!t && universe.has(t) && isNotCrypto(t));
  return { name: "OKX", tickers: [...new Set(tickers)] };
}

async function binance(universe: Set<string>): Promise<{ name: string; tickers: string[] }> {
  // GET /fapi/v1/exchangeInfo → { symbols: [{ baseAsset: "TSLA" }] }
  const data: Array<{ baseAsset: string }> = (await req(
    "https://fapi.binance.com/fapi/v1/exchangeInfo"
  )).data?.symbols ?? [];
  const tickers = data
    .map((s) => s.baseAsset?.toUpperCase())
    .filter((t): t is string => !!t && universe.has(t) && isNotCrypto(t));
  return { name: "Binance", tickers: [...new Set(tickers)] };
}

// ─── Публичный интерфейс ──────────────────────────────────────────────────────

export interface CryptoFuturesResult {
  /** Объединение всех бирж */
  tickers: Set<string>;
  /** Какая биржа что листит */
  byExchange: Record<string, string[]>;
}

export async function getCryptoFuturesTickers(
  universe: Set<string>
): Promise<CryptoFuturesResult> {
  // Кеш
  try {
    if (fs.existsSync(CACHE_PATH)) {
      const c = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8")) as {
        tickers: string[];
        byExchange: Record<string, string[]>;
        ts: number;
      };
      if (Date.now() - c.ts < CACHE_TTL) {
        return { tickers: new Set(c.tickers), byExchange: c.byExchange };
      }
    }
  } catch { /* пропускаем */ }

  const fetchers = [gateio, mexc, bitget, okx, binance];
  const settled = await Promise.allSettled(fetchers.map((f) => f(universe)));

  const union = new Set<string>();
  const byExchange: Record<string, string[]> = {};

  for (const r of settled) {
    if (r.status === "rejected") {
      console.warn(`[CryptoFutures] ошибка биржи:`, r.reason?.message ?? r.reason);
      continue;
    }
    const { name, tickers } = r.value;
    byExchange[name] = tickers;
    for (const t of tickers) union.add(t);
    console.log(`[CryptoFutures] ${name.padEnd(8)} — ${tickers.length} акций`);
  }

  console.log(`[CryptoFutures] Итого уникальных: ${union.size} акций`);

  try {
    fs.writeFileSync(CACHE_PATH, JSON.stringify({ tickers: [...union], byExchange, ts: Date.now() }));
  } catch { /* пропускаем */ }

  return { tickers: union, byExchange };
}
