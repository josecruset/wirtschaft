const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseFormula,
  dependencyClosure,
  evaluateFormula,
} = require("../dist/formulas/model");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const input = (name) => ({ op: "input", name });
const decimal = (value) => ({ op: "decimal", value });
const spec = (ast, bindings = { x: { seriesId: id(1) } }) => ({
  formatVersion: 1,
  ast,
  bindings,
});
const version = (ast, bindings) => ({
  id: id(10),
  formulaId: id(20),
  versionNo: 1,
  name: "Synthetic",
  spec: spec(ast, bindings),
});
const observations = (values) =>
  values.map((value, i) => ({
    id: String(i + 1),
    periodStart: `2024-0${i + 1}-01`,
    periodEnd: `2024-0${i + 2}-01`,
    value,
    status: value === null ? "missing" : "final",
  }));
function source(n = 1, values = ["100", "110", null]) {
  return {
    series: {
      id: id(n),
      indicatorId: id(n + 100),
      indicator: { definition: "Synthetic" },
      regionId: id(50),
      unit: "index",
      baseYear: 2020,
      frequency: "monthly",
      methodology: "Synthetic",
      seasonalAdjustment: "unadjusted",
      timeZone: "UTC",
      weekStartsOn: 1,
      warnings: [],
    },
    observations: observations(values),
  };
}
const bounds = { from: "2024-01-01", to: "2024-04-01" };
test("formula connection failures are sanitized as 503 before acquiring a transaction", async () => {
  const { FormulaDatabase } = require("../dist/formulas/database");
  const db = new FormulaDatabase(
    "postgresql://fixture:fixture-only-not-a-secret@127.0.0.1:1/fixture_test",
  );
  db.pool.connect = async () => {
    throw new Error("private connection diagnostics");
  };
  try {
    await assert.rejects(
      db.transaction(async () => true),
      (e) => e.status === 503 && !e.message.includes("private connection"),
    );
  } finally {
    await db.onModuleDestroy();
  }
});
test("preview and internal dashboard captures share a bounded execution budget that releases on failure and rolls over", async () => {
  const { FormulaExecutionBudget } = require("../dist/formulas/limits");
  let now = 0,
    release;
  const gate = new FormulaExecutionBudget(() => now),
    pending = new Promise((resolve) => {
      release = resolve;
    });
  const a = gate.run(() => pending),
    b = gate.run(() => pending);
  await assert.rejects(
    gate.run(async () => true),
    (e) => e.status === 429,
  );
  release();
  await Promise.all([a, b]);
  await assert.rejects(
    gate.run(async () => {
      throw new Error("synthetic");
    }),
    /synthetic/,
  );
  for (let i = 3; i < 30; i++) await gate.run(async () => true);
  await assert.rejects(
    gate.run(async () => true),
    (e) => e.status === 429,
  );
  now = 60001;
  assert.equal(await gate.run(async () => true), true);
});
const evaluate = (v, sources = [source()], semantics = {}, window = bounds) =>
  evaluateFormula(
    v.id,
    [v],
    sources,
    semantics,
    window,
    "2025-01-01T00:00:00Z",
  );
