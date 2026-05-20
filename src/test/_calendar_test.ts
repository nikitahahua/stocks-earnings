import "dotenv/config";
import { fetchEarningsCalendar } from "../calendarFetcher";

(async () => {
  console.log("Загружаем calendar (7 дней вперёд)...\n");
  const wl = await fetchEarningsCalendar();
  console.log(`\nWatchlist: ${wl.size} компаний\n`);

  const priority = ["NVDA", "ADI", "BZ", "WMT", "MRVL", "SNOW", "COST", "DELL", "HPE", "CRDO"];
  console.log("── PRIORITY тикеры ────────────────────────────────");
  for (const t of priority) {
    const e = wl.get(t);
    if (e) console.log(`  ✅ ${t.padEnd(6)} eps=${String(e.epsEstimate).padEnd(6)} ${e.reportTime}  ${e.company}`);
    else   console.log(`  ❌ ${t} — отсутствует`);
  }

  console.log("\n── Все компании в watchlist ────────────────────────");
  let i = 0;
  for (const [ticker, e] of wl) {
    if (i++ < 20) console.log(`  ${ticker.padEnd(8)} eps=${String(e.epsEstimate ?? "N/A").padEnd(6)} ${e.reportTime}`);
  }
  if (wl.size > 20) console.log(`  ... и ещё ${wl.size - 20} компаний`);
})().catch(e => { console.error(e.message); process.exit(1); });
