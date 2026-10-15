import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { AuthService, type AuthRequest } from "../auth/service";
import { StatisticsService } from "../statistics/service";
import { FormulaService } from "../formulas/service";
import { selectionStart } from "../formulas/manifest";
import type { FormulaVersion } from "../formulas/model";
import { FormulaExecutionBudget } from "../formulas/limits";
import {
  captureAnalysis,
  formulaIds,
  parseAnalysis,
  type AnalysisRequest,
} from "./model";
export class CrossAnalysisService {
  private readonly budget = new FormulaExecutionBudget();
  constructor(
    private readonly statistics: StatisticsService,
    private readonly auth: AuthService,
    private readonly formulas?: FormulaService,
  ) {}
  async preview(r: AuthRequest, raw: unknown) {
    const request = parseAnalysis(raw);
    const session = request.inputs.some((i) => "formulaVersionId" in i)
      ? await this.auth.resourceSession(r, true)
      : undefined;
    return JSON.parse((await this.capture(request, session)).canonicalResult);
  }
  async capture(
    request: AnalysisRequest,
    session?: { secret: string; csrf?: string },
  ) {
    return this.budget.run(async () => {
      const roots = request.inputs.flatMap((i) =>
        "formulaVersionId" in i ? [i.formulaVersionId] : [],
      );
      const run = async (
        versions: FormulaVersion[],
        calendars: Record<string, string> = {},
      ) => {
        const selections = new Map(
          request.inputs.flatMap((i) =>
            "seriesId" in i
              ? [
                  [
                    i.seriesId,
                    {
                      seriesId: i.seriesId,
                      ...(i.revisionNo ? { revisionNo: i.revisionNo } : {}),
                      ...(i.sourceVintage
                        ? { sourceVintage: i.sourceVintage }
                        : {}),
                    },
                  ] as const,
                ]
              : [],
          ),
        );
        for (const v of versions)
          for (const b of Object.values(v.spec.bindings))
            if ("seriesId" in b) {
              if (
                selections.get(b.seriesId)?.revisionNo ||
                selections.get(b.seriesId)?.sourceVintage
              )
                throw new BadRequestException();
              selections.set(b.seriesId, { seriesId: b.seriesId });
            }
        if (selections.size > 8) throw new BadRequestException();
        // Resolve all source IDs once in a common MVCC snapshot, including formula dependencies.
        // Formula calendars come from the same owner-scoped resolver as the pinned definitions.
        let from = request.from;
        for (const root of roots) {
          const closure = versions.filter((v) =>
            formulaIds(root, versions).has(v.id),
          );
          const start = selectionStart(
            {
              kind: "formula",
              formulaVersionId: root,
              from: request.from,
              to: request.to,
            },
            closure,
            calendars[root]!,
          );
          if (start < from) from = start;
        }
        const selection = { from, to: request.to };
        const snapshot = await this.statistics.comparisonInputs(
          [...selections.values()].sort((a, b) =>
            a.seriesId.localeCompare(b.seriesId),
          ),
          { ...selection, ...(request.asOf ? { asOf: request.asOf } : {}) },
          true,
        );
        return captureAnalysis(request, {
          ...snapshot,
          selection,
          versions: [...versions].sort((a, b) => a.id.localeCompare(b.id)),
        });
      };
      if (!roots.length) return run([]);
      if (!session || !this.formulas) throw new ServiceUnavailableException();
      return this.formulas.analysisContext(session, roots, run);
    });
  }
}
