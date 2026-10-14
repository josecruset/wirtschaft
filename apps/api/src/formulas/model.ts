import { BadRequestException } from "@nestjs/common";
import Decimal from "decimal.js";
import {
  alignComparison,
  ComparisonError,
  type ComparisonInput,
} from "../analysis/model";
import { canonical, checksum } from "../manifests/model";
import { date, uuid } from "../statistics/query";

export const FORMULA_PROFILE = Object.freeze({
  id: "formula-v1",
  precision: 60,
  places: 10,
  rounding: "half-even",
  missing: "propagate",
  maxDepth: 8,
  maxNodes: 64,
  maxVersions: 8,
  maxWork: 128000,
});
const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_EVEN });
export type Expr =
  | { op: "input"; name: string }
  | { op: "decimal"; value: string }
  | {
      op:
        | "add"
        | "subtract"
        | "multiply"
        | "divide"
        | "per_capita"
        | "percent_gdp"
        | "deflate";
      left: Expr;
      right: Expr;
    }
  | { op: "change"; value: Expr; lag: number }
  | { op: "rebase"; value: Expr; basePeriod: string };
export type Binding = { seriesId: string } | { formulaVersionId: string };
export interface FormulaSpec {
  formatVersion: 1;
  ast: Expr;
  bindings: Record<string, Binding>;
}
export interface FormulaVersion {
  id: string;
  formulaId: string;
  versionNo: number;
  name: string;
  spec: FormulaSpec;
}
export interface Semantics {
  kind: "quantity" | "currency" | "index" | "rate";
  role: "ordinary" | "population" | "gdp" | "price_index";
  currency: string | null;
  scale: string;
  priceBasis: "nominal" | "real" | "none";
  periodBasis: "average" | "total" | "end" | "index";
  citation: string;
}
function fail(code: string): never {
  throw new ComparisonError(
    code,
    `Formel nicht berechenbar: ${code}. Keine automatische Umrechnung oder Interpolation.`,
  );
}
// Hash semantic identities at each step: embedding escaped identity strings in
// further identities would grow exponentially across nested derived versions.
const unitIdentity = (value: unknown) => checksum(canonical(value));
function object(raw: unknown, keys: string[]): Record<string, unknown> {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.getPrototypeOf(raw) !== Object.prototype ||
    Object.keys(raw).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(raw, k))
  )
    throw new BadRequestException();
  return raw as Record<string, unknown>;
}
export function parseFormula(raw: unknown): FormulaSpec {
  const b = object(raw, ["formatVersion", "ast", "bindings"]);
  if (b.formatVersion !== 1) throw new BadRequestException();
  const bindings = b.bindings;
  if (
    !bindings ||
    typeof bindings !== "object" ||
    Array.isArray(bindings) ||
    Object.getPrototypeOf(bindings) !== Object.prototype ||
    Object.keys(bindings).length < 1 ||
    Object.keys(bindings).length > 8
  )
    throw new BadRequestException();
  const clean: Record<string, Binding> = Object.create(null) as Record<
    string,
    Binding
  >;
  for (const [name, binding] of Object.entries(bindings)) {
    if (
      !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name) ||
      ["constructor", "prototype", "__proto__"].includes(name)
    )
      throw new BadRequestException();
    const key =
      binding && typeof binding === "object" && "seriesId" in binding
        ? "seriesId"
        : "formulaVersionId";
    const value = object(binding, [key]);
    if (typeof value[key] !== "string") throw new BadRequestException();
    clean[name] = { [key]: uuid(value[key]) } as Binding;
  }
  let nodes = 0;
  const used = new Set<string>();
  function visit(rawNode: unknown, depth: number): Expr {
    if (
      ++nodes > FORMULA_PROFILE.maxNodes ||
      depth > FORMULA_PROFILE.maxDepth ||
      !rawNode ||
      typeof rawNode !== "object"
    )
      throw new BadRequestException();
    const op = (rawNode as { op?: unknown }).op;
    if (op === "input") {
      const n = object(rawNode, ["op", "name"]);
      if (typeof n.name !== "string" || !Object.hasOwn(clean, n.name))
        throw new BadRequestException();
      used.add(n.name);
      return { op, name: n.name };
    }
    if (op === "decimal") {
      const n = object(rawNode, ["op", "value"]);
      if (
        typeof n.value !== "string" ||
        !/^-?(0|[1-9][0-9]{0,19})(\.[0-9]{1,10})?$/.test(n.value)
      )
        throw new BadRequestException();
      return { op, value: n.value };
    }
    if (op === "change") {
      const n = object(rawNode, ["op", "value", "lag"]);
      if (!Number.isInteger(n.lag) || Number(n.lag) < 1 || Number(n.lag) > 24)
        throw new BadRequestException();
      return { op, value: visit(n.value, depth + 1), lag: Number(n.lag) };
    }
    if (op === "rebase") {
      const n = object(rawNode, ["op", "value", "basePeriod"]);
      if (typeof n.basePeriod !== "string") throw new BadRequestException();
      return {
        op,
        value: visit(n.value, depth + 1),
        basePeriod: date(n.basePeriod),
      };
    }
    if (
      [
        "add",
        "subtract",
        "multiply",
        "divide",
        "per_capita",
        "percent_gdp",
        "deflate",
      ].includes(String(op))
    ) {
      const n = object(rawNode, ["op", "left", "right"]);
      return {
        op: op as "add",
        left: visit(n.left, depth + 1),
        right: visit(n.right, depth + 1),
      };
    }
    throw new BadRequestException();
  }
  const ast = visit(b.ast, 1);
  if (used.size !== Object.keys(clean).length) throw new BadRequestException();
  return { formatVersion: 1, ast, bindings: { ...clean } };
}

