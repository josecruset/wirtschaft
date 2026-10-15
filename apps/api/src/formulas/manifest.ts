import { replayAnalysis } from "../cross-analysis/model";
import { BadRequestException } from "@nestjs/common";
import type { ComparisonInput } from "../analysis/model";
import {
  canonical,
  checksum,
  MAX_MANIFEST_BYTES,
  replayManifest,
  validateObservations,
} from "../manifests/model";
import { date, uuid } from "../statistics/query";
import {
  dependencyClosure,
  evaluateFormula,
  FORMULA_PROFILE,
  type FormulaVersion,
  type Semantics,
  type Expr,
} from "./model";
export interface FormulaRequest {
  kind: "formula";
  formulaVersionId: string;
  from: string;
  to: string;
}
export function parseFormulaRequest(raw: unknown): FormulaRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new BadRequestException();
  const b = raw as Record<string, unknown>;
  if (
    Object.keys(b).sort().join() !== "formulaVersionId,from,kind,to" ||
    b.kind !== "formula" ||
    typeof b.formulaVersionId !== "string" ||
    typeof b.from !== "string" ||
    typeof b.to !== "string"
  )
    throw new BadRequestException();
  const from = date(b.from),
    to = date(b.to);
  if (from >= to || Date.parse(to) - Date.parse(from) > 3660 * 86400000)
    throw new BadRequestException();
  return {
    kind: "formula",
    formulaVersionId: uuid(b.formulaVersionId),
    from,
    to,
  };
}
export function selectionStart(
  request: FormulaRequest,
  versions: FormulaVersion[],
  frequency: string,
) {
  const ordered = dependencyClosure(request.formulaVersionId, versions),
    lags = new Map<string, number>();
  let earliest = request.from;
  for (const v of ordered) {
    function lag(e: Expr): number {
      if (e.op === "decimal") return 0;
      if (e.op === "input") {
        const b = v.spec.bindings[e.name]!;
        return "formulaVersionId" in b ? lags.get(b.formulaVersionId)! : 0;
      }
      if (e.op === "change") return lag(e.value) + e.lag;
      if (e.op === "rebase") {
        if (e.basePeriod < earliest) earliest = e.basePeriod;
        return lag(e.value);
      }
      return Math.max(lag(e.left), lag(e.right));
    }
    lags.set(v.id, lag(v.spec.ast));
  }
  const count = lags.get(request.formulaVersionId)!;
  if (count > 120) throw new BadRequestException();
  const d = new Date(earliest + "T00:00:00Z");
  if (frequency === "daily") d.setUTCDate(d.getUTCDate() - count);
  else if (frequency === "weekly") d.setUTCDate(d.getUTCDate() - 7 * count);
  else if (["monthly", "quarterly", "annual"].includes(frequency)) {
    d.setUTCDate(1);
    if (frequency === "annual") d.setUTCMonth(0);
    if (frequency === "quarterly")
      d.setUTCMonth(Math.floor(d.getUTCMonth() / 3) * 3);
    d.setUTCMonth(
      d.getUTCMonth() -
        count *
          (frequency === "annual" ? 12 : frequency === "quarterly" ? 3 : 1),
    );
  } else throw new BadRequestException();
  if (
    d.getUTCFullYear() < 1 ||
    Date.parse(request.to) - d.getTime() > 3660 * 86400000
  )
    throw new BadRequestException();
  return d.toISOString().slice(0, 10);
}
export function captureFormula(
  request: FormulaRequest,
  versions: FormulaVersion[],
  semantics: Record<string, Semantics>,
  inputs: ComparisonInput[],
  selection: { from: string; to: string },
  cutoff: string,
) {
  const parameters = parseFormulaRequest(request);
  validateObservations(inputs);
  const sorted = [...versions].sort((a, b) => a.id.localeCompare(b.id));
  const result = evaluateFormula(
    parameters.formulaVersionId,
    sorted,
    inputs,
    semantics,
    parameters,
    cutoff,
  );
  const maps = inputs.map(
    (i) => new Map(i.observations.map((o) => [o.periodStart, o.id])),
  );
  // Include the full source calendar, including lag/baseline observations and gaps.
  const grid = inputs.length
    ? requireCalendar(inputs[0]!, selection, cutoff).map((p) => ({
        periodStart: p.periodStart,
        periodEnd: p.periodEnd,
        ids: maps.map((m) => m.get(p.periodStart) ?? null),
      }))
    : [];
  const manifest = {
    formatVersion: 2,
    kind: "formula-execution",
    algorithm: FORMULA_PROFILE,
    parameters,
    selection: {
      ...selection,
      series: inputs.map((i) => ({ seriesId: i.series.id })),
    },
    selectionCutoff: cutoff,
    versions: sorted,
    semantics,
    inputs,
    grid,
    resultChecksum: checksum(canonical(result)),
  };
  const text = canonical(manifest);
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES)
    throw new BadRequestException();
  return { text, checksum: checksum(text), canonicalResult: canonical(result) };
}
import { alignComparison } from "../analysis/model";
function requireCalendar(
  input: ComparisonInput,
  selection: { from: string; to: string },
  cutoff: string,
) {
  return alignComparison(
    { ...selection, series: [{ seriesId: input.series.id }], mode: "level" },
    [input],
    cutoff,
  ).periods;
}
export function replayEvidence(text: string, digest: string): string | null {
  if (Buffer.byteLength(text) > MAX_MANIFEST_BYTES || checksum(text) !== digest)
    return null;
  try {
    const m = JSON.parse(text);
    if (m.formatVersion === 1) return replayManifest(text, digest);
    if (m.formatVersion === 3) return replayAnalysis(text, digest);
    if (
      m.formatVersion !== 2 ||
      m.kind !== "formula-execution" ||
      canonical(m.algorithm) !== canonical(FORMULA_PROFILE)
    )
      return null;
    const rebuilt = captureFormula(
      m.parameters,
      m.versions,
      m.semantics,
      m.inputs,
      { from: m.selection.from, to: m.selection.to },
      m.selectionCutoff,
    );
    return text === rebuilt.text ? rebuilt.canonicalResult : null;
  } catch {
    return null;
  }
}
export function sharedFormulaResult(
  result: ReturnType<typeof evaluateFormula>,
) {
  const {
    formulaVersionId: _id,
    steps,
    name: _name,
    definitions: _definitions,
    semantics: _semantics,
    ...safe
  } = result;
  void _id;
  void _name;
  void _definitions;
  void _semantics;
  return {
    ...safe,
    name: "Berechnete Reihe",
    steps: steps.map((s) => ({ operator: s.operator, unit: s.unit })),
  };
}
