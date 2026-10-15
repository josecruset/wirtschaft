import { canonical } from "../manifests/model";
import {
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { AuthService, type AuthRequest } from "../auth/service";
import { digest } from "../auth/crypto";
import { DashboardError } from "../dashboards/error";
import { StatisticsService } from "../statistics/service";
import { FormulaDatabase } from "./database";
import { FormulaExecutionBudget } from "./limits";
import {
  dependencyClosure,
  parseFormula,
  type FormulaVersion,
  type Semantics,
} from "./model";
import {
  captureFormula,
  parseFormulaRequest,
  selectionStart,
  type FormulaRequest,
} from "./manifest";
export class FormulaService {
  private readonly execution = new FormulaExecutionBudget();
  constructor(
    private readonly auth: AuthService,
    private readonly statistics: StatisticsService,
    private readonly database?: FormulaDatabase,
  ) {}
  private db() {
    if (!this.database) throw new ServiceUnavailableException();
    return this.database;
  }
  private checked<T>(value: T & { error?: string }) {
    if (value?.error === "unauthorized") throw new UnauthorizedException();
    if (value?.error === "quota")
      throw new DashboardError(
        "storage_limit",
        "Das Formel- oder Versionslimit ist erreicht.",
      );
    if (value?.error === "conflict")
      throw new DashboardError(
        "stale_version",
        "Eine neuere Formelversion liegt vor. Laden Sie die Formel erneut.",
      );
    if (!value || value.error) throw new NotFoundException();
    return value;
  }
  async owner(
    r: AuthRequest,
    action: string,
    id: string | null = null,
    expected: number | null = null,
    arg: unknown = {},
  ) {
    const session = await this.auth.resourceSession(
        r,
        !["list", "get"].includes(action),
      ),
      db = this.db();
    return db.transaction(async (c) =>
      this.checked(
        await db.call<Record<string, unknown> & { error?: string }>(c, [
          digest(session.secret),
          session.csrf ? digest(session.csrf) : null,
          action,
          id,
          expected,
          arg,
        ]),
      ),
    );
  }
  async capture(
    session: { secret: string; csrf?: string },
    raw: FormulaRequest,
  ) {
    return this.execution.run(() => this.captureAllowed(session, raw));
  }
  private async captureAllowed(
    session: { secret: string; csrf?: string },
    raw: FormulaRequest,
  ) {
    const request = parseFormulaRequest(raw),
      db = this.db();
    return db.transaction(async (c) => {
      const args = [
        digest(session.secret),
        session.csrf ? digest(session.csrf) : null,
        "resolve",
        request.formulaVersionId,
        null,
        {},
      ];
      const resolved = this.checked(
        await db.call<{
          versions: FormulaVersion[];
          semantics: Record<string, Semantics>;
          calendar: string;
          error?: string;
        }>(c, args),
      );
      const versions = dependencyClosure(
        request.formulaVersionId,
        resolved.versions,
      );
      for (const v of versions) parseFormula(v.spec);
      const ids = [
        ...new Set(
          versions.flatMap((v) =>
            Object.values(v.spec.bindings).flatMap((b) =>
              "seriesId" in b ? [b.seriesId] : [],
            ),
          ),
        ),
      ].sort();
      const selection = {
        from: selectionStart(request, versions, resolved.calendar),
        to: request.to,
      };
      const captured = await this.statistics.comparisonInputs(
        ids.map((seriesId) => ({ seriesId })),
        selection,
      );
      const result = captureFormula(
        request,
        versions,
        resolved.semantics,
        captured.inputs,
        selection,
        captured.snapshotAt,
      );
      const again = this.checked(await db.call<{ error?: string }>(c, args));
      if (canonical(again) !== canonical(resolved))
        throw new NotFoundException();
      return result;
    });
  }
  async preview(r: AuthRequest, raw: unknown) {
    const session = await this.auth.resourceSession(r, true);
    return JSON.parse(
      (await this.capture(session, parseFormulaRequest(raw))).canonicalResult,
    );
  }
}