export function dependencyClosure(
  root: string,
  versions: FormulaVersion[],
): FormulaVersion[] {
  if (
    !Array.isArray(versions) ||
    versions.length > 8 ||
    new Set(versions.map((v) => v.id)).size !== versions.length
  )
    fail("formula_budget");
  const map = new Map(
    versions.map((v) => [uuid(v.id), { ...v, spec: parseFormula(v.spec) }]),
  );
  const done = new Set<string>(),
    active = new Set<string>(),
    ordered: FormulaVersion[] = [];
  function visit(id: string) {
    const v = map.get(id);
    if (!v) fail("unavailable_dependency");
    if (active.has(v.formulaId)) fail("formula_cycle");
    if (done.has(id)) return;
    active.add(v.formulaId);
    for (const b of Object.keys(v.spec.bindings)
      .sort()
      .map((k) => v.spec.bindings[k]!))
      if ("formulaVersionId" in b) visit(b.formulaVersionId);
    active.delete(v.formulaId);
    done.add(id);
    ordered.push(v);
  }
  visit(uuid(root));
  if (done.size !== versions.length) fail("unexpected_dependency");
  return ordered;
}

type Unit = {
  label: string;
  identity: string;
  kind: string;
  role: string;
  currency: string | null;
  scale: string;
  priceBasis: string;
  periodBasis: string;
  scalar: boolean;
  baseYear?: number | null;
  perCapita?: boolean;
};
type Vector = { unit: Unit; values: (Decimal | null)[] };
export function evaluateFormula(
  root: string,
  versions: FormulaVersion[],
  inputs: ComparisonInput[],
  semantics: Record<string, Semantics>,
  bounds: { from: string; to: string },
  snapshotAt: string,
) {
  const ordered = dependencyClosure(root, versions);
  const wanted = new Set(
    ordered.flatMap((v) =>
      Object.values(v.spec.bindings).flatMap((b) =>
        "seriesId" in b ? [b.seriesId] : [],
      ),
    ),
  );
  if (
    !inputs.length ||
    inputs.length > 8 ||
    wanted.size !== inputs.length ||
    new Set(inputs.map((i) => i.series.id)).size !== inputs.length ||
    inputs.some((i) => !wanted.has(i.series.id)) ||
    inputs.some((i) => i.observations.length > 2000) ||
    inputs.reduce((n, i) => n + i.observations.length, 0) > 8000
  )
    fail("input_budget");
  const from = date(bounds.from),
    to = date(bounds.to);
  if (from >= to || (Date.parse(to) - Date.parse(from)) / 86400000 > 3660)
    fail("window_budget");
  canonical(inputs);
  canonical(semantics);
  const first = inputs[0]!.series;
  if (
    inputs.some(
      (i) =>
        i.series.regionId !== first.regionId ||
        i.series.frequency !== first.frequency ||
        i.series.timeZone !== first.timeZone ||
        i.series.weekStartsOn !== first.weekStartsOn ||
        i.series.seasonalAdjustment !== first.seasonalAdjustment,
    )
  )
    fail("incompatible_calendar_or_region");
  // The retrieval range includes explicit lag observations. Every input is independently
  // checked against its canonical calendar; heterogeneous indicators are not comparisons.
  const start =
    inputs
      .flatMap((i) => i.observations.map((o) => o.periodStart))
      .filter((d) => d < from)
      .sort()[0] ?? from;
  const grids = inputs.map((i) =>
    alignComparison(
      { series: [{ seriesId: i.series.id }], from: start, to, mode: "level" },
      [i],
      snapshotAt,
    ),
  );
  const periods = grids[0]!.periods;
  let work = 0;
  const spend = (n: number) => {
    work += n;
    if (work > FORMULA_PROFILE.maxWork) fail("work_budget");
  };
  const scalar = (): Unit => ({
    label: "ratio",
    identity: "scalar",
    kind: "scalar",
    role: "ordinary",
    currency: null,
    scale: "1",
    priceBasis: "none",
    periodBasis: "none",
    scalar: true,
  });
  const source = new Map<string, Vector>(
    inputs.map((input, n) => {
      const s = input.series,
        m = semantics[s.id];
      if (
        m &&
        (Object.keys(m).sort().join() !==
          "citation,currency,kind,periodBasis,priceBasis,role,scale" ||
          !["quantity", "currency", "index", "rate"].includes(m.kind) ||
          !["ordinary", "population", "gdp", "price_index"].includes(m.role) ||
          !["average", "total", "end", "index"].includes(m.periodBasis) ||
          !["nominal", "real", "none"].includes(m.priceBasis) ||
          (m.kind === "currency"
            ? typeof m.currency !== "string" || !/^[A-Z]{3}$/.test(m.currency)
            : m.currency !== null) ||
          !/^(1|10|100|1000|1000000|1000000000)$/.test(m.scale) ||
          typeof m.scale !== "string" ||
          typeof m.citation !== "string" ||
          !m.citation ||
          m.citation.length > 2000)
      )
        fail("invalid_semantics");
      if (
        m &&
        (m.kind === "currency"
          ? m.priceBasis === "none" || (m.priceBasis === "real" && !s.baseYear)
          : m.priceBasis !== "none")
      )
        fail("invalid_semantics");
      const unit: Unit = {
        label: s.unit,
        identity: unitIdentity([
          s.indicatorId,
          s.indicator.definition,
          s.methodology,
          s.unit,
          s.baseYear,
          m?.kind ?? null,
          m?.currency ?? null,
          m?.scale ?? null,
          m?.priceBasis ?? null,
          m?.periodBasis ?? null,
        ]),
        baseYear: s.baseYear,
        kind: m?.kind ?? (s.unit === "index" ? "index" : "unreviewed"),
        role: m?.role ?? "ordinary",
        currency: m?.currency ?? null,
        scale: m?.scale ?? "1",
        priceBasis: m?.priceBasis ?? "none",
        periodBasis: m?.periodBasis ?? "none",
        scalar: false,
      };
      const values = grids[n]!.periods.map((p) =>
        p.values[0]!.value === null ? null : new D(p.values[0]!.value!),
      );
      if (values.some((v) => v !== null && !v.isFinite())) fail("non_finite");
      return [s.id, { unit, values }];
    }),
  );
  const computed = new Map<string, Vector>();
  const steps: { versionId: string; operator: string; unit: string }[] = [];
  for (const v of ordered) {
    const bindings = new Map(
      Object.entries(v.spec.bindings).map(([k, b]) => [
        k,
        "seriesId" in b
          ? source.get(b.seriesId)!
          : computed.get(b.formulaVersionId)!,
      ]),
    );
    function run(node: Expr): Vector {
      spend(periods.length);
      if (node.op === "input") return bindings.get(node.name)!;
      if (node.op === "decimal")
        return { unit: scalar(), values: periods.map(() => new D(node.value)) };
      if (node.op === "change" || node.op === "rebase") {
        const a = run(node.value);
        if (
          node.op === "change" &&
          !["quantity", "currency", "index"].includes(a.unit.kind)
        )
          fail("invalid_growth_unit");
        const base =
          node.op === "rebase"
            ? periods.findIndex((p) => p.periodStart === node.basePeriod)
            : -1;
        if (
          node.op === "rebase" &&
          (a.unit.kind !== "index" || base < 0 || !a.values[base]?.gt(0))
        )
          fail("invalid_baseline");
        const values = a.values.map((x, i) => {
          const previous =
            a.values[node.op === "change" ? i - node.lag : base] ?? null;
          if (x === null || previous === null) return null;
          if (previous.isZero()) fail("division_by_zero");
          if (previous.lt(0)) fail("invalid_baseline");
          return node.op === "change"
            ? x.div(previous).minus(1).times(100)
            : x.div(previous).times(100);
        });
        const unit = {
          ...scalar(),
          label: node.op === "change" ? "percent" : "index",
          kind: node.op === "change" ? "rate" : "index",
          scalar: false,
          identity: unitIdentity({
            op: node.op,
            input: a.unit.identity,
            ...(node.op === "change"
              ? { lag: node.lag }
              : { basePeriod: node.basePeriod }),
          }),
        };
        steps.push({ versionId: v.id, operator: node.op, unit: unit.label });
        return { unit, values };
      }
      const a = run(node.left),
        b = run(node.right);
      let unit = { ...a.unit };
      if (node.op === "add" || node.op === "subtract") {
        if (
          a.unit.identity !== b.unit.identity ||
          !["quantity", "currency", "scalar"].includes(a.unit.kind) ||
          a.unit.scale !== b.unit.scale
        )
          fail("incompatible_unit");
      } else if (node.op === "multiply") {
        if (!a.unit.scalar && !b.unit.scalar) fail("incompatible_unit");
        unit = { ...(a.unit.scalar ? b.unit : a.unit) };
      } else if (node.op === "divide") {
        if (!b.unit.scalar && a.unit.identity !== b.unit.identity)
          fail("incompatible_unit");
        if (!b.unit.scalar) unit = scalar();
      } else if (node.op === "per_capita") {
        if (
          b.unit.role !== "population" ||
          b.unit.kind !== "quantity" ||
          b.unit.periodBasis !== "average" ||
          a.unit.periodBasis !== "total" ||
          a.unit.perCapita ||
          !["currency", "quantity"].includes(a.unit.kind)
        )
          fail("invalid_population");
        unit = {
          ...a.unit,
          label: `${a.unit.currency ?? (a.unit.scale === "1" ? a.unit.label : `(${a.unit.label} / ${a.unit.scale})`)}/person${a.unit.priceBasis === "real" ? ` (real; Preise ${a.unit.baseYear})` : a.unit.priceBasis === "nominal" ? " (nominal)" : ""}`,
          perCapita: true,
          scale: "1",
          identity: unitIdentity({
            op: node.op,
            left: a.unit.identity,
            right: b.unit.identity,
          }),
          role: "ordinary",
        };
      } else if (node.op === "percent_gdp") {
        if (
          a.unit.kind !== "currency" ||
          b.unit.kind !== "currency" ||
          b.unit.role !== "gdp" ||
          a.unit.currency !== b.unit.currency ||
          !a.unit.currency ||
          a.unit.priceBasis !== b.unit.priceBasis ||
          a.unit.periodBasis !== "total" ||
          b.unit.periodBasis !== "total" ||
          a.unit.perCapita ||
          b.unit.perCapita ||
          (a.unit.priceBasis === "real" &&
            (!a.unit.baseYear || a.unit.baseYear !== b.unit.baseYear))
        )
          fail("invalid_gdp");
        unit = {
          ...scalar(),
          label: "percent of GDP",
          kind: "rate",
          scalar: false,
          identity: unitIdentity({
            op: node.op,
            left: a.unit.identity,
            right: b.unit.identity,
          }),
        };
      } else if (node.op === "deflate") {
        if (
          a.unit.kind !== "currency" ||
          a.unit.priceBasis !== "nominal" ||
          b.unit.role !== "price_index" ||
          b.unit.kind !== "index" ||
          b.unit.periodBasis !== "index" ||
          !b.unit.baseYear
        )
          fail("invalid_price_index");
        unit = {
          ...a.unit,
          label: a.unit.perCapita
            ? `${a.unit.currency}/person (real; Preise ${b.unit.baseYear})`
            : `${a.unit.label} (real; Preise ${b.unit.baseYear})`,
          baseYear: b.unit.baseYear,
          priceBasis: "real",
          identity: unitIdentity({
            op: node.op,
            left: a.unit.identity,
            right: b.unit.identity,
          }),
          role: "ordinary",
        };
      }
      unit = { ...unit, role: "ordinary" };
      const values = a.values.map((x, i) => {
        const y = b.values[i] ?? null;
        if (x === null || y === null) return null;
        if (node.op === "add") return x.plus(y);
        if (node.op === "subtract") return x.minus(y);
        if (node.op === "multiply") return x.times(y);
        if (y.isZero()) fail("division_by_zero");
        if (
          ["per_capita", "percent_gdp", "deflate"].includes(node.op) &&
          y.lte(0)
        )
          fail("invalid_denominator");
        const ratio = x.div(y);
        if (node.op === "per_capita")
          return ratio.times(a.unit.scale).div(b.unit.scale);
        if (node.op === "percent_gdp")
          return ratio.times(a.unit.scale).div(b.unit.scale).times(100);
        if (node.op === "deflate") return ratio.times(100);
        return ratio;
      });
      steps.push({ versionId: v.id, operator: node.op, unit: unit.label });
      return { unit, values };
    }
    const result = run(v.spec.ast);
    if (
      result.values.some(
        (x) => x !== null && (!x.isFinite() || x.abs().gte("1e30")),
      )
    )
      fail("numeric_budget");
    computed.set(v.id, result);
  }
  const result = computed.get(root)!;
  return {
    kind: "derived" as const,
    name: ordered.at(-1)!.name,
    formulaVersionId: root,
    versionNo: ordered.at(-1)!.versionNo,
    profile: FORMULA_PROFILE,
    definitions: ordered,
    semantics,
    unit: result.unit.label,
    from,
    to,
    snapshotAt,
    sources: inputs,
    steps,
    periods: periods.flatMap((p, i) =>
      p.periodStart < from
        ? []
        : [
            {
              periodStart: p.periodStart,
              periodEnd: p.periodEnd,
              value: result.values[i]?.toFixed(10) ?? null,
              status:
                result.values[i] === null
                  ? "missing-input-or-baseline"
                  : "derived",
            },
          ],
    ),
    warnings: [
      "Berechnete Werte; Originalmessungen, Formelversionen und Rundungsprofil sind separat dokumentiert. Keine Kausalitätsaussage.",
    ],
  };
}
