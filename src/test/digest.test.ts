/**
 * Тест дайджеста earnings (крипто-биржи фильтр + одно Discord-сообщение)
 * Запуск: npx ts-node src/test/digest.test.ts
 */
import "dotenv/config";
import { getFuturesUniverse } from "../modules/futuresUniverse";
import { getCryptoFuturesTickers } from "../modules/cryptoFuturesUniverse";
import { fetchUpcomingEarnings, sendDigestToDiscord } from "../modules/earningsDigest";

async function main(): Promise<void> {
  console.log("\n📊 Digest test — Earnings Calendar (14 дней, крипто-биржи)\n");

  // Шаг 1: Universe
  console.log("─── Шаг 1: S&P 500 + NASDAQ 100 ───");
  const universe = await getFuturesUniverse();
  console.log(`✅ Universe: ${universe.size} тикеров\n`);

  // Шаг 2: Крипто-биржи
  console.log("─── Шаг 2: Акции доступные на крипто-биржах ───");
  const { tickers, byExchange } = await getCryptoFuturesTickers(universe);
  console.log(`\n✅ Итого: ${tickers.size} уникальных тикеров`);
  for (const [ex, list] of Object.entries(byExchange)) {
    if (list.length > 0) console.log(`   ${ex.padEnd(10)}: ${list.slice(0, 10).join(", ")}${list.length > 10 ? ` ... +${list.length - 10}` : ""}`);
  }
  console.log();

  // Шаг 3: Earnings calendar
  console.log("─── Шаг 3: Earnings за 14 дней ───");
  const t0 = Date.now();
  const byDate = await fetchUpcomingEarnings(14);
  console.log(`✅ Загружено за ${Date.now() - t0}ms | ${byDate.size} торговых дней\n`);

  // Превью в консоли
  const sortedDates = [...byDate.keys()].sort();
  for (const date of sortedDates) {
    const entries = byDate.get(date)!;
    const d = new Date(date + "T12:00:00Z");
    const label = d.toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
    const bmo = entries.filter((e) => e.time === "bmo").length;
    const amc = entries.filter((e) => e.time === "amc").length;
    console.log(`  ${label.padEnd(12)} — ${entries.length} компаний  (BMO: ${bmo}, AMC: ${amc})`);
    for (const e of entries) {
      const icon = e.time === "bmo" ? "🌅" : e.time === "amc" ? "🌙" : "⏰";
      const eps = e.epsEstimate !== null ? `  EPS $${e.epsEstimate.toFixed(2)}` : "";
      console.log(`    ${icon} ${e.ticker.padEnd(5)} ${e.company.slice(0, 30)}${eps}`);
    }
    console.log();
  }

  // Шаг 4: Отправка
  console.log("─── Шаг 4: Отправляем в Discord (1 сообщение) ───");
  await sendDigestToDiscord(byDate);
  console.log("\n✅ Готово\n");
}

main().catch((err) => {
  console.error("❌ Fatal:", err.message);
  process.exit(1);
});
