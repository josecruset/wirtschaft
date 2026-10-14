import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";
@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 4,
    connectionTimeoutMillis: 2000,
    query_timeout: 2000,
    statement_timeout: 2000,
  });
  constructor() {
    this.pool.on("error", () =>
      console.error("Idle database connection failed"),
    );
  }
  async ready(): Promise<void> {
    await this.pool.query("SELECT 1");
  }
  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
