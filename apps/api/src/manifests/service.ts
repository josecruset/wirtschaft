import {
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { validToken, digest } from "../auth/crypto";
import { parseComparison } from "../analysis/model";
import { uuid } from "../statistics/query";
import { StatisticsService } from "../statistics/service";
import { ManifestDatabase } from "./database";
import { captureManifest, replayManifest } from "./model";
export type Replay =
  | { state: "available"; canonicalResult: string; checksum: string }
  | { state: "unavailable" };
// Backend-only hooks. No controller/anonymous endpoint, dashboard CRUD, shares or owner IDs in caller input.
export class ManifestService {
  private active = 0;
  constructor(
    private readonly statistics: StatisticsService,
    private readonly database?: ManifestDatabase,
  ) {}
  private async bounded<T>(run: (db: ManifestDatabase) => Promise<T>) {
    if (!this.database) throw new ServiceUnavailableException();
    if (this.active >= 2) throw new HttpException("Too Many Requests", 429);
    this.active++;
    try {
      return await run(this.database);
    } finally {
      this.active--;
    }
  }
  async create(session: string, csrf: string, raw: unknown) {
    if (!validToken(session) || !validToken(csrf))
      throw new UnauthorizedException();
    const request = parseComparison(raw);
    return this.bounded(async (db) => {
      const data = await this.statistics.comparisonInputs(
        request.series,
        request,
      );
      const captured = captureManifest(request, data.inputs, data.snapshotAt);
      const id = await db.transaction((client) =>
        db.call<string | null>(client, "manifest_save(text,text,text)", [
          digest(session),
          digest(csrf),
          captured.text,
        ]),
      );
      return id
        ? {
            state: "available" as const,
            id,
            checksum: captured.checksum,
            canonicalResult: captured.canonicalResult,
          }
        : { state: "unavailable" as const };
    });
  }
  async replay(session: string, id: string): Promise<Replay> {
    if (!validToken(session)) return { state: "unavailable" };
    const target = uuid(id);
    return this.bounded((db) =>
      db.transaction(async (client) => {
        const saved = await db.call<{
          payload: string;
          checksum: string;
        } | null>(client, "manifest_load(text,uuid,boolean)", [
          digest(session),
          target,
          true,
        ]);
        if (!saved) return { state: "unavailable" };
        const result = replayManifest(saved.payload, saved.checksum);
        if (!result) return { state: "unavailable" };
        // Fresh statement after computation: auth expiry/revocation must not release old private evidence.
        const authorized = await db.call<object | null>(
          client,
          "manifest_load(text,uuid,boolean)",
          [digest(session), target, false],
        );
        return authorized
          ? {
              state: "available",
              canonicalResult: result,
              checksum: saved.checksum,
            }
          : { state: "unavailable" };
      }),
    );
  }
}
