import { Pool } from "pg";
import { createWorkerServer } from "./worker";
import { startCatalogSchedule } from "./catalog-schedule";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 2000,
  query_timeout: 2000,
  statement_timeout: 2000,
});
pool.on("error", () => console.error("Idle database connection failed"));
const stopSchedule = startCatalogSchedule();
const server = createWorkerServer(
  async () => {
    await pool.query("SELECT 1");
  },
  stopSchedule ? "catalog-updates" : "idle",
);
server.listen(3002, "127.0.0.1", () =>
  console.log(
    stopSchedule
      ? "Worker ready; explicit reviewed-catalog updates enabled"
      : "Worker ready in idle mode; imports run only via the explicit CLI",
  ),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    stopSchedule?.();
    server.close(() => {
      void pool.end();
    });
  });
