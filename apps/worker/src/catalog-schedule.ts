import { readFileSync } from "node:fs";
import { Client } from "pg";
import {
  CATALOG,
  EXPANDED_REVIEW,
  catalogCode,
  indicatorCode,
} from "./import/expanded";
import { importCatalog } from "./import/catalog-importer";
import { ImportError } from "./import/source";

export function catalogWindows(frequency: "Y" | "M", now = new Date()) {
  const result: { from: string; to: string }[] = [];
  // Full configured history is refreshed, including revisions to older observations.
  // Each job retains the original ten-year audit bound; do not enlarge the DB constraint.
  if (frequency === "Y") {
    for (let start = 2010; start < now.getUTCFullYear(); start += 10)
      result.push({
        from: String(start),
        to: String(Math.min(start + 9, now.getUTCFullYear() - 1)),
      });
  } else {
    const last = now.getUTCFullYear() * 12 + now.getUTCMonth() - 1;
    const period = (n: number) =>
      `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
    for (let start = 2016 * 12; start <= last; start += 120)
      result.push({
        from: period(start),
        to: period(Math.min(start + 119, last)),
      });
  }
  return result;
}
export function startCatalogSchedule() {
  if (process.env.CATALOG_UPDATES !== "reviewed") return undefined;
  const file = process.env.CATALOG_IMPORT_URL_FILE;
  if (!file || !/^\/run\/secrets\/[a-z_]+$/.test(file))
    throw new Error("Explicit protected catalog importer secret required");
  const url = readFileSync(file, "utf8").trim();
  if (!url.startsWith("postgresql://") || /[\r\n]/.test(url))
    throw new Error("Invalid catalog secret");
  let closed = false,
    running = false,
    lastDate = "";
  const hour = 5;
  async function run() {
    const now = new Date(),
      date = now.toISOString().slice(0, 10);
    if (closed || running || now.getUTCHours() < hour || lastDate === date)
      return;
    lastDate = date;
    running = true;
    const c = new Client({
      connectionString: url,
      connectionTimeoutMillis: 5000,
    });
    try {
      await c.connect();
      const published = new Set(
        (
          await c.query(
            "SELECT external_code FROM dataset WHERE is_public AND external_code LIKE 'reviewed:%'",
          )
        ).rows.map((r) => r.external_code),
      );
      for (const a of CATALOG.filter((a) => published.has(catalogCode(a)))) {
        for (const range of catalogWindows(a.frequency, now)) {
          if (closed) break;
          // Withdrawal between jobs stops subsequent imports; publication itself is never performed here.
          const live = (
            await c.query(
              "SELECT is_public FROM dataset WHERE external_code=$1",
              [catalogCode(a)],
            )
          ).rows[0];
          if (!live?.is_public) break;
          try {
            const r = await importCatalog(c, a, {
              ...range,
              sourceReview: EXPANDED_REVIEW,
            });
            console.log(
              JSON.stringify({
                event: "catalog_refresh",
                id: indicatorCode(a),
                metrics: r.metrics,
              }),
            );
          } catch (error) {
            console.error(
              JSON.stringify({
                event: "catalog_refresh_failed",
                id: indicatorCode(a),
                code: error instanceof ImportError ? error.code : "unavailable",
              }),
            );
            break;
          }
        }
        if (closed) break;
      }
    } catch {
      console.error(JSON.stringify({ event: "catalog_schedule_unavailable" }));
    } finally {
      await c.end().catch(() => {});
      running = false;
    }
  }
  // First run follows the configured daily time; import/publication never happens in default idle mode.
  const timer = setInterval(() => void run(), 60000);
  timer.unref();
  return () => {
    closed = true;
    clearInterval(timer);
  };
}
