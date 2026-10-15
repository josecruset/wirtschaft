import { CrossAnalysisService } from "../cross-analysis/service";
import { sharedAnalysis } from "../cross-analysis/model";
import { exportRows, csv, xlsx } from "../formulas/export";
import { replayEvidence, sharedFormulaResult } from "../formulas/manifest";
import { FormulaService } from "../formulas/service";
import { DashboardError } from "./error";
import {
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { PoolClient } from "pg";
import { digest, opaqueToken, validToken } from "../auth/crypto";
import { AuthService, type AuthRequest } from "../auth/service";
import { canonical, captureManifest } from "../manifests/model";
import { StatisticsService } from "../statistics/service";
import { DashboardDatabase } from "./database";
import { configuration, type Dashboard } from "./model";
const OP = "dashboard_operation(text,text,text,uuid,integer,jsonb)";
export class DashboardService {
  constructor(
    private readonly auth: AuthService,
    private readonly statistics: StatisticsService,
    private readonly database?: DashboardDatabase,
    private readonly formulas?: FormulaService,
    private readonly analysis?: CrossAnalysisService,
  ) {}
  private db() {
    if (!this.database) throw new ServiceUnavailableException();
    return this.database;
  }
  private checked<T>(value: T & { error?: string }): T {
    if (value?.error === "unauthorized") throw new UnauthorizedException();
    if (value?.error === "conflict")
      throw new DashboardError(
        "stale_version",
        "Eine neuere Dashboard-Version liegt vor. Laden Sie sie vor einem erneuten Speichern.",
      );
    if (value?.error === "quota")
      throw new DashboardError(
        "storage_limit",
        "Das Speicherlimit ist erreicht. Unveränderliche Revisionsbelege werden nicht automatisch gelöscht. Prüfen Sie die Speicheranzeige.",
      );
    if (!value || value.error) throw new NotFoundException();
    return value;
  }
  private async replay(d: Dashboard, shared = false) {
    return {
      ...(shared
        ? {
            title: d.title,
            description: d.description,
            revisionNo: d.revisionNo,
          }
        : d),
      charts: d.charts.map((t) => {
        const result =
          t.state === "available" && t.payload && t.checksum
            ? replayEvidence(t.payload, t.checksum)
            : null;
        const { payload: _payload, result: _result, ...safe } = t;
        void _payload;
        void _result;
        return {
          ...(shared
            ? { title: t.title, chartType: t.chartType, layout: t.layout }
            : safe),
          state: result ? "available" : "unavailable",
          ...(result
            ? {
                result:
                  shared && JSON.parse(result).kind === "analysis"
                    ? sharedAnalysis(JSON.parse(result))
                    : shared && JSON.parse(result).kind === "derived"
                      ? sharedFormulaResult(JSON.parse(result))
                      : JSON.parse(result),
              }
            : {}),
        };
      }),
    };
  }
  async owner(
    r: AuthRequest,
    action: string,
    id: string | null = null,
    expected: number | null = null,
    arg: unknown = {},
  ) {
    const mutation = !["list", "get", "revisions", "shares"].includes(action);
    const session = await this.auth.resourceSession(r, mutation),
      db = this.db();
    return db.transaction(async (c) => {
      const call = (a: string, b: unknown = arg) =>
        db.call<Dashboard & { error?: string }>(c, OP, [
          digest(session.secret),
          session.csrf ? digest(session.csrf) : null,
          a,
          id,
          expected,
          b,
        ]);
      const value = this.checked(await call(action));
      if (action !== "get") return value;
      const result = await this.replay(value);
      this.checked(await call("get", { ...(arg as object), payload: false }));
      return result;
    });
  }
  async save(r: AuthRequest, id: string, expected: number, raw: unknown) {
    const config = configuration(raw),
      session = await this.auth.resourceSession(r, true),
      db = this.db();
    return db.transaction(async (c) => {
      const values = [
        digest(session.secret),
        digest(session.csrf!),
        "open",
        id,
        expected,
        {},
      ];
      const current = this.checked(
        await db.call<Dashboard & { error?: string }>(c, OP, values),
      );
      const charts = [];
      const capturedByRequest = new Map<string, string>();
      for (const tile of config.charts) {
        const old =
          current.charts.find((t) => t.id === tile.id) ??
          current.charts.find(
            (t) => canonical(t.request) === canonical(tile.request),
          );
        // Layout/title/view changes and duplicate saves retain their exact evidence, even after correction.
        if (old && canonical(old.request) === canonical(tile.request)) {
          if (tile.manifestId && tile.manifestId !== old.manifestId)
            throw new NotFoundException();
          charts.push({ ...tile, manifestId: old.manifestId });
        } else {
          if (tile.manifestId) throw new NotFoundException(); // No arbitrary/new chart attachment to another evidence ID.
          const key = canonical(tile.request);
          let payload = capturedByRequest.get(key);
          if (!payload) {
            if ("kind" in tile.request && tile.request.kind === "analysis") {
              if (!this.analysis) throw new ServiceUnavailableException();
              payload = (await this.analysis.capture(tile.request, session))
                .text;
            } else if ("kind" in tile.request) {
              if (!this.formulas) throw new ServiceUnavailableException();
              payload = (await this.formulas.capture(session, tile.request))
                .text;
            } else {
              const input = await this.statistics.comparisonInputs(
                tile.request.series,
                tile.request,
              );
              payload = captureManifest(
                tile.request,
                input.inputs,
                input.snapshotAt,
              ).text;
            }
            capturedByRequest.set(key, payload);
          }
          charts.push({ ...tile, payload });
        }
      }
      const saved = this.checked(
        await db.call<Dashboard & { error?: string }>(c, OP, [
          ...values.slice(0, 2),
          "save",
          id,
          expected,
          { ...config, charts },
        ]),
      );
      return saved;
    });
  }
  async export(
    r: AuthRequest,
    id: string,
    revisionNo: number,
    chartId: string,
    format: "csv" | "xlsx",
    offset: number,
    limit: number,
  ) {
    const session = await this.auth.resourceSession(r, true),
      db = this.db();
    return db.transaction(async (c) => {
      const args = [
        digest(session.secret),
        digest(session.csrf!),
        "get",
        id,
        null,
        { revisionNo },
      ];
      const d = this.checked(
        await db.call<Dashboard & { error?: string }>(c, OP, args),
      );
      const tile = d.charts.find((t) => t.id === chartId);
      if (
        !tile ||
        tile.state !== "available" ||
        !tile.payload ||
        !tile.checksum
      )
        throw new NotFoundException();
      const result = replayEvidence(tile.payload, tile.checksum);
      if (!result) throw new NotFoundException();
      const rows = exportRows(JSON.parse(result), tile.payload, offset, limit);
      const bytes = format === "csv" ? csv(rows) : xlsx(rows);
      const again = this.checked(
        await db.call<Dashboard & { error?: string }>(c, OP, [
          ...args.slice(0, 5),
          { revisionNo, payload: false },
        ]),
      );
      if (again.charts.find((t) => t.id === chartId)?.state !== "available")
        throw new NotFoundException();
      await this.auth.resourceSession(r, true);
      return bytes;
    });
  }
  async share(
    r: AuthRequest,
    id: string,
    expected: number,
    revisionNo: number,
    days: number,
  ) {
    const secret = opaqueToken();
    const saved = await this.owner(r, "share", id, expected, {
      revisionNo,
      days,
      digest: digest(secret),
    });
    return { ...saved, token: secret }; // One-time private response; digest only at rest; never logs.
  }
  async publicRead(secret: string | null, id: string | null) {
    if (secret !== null && !validToken(secret)) throw new NotFoundException();
    const db = this.db();
    return db.transaction(async (c: PoolClient) => {
      const args = [secret ? digest(secret) : null, id, null, true];
      const doc = await db.call<Dashboard | null>(
        c,
        "dashboard_resolve(text,uuid,integer,boolean)",
        args,
      );
      if (!doc) throw new NotFoundException();
      const result = await this.replay(doc, true);
      const again = await db.call<Dashboard | null>(
        c,
        "dashboard_resolve(text,uuid,integer,boolean)",
        [...args.slice(0, 3), false],
      );
      if (!again) throw new NotFoundException();
      // Current grants/account are rechecked after calculation inside the locking transaction.
      return result;
    });
  }
}
