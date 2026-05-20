import "dotenv/config";
import axios from "axios";
import { HTTP_HEADERS } from "../config";

(async () => {
  const today = new Date().toISOString().slice(0, 10);
  const url = `https://api.nasdaq.com/api/calendar/earnings?date=${today}`;

  const r = await axios.get(url, {
    headers: { ...HTTP_HEADERS, Accept: "application/json" },
    timeout: 8000,
  });

  const data = r.data?.data;
  console.log("Headers:", JSON.stringify(data?.headers));
  console.log("Total rows:", data?.rows?.length ?? 0);
  console.log("\nПервые 5 строк:");
  (data?.rows ?? []).slice(0, 5).forEach((row: Record<string, string>) => {
    console.log(JSON.stringify(row));
  });
})().catch(e => { console.error(e.message); process.exit(1); });
