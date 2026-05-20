/**
 * Быстрая проверка нового Yahoo scrapin для сегодняшней даты.
 * Запуск: npx ts-node src/test/_ping_yahoo.ts
 */
import { fetchEarningsCalendar } from "../calendarFetcher";

async function main() {
  console.log("Загружаю earnings calendar (Yahoo → Scrapin → NASDAQ → FMP)...\n");
  const map = await fetchEarningsCalendar();
  console.log(`\n  Всего в watchlist: ${map.size} компаний`);

  // Покажем ключевые тикеры на сегодня
  const today = ["ADI", "BZ", "NVDA"];
  console.log("\n  Сегодняшние:");
  for (const t of today) {
    const e = map.get(t);
    if (e) {
      console.log(
        `    ${t.padEnd(5)} ${e.reportTime.padEnd(5)} eps=${e.epsEstimate ?? "?"} rev=${
          e.revenueEstimate ? `$${(e.revenueEstimate / 1e9).toFixed(2)}B` : "?"
        } · ${e.company}`
      );
    } else {
      console.log(`    ${t}: НЕТ в watchlist`);
    }
  }
}

main().catch((e) => { console.error("Fatal:", e); process.exit(1); });
