import { BadRequestException } from "@nestjs/common";
import Decimal from "decimal.js";
import {
  alignComparison,
  ComparisonError,
  type ComparisonInput,
} from "../analysis/model";
import { object, integer } from "../dashboards/model";
import {
  dependencyClosure,
  evaluateFormula,
  type FormulaVersion,
  type Expr,
  type Semantics,
} from "../formulas/model";
import {
  canonical,
  checksum,
  MAX_MANIFEST_BYTES,
  validateObservations,
} from "../manifests/model";
import { date, parseQuery, uuid } from "../statistics/query";

export const ANALYSIS_PROFILE = Object.freeze({
  id: "cross-analysis-v1",
  precision: 60,
  places: 10,
  rounding: "half-even",
  missing: "complete-periods-and-pairwise",
  maxWork: 128000,
});
export type Frequency = "daily" | "weekly" | "monthly" | "quarterly" | "annual";
export type AnalysisSelection = (
  | { seriesId: string; revisionNo?: number; sourceVintage?: string }
  | { formulaVersionId: string }
) & { axis: "left" | "right"; aggregation: "none" | "sum" | "end" };
export interface AnalysisRequest {
  kind: "analysis";
  inputs: AnalysisSelection[];
  from: string;
  to: string;
  asOf?: string;
  mode: "overlay" | "dual-axis" | "scatter";
  alignment: { policy: "exact" | "aggregate"; frequency: Frequency };
  normalization: { method: "none" | "index" | "zscore"; basePeriod?: string };
  lag: number;
  x: number;
  y: number;
  correlate: boolean;
}
const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_EVEN });
const fail = (code: string, detail: string): never => {
  throw new ComparisonError(code, detail);
};
export function parseAnalysis(raw: unknown): AnalysisRequest {
  const b = object(
    raw,
    [
      "kind",
      "inputs",
      "from",
      "to",
      "asOf",
      "mode",
      "alignment",
      "normalization",
      "lag",
      "x",
      "y",
      "correlate",
    ],
    [
      "kind",
      "inputs",
      "from",
      "to",
      "mode",
      "alignment",
      "normalization",
      "lag",
      "x",
      "y",
      "correlate",
    ],
  );
  if (
    b.kind !== "analysis" ||
    !Array.isArray(b.inputs) ||
    b.inputs.length < 2 ||
    b.inputs.length > 8 ||
    !["overlay", "dual-axis", "scatter"].includes(String(b.mode)) ||
    typeof b.correlate !== "boolean"
  )
    throw new BadRequestException();
  const bounds = parseQuery("observations", {
    from: b.from,
    to: b.to,
    ...(b.asOf === undefined ? {} : { asOf: b.asOf }),
  });
  if (Date.parse(bounds.to!) - Date.parse(bounds.from!) > 3660 * 86400000)
    throw new BadRequestException();
  const a = object(b.alignment, ["policy", "frequency"]),
    n = object(b.normalization, ["method", "basePeriod"], ["method"]);
  if (
    !["exact", "aggregate"].includes(String(a.policy)) ||
    !["daily", "weekly", "monthly", "quarterly", "annual"].includes(
      String(a.frequency),
    ) ||
    !["none", "index", "zscore"].includes(String(n.method))
  )
    throw new BadRequestException();
  if (
    n.method === "index"
      ? typeof n.basePeriod !== "string"
      : n.basePeriod !== undefined
  )
    throw new BadRequestException();
  const basePeriod =
    n.basePeriod === undefined ? undefined : date(String(n.basePeriod));
  if (basePeriod && (basePeriod < bounds.from! || basePeriod >= bounds.to!))
    throw new BadRequestException();
  const inputs = b.inputs.map((raw): AnalysisSelection => {
    const i = object(
      raw,
      [
        "seriesId",
        "formulaVersionId",
        "revisionNo",
        "sourceVintage",
        "axis",
        "aggregation",
      ],
      ["axis", "aggregation"],
    );
    if (
      !["left", "right"].includes(String(i.axis)) ||
      !["none", "sum", "end"].includes(String(i.aggregation)) ||
      "seriesId" in i === "formulaVersionId" in i
    )
      throw new BadRequestException();
    const common = {
      axis: i.axis as "left" | "right",
      aggregation: i.aggregation as "none" | "sum" | "end",
    };
    if (typeof i.seriesId === "string") {
      if (
        i.revisionNo !== undefined &&
        (!Number.isInteger(i.revisionNo) ||
          Number(i.revisionNo) < 1 ||
          Number(i.revisionNo) > 2147483647)
      )
        throw new BadRequestException();
      const q = parseQuery("observations", {
        from: bounds.from,
        to: bounds.to,
        ...(bounds.asOf ? { asOf: bounds.asOf } : {}),
        ...(i.revisionNo === undefined
          ? {}
          : { revisionNo: String(i.revisionNo) }),
        ...(i.sourceVintage === undefined
          ? {}
          : { sourceVintage: i.sourceVintage }),
      });
      return {
        ...common,
        seriesId: uuid(i.seriesId),
        ...(q.revisionNo ? { revisionNo: q.revisionNo } : {}),
        ...(q.sourceVintage ? { sourceVintage: q.sourceVintage } : {}),
      };
    }
    if (
      typeof i.formulaVersionId !== "string" ||
      i.revisionNo !== undefined ||
      i.sourceVintage !== undefined ||
      bounds.asOf
    )
      throw new BadRequestException();
    return { ...common, formulaVersionId: uuid(i.formulaVersionId) };
  });
  if (
    new Set(
      inputs.map((i) => ("seriesId" in i ? i.seriesId : i.formulaVersionId)),
    ).size !== inputs.length
  )
    throw new BadRequestException();
  const x = integer(b.x, 0, inputs.length - 1),
    y = integer(b.y, 0, inputs.length - 1),
    lag = integer(b.lag, -12, 12);
  if (
    x === y ||
    (lag !== 0 && b.mode !== "scatter" && !b.correlate) ||
    (b.mode !== "dual-axis" && inputs.some((i) => i.axis !== "left")) ||
    (b.mode === "dual-axis" && new Set(inputs.map((i) => i.axis)).size !== 2)
  )
    throw new BadRequestException();
  return {
    kind: "analysis",
    inputs,
    from: bounds.from!,
    to: bounds.to!,
    ...(bounds.asOf ? { asOf: bounds.asOf } : {}),
    mode: b.mode as AnalysisRequest["mode"],
    alignment: a as AnalysisRequest["alignment"],
    normalization: {
      method: n.method as "none" | "index" | "zscore",
      ...(basePeriod ? { basePeriod } : {}),
    },
    lag,
    x,
    y,
    correlate: b.correlate,
  };
}
export function calendar(
  input: ComparisonInput,
  bounds: { from: string; to: string },
  cutoff: string,
) {
  // An independent single-source calendar does not relax the public comparison guard.
  return alignComparison(
    { ...bounds, series: [{ seriesId: input.series.id }], mode: "level" },
    [input],
    cutoff,
  ).periods;
}
export type AnalysisEvidence = {
  inputs: ComparisonInput[];
  semantics: Record<string, Semantics>;
  versions: FormulaVersion[];
  selection: { from: string; to: string };
  snapshotAt: string;
};
type Cell = {
  value: string | null;
  sourcePeriods: string[];
  missingReason: string | null;
};
export function analyze(request: AnalysisRequest, evidence: AnalysisEvidence) {
  const { inputs, semantics, versions, selection, snapshotAt } = evidence;
  validateObservations(inputs);
  if (
    !inputs.length ||
    inputs.length > 8 ||
    inputs.some((i) => i.observations.length > 2000) ||
    inputs.reduce((s, i) => s + i.observations.length, 0) > 8000 ||
    versions.length > 8
  )
    throw new BadRequestException();
  const first = inputs[0]!.series;
  if (
    inputs.some(
      (i) =>
        i.series.timeZone !== first.timeZone ||
        (i.series.frequency === "weekly" &&
          i.series.weekStartsOn !== first.weekStartsOn),
    )
  )
    fail(
      "incompatible_calendar",
      "Zeitzonen und Wochenanker müssen übereinstimmen.",
    );
  const originalGrids = inputs.map((i) => calendar(i, selection, snapshotAt));
  const outputGrid = calendar(
    {
      series: { ...first, frequency: request.alignment.frequency },
      observations: [],
    },
    request,
    snapshotAt,
  );
  if (
    !outputGrid.length ||
    outputGrid[0]!.periodStart !== request.from ||
    outputGrid.at(-1)!.periodEnd !== request.to
  )
    fail(
      "partial_target_period",
      "Das Zeitfenster muss vollständige Zielperioden enthalten.",
    );
  let work = 0;
  const spend = (n: number) => {
    work += n;
    if (work > ANALYSIS_PROFILE.maxWork) throw new BadRequestException();
  };
  const series = request.inputs.map((chosen, index) => {
    let source: ComparisonInput,
      sourceIndex: number,
      derived: ReturnType<typeof evaluateFormula> | null = null;
    if ("seriesId" in chosen) {
      sourceIndex = inputs.findIndex((i) => i.series.id === chosen.seriesId);
      if (sourceIndex < 0) throw new BadRequestException();
      source = inputs[sourceIndex]!;
    } else {
      const closure = dependencyClosure(
        chosen.formulaVersionId,
        versions.filter((v) =>
          formulaIds(chosen.formulaVersionId, versions).has(v.id),
        ),
      );
      const ids = new Set(
        closure.flatMap((v) =>
          Object.values(v.spec.bindings).flatMap((b) =>
            "seriesId" in b ? [b.seriesId] : [],
          ),
        ),
      );
      const selected = inputs.filter((i) => ids.has(i.series.id));
      spend(
        closure.reduce((n, v) => n + expressionWork(v.spec.ast), 0) *
          originalGrids[inputs.indexOf(selected[0]!)]!.length,
      );
      derived = evaluateFormula(
        chosen.formulaVersionId,
        closure,
        selected,
        Object.fromEntries(
          Object.entries(semantics).filter(([id]) => ids.has(id)),
        ),
        request,
        snapshotAt,
      );
      source = selected[0]!;
      sourceIndex = inputs.indexOf(source);
    }
    const s = source.series,
      review = semantics[s.id],
      grid = originalGrids[sourceIndex]!;
    const native = derived
      ? derived.periods.map((p) => ({
          periodStart: p.periodStart,
          periodEnd: p.periodEnd,
          value: p.value,
        }))
      : grid.map((p) => ({
          periodStart: p.periodStart,
          periodEnd: p.periodEnd,
          value: p.values[0]!.value,
        }));
    const frequency = s.frequency;
    const rank = ["monthly", "quarterly", "annual"];
    const resample = frequency !== request.alignment.frequency;
    if (
      resample &&
      (request.alignment.policy !== "aggregate" ||
        !rank.includes(frequency) ||
        rank.indexOf(frequency) >= rank.indexOf(request.alignment.frequency))
    )
      fail(
        "unsupported_frequency",
        "Nur explizite Monats-/Quartalsaggregation in gröbere Kalenderperioden; kein Upsampling oder Interpolieren.",
      );
    if (
      (!resample && chosen.aggregation !== "none") ||
      (resample && (chosen.aggregation === "none" || derived))
    )
      fail(
        "unsupported_aggregation",
        "Pro Reihe explizit Summe für Flüsse oder Periodenende für Bestände wählen. Berechnete Formeln benötigen exakte Frequenz.",
      );
    if (
      resample &&
      (!review ||
        (chosen.aggregation === "sum"
          ? !["quantity", "currency"].includes(review.kind) ||
            review.periodBasis !== "total"
          : !["quantity", "currency"].includes(review.kind) ||
            review.periodBasis !== "end"))
    )
      fail(
        "weights_required",
        "Aggregation benötigt geprüfte Fluss-/Bestandsmetadaten. Raten und gewichtete Indizes benötigen dokumentierte Nenner/Gewichte; diese Aggregation wird abgelehnt.",
      );
    const byStart = new Map(native.map((p) => [p.periodStart, p]));
    const unit = derived?.unit ?? s.unit;
    const dimension = derived
      ? checksum(canonical(["formula", chosen, derived.unit]))
      : checksum(
          canonical([
            s.indicatorId,
            s.indicator.definition,
            s.methodology,
            s.unit,
            s.baseYear,
            review ?? null,
          ]),
        );
    const steps = [
      ...(derived?.steps.map((s) => s.operator) ?? []),
      ...(resample
        ? [
            `${frequency} → ${request.alignment.frequency}: ${chosen.aggregation}; vollständige Perioden erforderlich`,
          ]
        : ["exakte Perioden"]),
      ...(request.normalization.method !== "none"
        ? [request.normalization.method]
        : []),
    ];
    const cells: Cell[] = outputGrid.map((p) => {
      spend(resample ? native.length : 1);
      const rows = resample
        ? native.filter(
            (n) => n.periodStart >= p.periodStart && n.periodEnd <= p.periodEnd,
          )
        : [byStart.get(p.periodStart)].filter(
            (v): v is NonNullable<typeof v> => !!v,
          );
      if (resample) {
        const expected =
          request.alignment.frequency === "annual"
            ? frequency === "monthly"
              ? 12
              : 4
            : 3;
        if (
          rows.length !== expected ||
          rows[0]?.periodStart !== p.periodStart ||
          rows.at(-1)?.periodEnd !== p.periodEnd ||
          rows.some((r, i) => i > 0 && rows[i - 1]!.periodEnd !== r.periodStart)
        )
          return {
            value: null,
            sourcePeriods: rows.map((r) => r.periodStart),
            missingReason: "incomplete-source-periods",
          };
      } else if (rows.length && rows[0]!.periodEnd !== p.periodEnd)
        fail(
          "incompatible_calendar",
          "Messperiodengrenzen stimmen nicht überein.",
        );
      const used = chosen.aggregation === "end" ? rows.slice(-1) : rows;
      const value =
        used.length && used.every((r) => r.value !== null)
          ? chosen.aggregation === "sum"
            ? used.reduce((n, r) => n.plus(r.value!), new D(0)).toFixed(10)
            : used[0]!.value
          : null;
      return {
        value,
        sourcePeriods: rows.map((r) => r.periodStart),
        missingReason:
          value === null ? "missing-suppressed-or-retracted" : null,
      };
    });
    let baseline: string | null = null,
      mean: string | null = null,
      standardDeviation: string | null = null;
    if (request.normalization.method === "index") {
      if (
        !derived &&
        (!review || !["quantity", "currency", "index"].includes(review.kind))
      )
        fail(
          "invalid_normalization",
          "Indexierung benötigt eine geprüfte Verhältnisgröße; Raten sind nicht automatisch indexierbar.",
        );
      if (derived && !["index"].includes(derived.unit))
        fail(
          "invalid_normalization",
          "Berechnete Nicht-Indexgrößen können hier per Z-Score normalisiert werden.",
        );
      const b =
        cells[
          outputGrid.findIndex(
            (p) => p.periodStart === request.normalization.basePeriod,
          )
        ]?.value;
      if (b === undefined || b === null || !new D(b).gt(0))
        fail(
          "invalid_baseline",
          "Jede Reihe benötigt an der gemeinsamen Basisperiode einen positiven Wert.",
        );
      baseline = b!;
      cells.forEach((c) => {
        if (c.value !== null)
          c.value = new D(c.value).div(b!).times(100).toFixed(10);
      });
    }
    if (request.normalization.method === "zscore") {
      const values = cells.flatMap((c) =>
        c.value === null ? [] : [new D(c.value)],
      );
      if (values.length < 3)
        fail(
          "insufficient_pairs",
          "Z-Score benötigt mindestens drei vorhandene Werte je Reihe.",
        );
      const m = values.reduce((n, v) => n.plus(v), new D(0)).div(values.length),
        sd = values
          .reduce((n, v) => n.plus(v.minus(m).pow(2)), new D(0))
          .div(values.length)
          .sqrt();
      if (sd.isZero())
        fail(
          "constant_series",
          "Z-Score ist für konstante Reihen nicht definiert.",
        );
      mean = m.toFixed(10);
      standardDeviation = sd.toFixed(10);
      cells.forEach((c) => {
        if (c.value !== null)
          c.value = new D(c.value).minus(m).div(sd).toFixed(10);
      });
    }
    if (
      cells.some(
        (c) =>
          c.value !== null &&
          (!new D(c.value).isFinite() || new D(c.value).abs().gte("1e30")),
      )
    )
      fail("numeric_budget", "Ergebnis überschreitet das Zahlenlimit.");
    return {
      index,
      kind: derived ? ("derived" as const) : ("measurement" as const),
      name: derived?.name ?? `${s.region.name} · ${s.indicator.name}`,
      unit:
        request.normalization.method === "index"
          ? "index"
          : request.normalization.method === "zscore"
            ? "z-score (population SD)"
            : unit,
      axis: chosen.axis,
      dimension:
        request.normalization.method === "none"
          ? dimension
          : request.normalization.method,
      frequency,
      metadata: s,
      review: derived ? null : (review ?? null),
      formula: derived,
      steps,
      baseline,
      mean,
      standardDeviation,
      cells,
    };
  });
  if (request.mode !== "scatter")
    for (const axis of ["left", "right"] as const) {
      const group = series.filter((s) => s.axis === axis);
      if (new Set(group.map((s) => s.dimension)).size > 1)
        fail(
          "incompatible_axis",
          "Gemeinsame Achsen benötigen nachweislich kompatible Einheiten und Definitionen. Doppelachsen, Scatterplot oder Normalisierung wählen.",
        );
    }
  const periods = outputGrid.map((p, i) => ({
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    values: series.map((s) => s.cells[i]!),
  }));
  const pairs = [];
  let candidatePairs = 0;
  for (let i = 0; i < periods.length; i++) {
    const j = i + request.lag;
    if (j < 0 || j >= periods.length) continue;
    candidatePairs++;
    const x = series[request.x]!.cells[i]!.value,
      y = series[request.y]!.cells[j]!.value;
    if (x !== null && y !== null)
      pairs.push({
        xPeriod: periods[i]!.periodStart,
        yPeriod: periods[j]!.periodStart,
        x,
        y,
      });
  }
  let pearson: string | null = null,
    reason: string | null = null;
  if (request.correlate) {
    if (pairs.length < 3) reason = "insufficient_pairs";
    else {
      const mx = pairs
          .reduce((s, p) => s.plus(p.x), new D(0))
          .div(pairs.length),
        my = pairs.reduce((s, p) => s.plus(p.y), new D(0)).div(pairs.length);
      let xx = new D(0),
        yy = new D(0),
        xy = new D(0);
      pairs.forEach((p) => {
        const a = new D(p.x).minus(mx),
          b = new D(p.y).minus(my);
        xx = xx.plus(a.pow(2));
        yy = yy.plus(b.pow(2));
        xy = xy.plus(a.times(b));
      });
      if (xx.isZero() || yy.isZero()) reason = "constant_series";
      else pearson = xy.div(xx.times(yy).sqrt()).toFixed(10);
    }
  }
  return {
    kind: "analysis" as const,
    profile: ANALYSIS_PROFILE,
    from: request.from,
    to: request.to,
    snapshotAt,
    mode: request.mode,
    alignment: request.alignment,
    normalization: request.normalization,
    lag: request.lag,
    lagDefinition: `x(t), y(t+lag); ${request.alignment.frequency}; negatives Lag: Y früher`,
    x: request.x,
    y: request.y,
    series: series.map(({ cells: _cells, ...s }) => {
      void _cells;
      return s;
    }),
    periods,
    pairs,
    association: {
      pearson,
      reason,
      n: pairs.length,
      candidatePairs,
      missingPairs: candidatePairs - pairs.length,
      missingRule: "pairwise complete; no interpolation or zero fill",
    },
    sources: inputs,
    warnings: [
      ...new Set(inputs.flatMap((i) => i.series.warnings)),
      "Explorative Zusammenhänge: Korrelation ist keine Kausalität. Unterschiedliche Definitionen, Regionen und Populationen begründen keine Gleichwertigkeit oder Rangliste.",
      "Keine Interpolation, Nullauffüllung, erfundene Gewichte oder Wechselkurse. Ursprungsmessungen bleiben unverändert.",
      ...(new Set(inputs.map((i) => i.series.regionId)).size > 1
        ? [
            "Unterschiedliche Regionen/Populationen: keine automatische Regionalaggregation oder Nennerübertragung.",
          ]
        : []),
      ...(new Set(inputs.map((i) => i.series.seasonalAdjustment)).size > 1
        ? [
            "Unterschiedliche Saisonbereinigung: Beziehung nur explorativ interpretieren.",
          ]
        : []),
      ...(request.mode === "dual-axis"
        ? [
            "Doppelachsen haben unabhängige Skalen und können Zusammenhänge optisch verstärken. Skalen sind ausdrücklich beschriftet und zurücksetzbar.",
          ]
        : []),
      ...(request.normalization.method === "zscore"
        ? [
            "Berechneter Z-Score je Reihe über vorhandene Werte im gewählten Fenster, Populationsstandardabweichung (Division durch N); Mittelwert und Streuung dokumentiert.",
          ]
        : []),
    ],
  };
}
function expressionWork(e: Expr): number {
  if (e.op === "input" || e.op === "decimal") return 1;
  if (e.op === "change" || e.op === "rebase")
    return 1 + expressionWork(e.value);
  return 1 + expressionWork(e.left) + expressionWork(e.right);
}
export function formulaIds(root: string, versions: FormulaVersion[]) {
  const ids = new Set<string>();
  function visit(id: string) {
    if (ids.has(id)) return;
    ids.add(id);
    const v = versions.find((v) => v.id === id);
    if (!v || ids.size > 8) throw new BadRequestException();
    Object.values(v.spec.bindings).forEach((b) => {
      if ("formulaVersionId" in b) visit(b.formulaVersionId);
    });
  }
  visit(root);
  return ids;
}
export function captureAnalysis(
  request: AnalysisRequest,
  evidence: AnalysisEvidence,
) {
  const parameters = parseAnalysis(request),
    result = analyze(parameters, evidence);
  const sourceGrids = evidence.inputs.map((input) =>
    calendar(input, evidence.selection, evidence.snapshotAt).map((p) => ({
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      ids: [p.values[0]!.observation?.id ?? null],
    })),
  );
  const manifest = {
    formatVersion: 3,
    kind: "cross-analysis",
    algorithm: ANALYSIS_PROFILE,
    parameters,
    ...evidence,
    sourceGrids,
    resultChecksum: checksum(canonical(result)),
  };
  const text = canonical(manifest);
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES)
    throw new BadRequestException();
  return { text, checksum: checksum(text), canonicalResult: canonical(result) };
}
export function replayAnalysis(text: string, digest: string) {
  try {
    if (
      Buffer.byteLength(text) > MAX_MANIFEST_BYTES ||
      checksum(text) !== digest
    )
      return null;
    const m = JSON.parse(text);
    if (
      m.formatVersion !== 3 ||
      m.kind !== "cross-analysis" ||
      canonical(m.algorithm) !== canonical(ANALYSIS_PROFILE)
    )
      return null;
    const rebuilt = captureAnalysis(m.parameters, {
      inputs: m.inputs,
      semantics: m.semantics,
      versions: m.versions,
      selection: m.selection,
      snapshotAt: m.snapshotAt,
    });
    return rebuilt.text === text ? rebuilt.canonicalResult : null;
  } catch {
    return null;
  }
}
export function sharedAnalysis(result: ReturnType<typeof analyze>) {
  return {
    ...result,
    series: result.series.map((s) => ({
      ...s,
      name: s.kind === "derived" ? "Berechnete Reihe" : s.name,
      formula: s.formula
        ? {
            kind: "derived" as const,
            unit: s.formula.unit,
            steps: s.formula.steps.map((p) => ({
              operator: p.operator,
              unit: p.unit,
            })),
          }
        : null,
    })),
  };
}