test("AST is a closed versioned language: rejects executable strings, prototypes, unknown keys, unused bindings and structural budgets", () => {
  const good = spec({
    op: "multiply",
    left: input("x"),
    right: decimal("0.1"),
  });
  assert.deepEqual(parseFormula(good), good);
  for (const bad of [
    "x*2",
    { ...good, formatVersion: 2 },
    { ...good, sql: "SELECT 1" },
    spec({ op: "eval", value: "process.exit()" }),
    spec(decimal("NaN")),
    spec(input("other")),
    spec(input("x"), { x: { seriesId: id(1), owner: id(2) } }),
    spec(input("x"), JSON.parse('{"__proto__":{"seriesId":"' + id(1) + '"}}')),
    spec({ op: "decimal", value: "1e999" }),
    spec({ op: "change", value: input("x"), lag: 25 }),
  ])
    assert.throws(() => parseFormula(bad));
  let deep = input("x");
  for (let i = 0; i < 9; i++) deep = { op: "change", value: deep, lag: 1 };
  assert.throws(() => parseFormula(spec(deep)));
  const wide = (d) =>
    d ? { op: "add", left: wide(d - 1), right: wide(d - 1) } : input("x");
  assert.throws(() => parseFormula(spec(wide(6))));
});
test("dependency references are exact versions, bounded and cyclic formula ancestry is rejected even across older versions", () => {
  const a = version(input("x"), { x: { formulaVersionId: id(11) } });
  const b = { ...version(input("x")), id: id(11), formulaId: id(21) };
  assert.deepEqual(
    dependencyClosure(a.id, [a, b]).map((v) => v.id),
    [b.id, a.id],
  );
  for (const versions of [
    [a],
    [a, { ...b, formulaId: a.formulaId }],
    [a, { ...b, spec: spec(input("x"), { x: { formulaVersionId: a.id } }) }],
    [b, b],
  ])
    assert.throws(() => dependencyClosure(a.id, versions));
});
test("dependency execution order is canonical across JSON/jsonb binding-key order", () => {
  const a = version({ op: "multiply", left: input("x"), right: decimal("2") }),
    b = {
      ...version({ op: "multiply", left: input("x"), right: decimal("3") }),
      id: id(11),
      formulaId: id(21),
    };
  const bindings = {
    z: { formulaVersionId: a.id },
    aa: { formulaVersionId: b.id },
  };
  const r = {
    ...version(
      { op: "divide", left: input("z"), right: input("aa") },
      bindings,
    ),
    id: id(12),
    formulaId: id(22),
  };
  const run = (v) =>
    evaluateFormula(
      r.id,
      [a, b, v],
      [source()],
      {},
      bounds,
      "2025-01-01T00:00:00Z",
    );
  assert.deepEqual(
    run(r),
    run({
      ...r,
      spec: { ...r.spec, bindings: { aa: bindings.aa, z: bindings.z } },
    }),
  );
});
test("derived unit identities include actual currency/denominator semantics and transformed inputs lose reviewed denominator authority", () => {
  const eur = source(1, ["2", "3", null]),
    usd = source(2, ["2", "3", null]),
    pop = source(3, ["100", "150", null]);
  eur.series.unit = "EUR";
  usd.series.unit = "USD";
  pop.series.unit = "persons";
  const money = {
    kind: "currency",
    role: "ordinary",
    currency: "EUR",
    scale: "1",
    priceBasis: "nominal",
    periodBasis: "total",
    citation: "Synthetic reviewed",
  };
  const semantics = {
    [id(1)]: money,
    [id(2)]: { ...money, currency: "USD" },
    [id(3)]: {
      ...money,
      kind: "quantity",
      role: "population",
      currency: null,
      priceBasis: "none",
      periodBasis: "average",
    },
  };
  const ast = { op: "per_capita", left: input("x"), right: input("p") };
  const a = version(ast, { x: { seriesId: id(1) }, p: { seriesId: id(3) } }),
    b = {
      ...version(ast, { x: { seriesId: id(2) }, p: { seriesId: id(3) } }),
      id: id(11),
      formulaId: id(21),
    };
  const r = {
    ...version(
      { op: "add", left: input("a"), right: input("b") },
      { a: { formulaVersionId: a.id }, b: { formulaVersionId: b.id } },
    ),
    id: id(12),
    formulaId: id(22),
  };
  assert.throws(
    () =>
      evaluateFormula(
        r.id,
        [a, b, r],
        [eur, usd, pop],
        semantics,
        bounds,
        "2025-01-01T00:00:00Z",
      ),
    (e) => e.code === "incompatible_unit",
  );
  const changed = version(
    {
      op: "per_capita",
      left: input("x"),
      right: { op: "multiply", left: input("p"), right: decimal("2") },
    },
    { x: { seriesId: id(1) }, p: { seriesId: id(3) } },
  );
  assert.throws(
    () =>
      evaluate(changed, [eur, pop], {
        [id(1)]: money,
        [id(3)]: semantics[id(3)],
      }),
    (e) => e.code === "invalid_population",
  );
});
test("lossless decimal arithmetic rounds half-even only at the output and preserves source strings", () => {
  const s = source(1, [
    "99999999999999999999.1234567890",
    "0.0000000005",
    "0.0000000015",
  ]);
  const v = version({
    op: "multiply",
    left: input("x"),
    right: decimal("0.1"),
  });
  const result = evaluate(v, [s]);
  assert.deepEqual(
    result.periods.map((p) => p.value),
    ["9999999999999999999.9123456789", "0.0000000000", "0.0000000002"],
  );
  assert.equal(
    result.sources[0].observations[0].value,
    "99999999999999999999.1234567890",
  );
  assert.equal(result.profile.id, "formula-v1");
});
test("lag uses canonical previous periods including out-of-window observations and missing gaps never shift the baseline", () => {
  const v = version({ op: "change", value: input("x"), lag: 1 });
  assert.deepEqual(
    evaluate(v).periods.map((p) => p.value),
    [null, "10.0000000000", null],
  );
  assert.equal(
    evaluate(v, [source()], {}, { from: "2024-02-01", to: "2024-04-01" })
      .periods[0].value,
    "10.0000000000",
  );
  assert.deepEqual(
    evaluate(v, [source(1, ["100", null, "120"])]).periods.map((p) => p.value),
    [null, null, null],
  );
  assert.throws(
    () => evaluate(v, [source(1, ["0", "1", null])]),
    (e) => e.code === "division_by_zero",
  );
});
test("eligible rebase requires a positive exact-period index baseline; rates cannot be rebased or added", () => {
  const v = version({
    op: "rebase",
    value: input("x"),
    basePeriod: "2024-02-01",
  });
  assert.equal(evaluate(v).periods[1].value, "100.0000000000");
  for (const base of [null, "0", "-1"])
    assert.throws(() => evaluate(v, [source(1, ["100", base, null])]));
  assert.throws(
    () => evaluate(version({ op: "add", left: input("x"), right: input("x") })),
    (e) => e.code === "incompatible_unit",
  );
});
test("calendar, region, units, operation budget and zero denominators fail closed", () => {
  const v = version(
    { op: "divide", left: input("x"), right: input("y") },
    { x: { seriesId: id(1) }, y: { seriesId: id(2) } },
  );
  assert.throws(
    () => evaluate(v, [source(), source(2)]),
    (e) => e.code === "incompatible_unit",
  );
  for (const change of [
    { regionId: id(90) },
    { frequency: "daily" },
    { timeZone: "Europe/Madrid" },
    { seasonalAdjustment: "adjusted" },
  ]) {
    const s = source(2);
    Object.assign(s.series, change);
    assert.throws(
      () => evaluate(v, [source(), s]),
      (e) => e.code === "incompatible_calendar_or_region",
    );
  }
  assert.throws(
    () =>
      evaluate(
        version({ op: "divide", left: input("x"), right: decimal("0") }),
      ),
    (e) => e.code === "division_by_zero",
  );
  const s = source();
  s.observations[0].periodEnd = "2024-02-02";
  assert.throws(
    () => evaluate(version(input("x")), [s]),
    (e) => e.code === "incompatible_calendar",
  );
});
test("per-capita, GDP and deflation require reviewed denominator semantics, correct scale, currency and period basis", () => {
  const x = source(1, ["2", "3", null]),
    y = source(2, ["1000", "1500", null]);
  x.series.unit = "million EUR";
  y.series.unit = "persons";
  const bindings = { x: { seriesId: id(1) }, y: { seriesId: id(2) } };
  const make = (op) =>
    version({ op, left: input("x"), right: input("y") }, bindings);
  const money = {
    kind: "currency",
    role: "ordinary",
    currency: "EUR",
    scale: "1000000",
    priceBasis: "nominal",
    periodBasis: "total",
    citation: "Synthetic reviewed metadata",
  };
  const population = {
    ...money,
    kind: "quantity",
    role: "population",
    currency: null,
    scale: "1",
    priceBasis: "none",
    periodBasis: "average",
  };
  const semantics = { [id(1)]: money, [id(2)]: population };
  assert.throws(
    () => evaluate(make("per_capita"), [x, y]),
    (e) => e.code === "invalid_population",
  );
  assert.equal(
    evaluate(make("per_capita"), [x, y], semantics).periods[0].value,
    "2000.0000000000",
  );
  x.series.unit = "thousand units";
  const quantity = {
    ...population,
    role: "ordinary",
    scale: "1000",
    periodBasis: "total",
  };
  const normalized = evaluate(make("per_capita"), [x, y], {
    ...semantics,
    [id(1)]: quantity,
  });
  assert.equal(normalized.periods[0].value, "2.0000000000");
  assert.equal(normalized.unit, "(thousand units / 1000)/person");
  x.series.unit = "million EUR";
  assert.throws(() =>
    evaluate(make("per_capita"), [x, y], {
      ...semantics,
      [id(2)]: { ...population, periodBasis: "end" },
    }),
  );
  const gdp = { ...money, role: "gdp", scale: "1000" };
  assert.equal(
    evaluate(make("percent_gdp"), [x, y], { ...semantics, [id(2)]: gdp })
      .periods[0].value,
    "200.0000000000",
  );
  assert.throws(() =>
    evaluate(make("percent_gdp"), [x, y], {
      ...semantics,
      [id(2)]: { ...gdp, currency: "USD" },
    }),
  );
  y.series.unit = "index";
  y.observations = observations(["125", "150", null]);
  const price = {
    ...population,
    kind: "index",
    role: "price_index",
    periodBasis: "index",
  };
  assert.equal(
    evaluate(make("deflate"), [x, y], { ...semantics, [id(2)]: price })
      .periods[0].value,
    "1.6000000000",
  );
  y.observations[0].value = "0";
  assert.throws(() =>
    evaluate(make("deflate"), [x, y], { ...semantics, [id(2)]: price }),
  );
});
test("full-cell work budget bounds repeated dependency calculations before allocating unbounded results", () => {
  const day = (i) =>
    new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
  const s = source(1);
  s.series.frequency = "daily";
  s.observations = Array.from({ length: 2000 }, (_, i) => ({
    periodStart: day(i),
    periodEnd: day(i + 1),
    value: "1",
  }));
  // 63 AST nodes * 2000 cells = 126000; one additional derived version exceeds 128000.
  const tree = (depth) =>
    depth
      ? { op: "multiply", left: tree(depth - 1), right: tree(depth - 1) }
      : decimal("1");
  const ast = tree(5);
  ast.left.left.left.left.left = input("x");
  const first = version(ast),
    second = {
      ...version(
        { op: "multiply", left: input("x"), right: decimal("2") },
        { x: { formulaVersionId: first.id } },
      ),
      id: id(11),
      formulaId: id(21),
    };
  assert.throws(
    () =>
      evaluateFormula(
        second.id,
        [first, second],
        [s],
        {},
        { from: day(0), to: day(2000) },
        "2026-01-01T00:00:00Z",
      ),
    (e) => e.code === "work_budget",
  );
});
test("deep derived index chains retain bounded semantic identities rather than exponentially escaped strings", () => {
  const versions = [];
  for (let i = 0; i < 8; i++) {
    let ast = input("x");
    for (let depth = 0; depth < 7; depth++)
      ast = { op: "rebase", value: ast, basePeriod: "2024-01-01" };
    const bindings = {
      x: i ? { formulaVersionId: id(10 + i - 1) } : { seriesId: id(1) },
    };
    versions.push({
      ...version(ast, bindings),
      id: id(10 + i),
      formulaId: id(30 + i),
    });
  }
  const result = evaluateFormula(
    id(17),
    versions,
    [source()],
    {},
    bounds,
    "2025-01-01T00:00:00Z",
  );
  assert.equal(result.periods[0].value, "100.0000000000");
  assert.equal(result.steps.length, 56);
});
test("correlation uses defined lag direction and pairwise gaps, rejects constants, and preserves the same-indicator guard", () => {
  const { correlation } = require("../dist/analysis/correlation");
  const { alignComparison } = require("../dist/analysis/model");
  const a = source(1, ["1", "2", "3", "4"]),
    b = source(2, ["2", "4", "6", "8"]);
  b.series.indicatorId = a.series.indicatorId;
  const req = { ...bounds, to: "2024-05-01", mode: "level" };
  const aligned = alignComparison(req, [a, b], "2025-01-01T00:00:00Z");
  const r = correlation(aligned, 0);
  assert.equal(r.pearson, "1.0000000000");
  assert.equal(r.covariance, "2.5000000000");
  assert.equal(r.n, 4);
  assert.equal(correlation(aligned, 1).n, 3);
  b.observations[1].value = null;
  const missing = correlation(
    alignComparison(req, [a, b], "2025-01-01T00:00:00Z"),
    0,
  );
  assert.equal(missing.n, 3);
  assert.equal(missing.missingPairs, 1);
  assert.throws(
    () => correlation(aligned, 2),
    (e) => e.code === "insufficient_pairs",
  );
  b.observations = observations(["1", "1", "1", "1"]);
  assert.throws(
    () => correlation(alignComparison(req, [a, b], "2025-01-01T00:00:00Z"), 0),
    (e) => e.code === "constant_series",
  );
  b.series.indicatorId = id(88);
  assert.throws(
    () => alignComparison(req, [a, b], "2025-01-01T00:00:00Z"),
    (e) => e.code === "incompatible_definition",
  );
});
