import "dotenv/config";
import axios from "axios";
import { HTTP_HEADERS } from "../config";

const today = new Date().toISOString().slice(0, 10);

(async () => {
  const r = await axios.get("https://api.nasdaq.com/api/calendar/earnings", {
    params: { date: today },
    headers: { ...HTTP_HEADERS, Accept: "application/json" },
    timeout: 8000,
  });

  const rows: Array<{ symbol: string; name: string; time: string; epsForecast: string; marketCap: string }> =
    r.data?.data?.rows ?? [];

  console.log(`Сегодня ${today} — ${rows.length} компаний\n`);

  const bmo = rows.filter((r) => r.time?.includes("pre-market"));
  const amc = rows.filter((r) => r.time?.includes("after-hours"));
  const tbd = rows.filter((r) => !r.time?.includes("pre-market") && !r.time?.includes("after-hours"));

  const fmt = (r: typeof rows[0]) =>
    `  ${r.symbol.padEnd(8)} eps=${r.epsForecast.padEnd(8)} ${r.name}`;

  console.log(`⏰ BMO (до открытия — уже прошли, ~16:30 МСК):`);
  bmo.forEach((r) => console.log(fmt(r)));

  console.log(`\n🌙 AMC (после закрытия — ~23:00 МСК сегодня):`);
  amc.forEach((r) => console.log(fmt(r)));

  if (tbd.length) {
    console.log(`\n❓ Время не указано:`);
    tbd.slice(0, 5).forEach((r) => console.log(fmt(r)));
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
