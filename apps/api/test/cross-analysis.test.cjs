const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  analyze,
  parseAnalysis,
  captureAnalysis,
  replayAnalysis,
  sharedAnalysis,
} = require("../dist/cross-analysis/model");
const { checksum, canonical } = require("../dist/manifests/model");
const { id, source, req, evidence } = require("./cross-fixture.cjs");
const code = (expected) => (e) => e.code === expected;
test("cross-domain shared axis refuses unlike scales, explicit dual axes and scatter retain exact decimals and definitions", () => {
  const e = evidence([
    source(1, ["99999999999999999999.1234567890", null, "0"]),
    source(2, ["1", "2", "3"]),
  ]);
  assert.throws(
    () => analyze(req({ mode: "overlay" }), e),
    code("incompatible_axis"),
  );
  const dual = req({
    mode: "dual-axis",
    inputs: [
      { seriesId: id(1), axis: "left", aggregation: "none" },
      { seriesId: id(2), axis: "right", aggregation: "none" },
    ],
  });
  const result = analyze(dual, e);
  assert.equal(
    result.periods[0].values[0].value,
    "99999999999999999999.1234567890",
  );
  assert.equal(result.series[1].axis, "right");
  assert.equal(result.association.n, 2);
  assert.equal(result.association.missingPairs, 10);
  assert.ok(result.warnings.some((w) => w.includes("Doppelachsen")));
});
test("positive and negative lag uses target calendar periods, never next available row; missingness and Pearson report N", () => {
  const e = evidence([
    source(1, ["1", "2", null, "4", "5"]),
    source(2, ["0", "2", "4", "6", "8", "10"]),
  ]);
  const positive = analyze(req({ lag: 1 }), e);
  assert.equal(positive.association.pearson, "1.0000000000");
  assert.equal(positive.association.n, 4);
  assert.equal(positive.pairs[0].yPeriod, "2024-02-01");
  assert.equal(positive.pairs[2].xPeriod, "2024-04-01");
  const negative = analyze(req({ lag: -1 }), e);
  assert.equal(negative.pairs[0].xPeriod, "2024-02-01");
  assert.equal(negative.pairs[0].yPeriod, "2024-01-01");
  const constant = analyze(
    req(),
    evidence([source(1, ["1", "1", "1"]), source(2, ["2", "3", "4"])]),
  );
  assert.equal(constant.association.reason, "constant_series");
  assert.equal(constant.association.pearson, null);
});
test("explicit stock/flow aggregation requires full canonical coverage and reviewed metadata; rates, indices and upsampling fail specifically", () => {
  const r = req({
    alignment: { policy: "aggregate", frequency: "annual" },
    inputs: [1, 2].map((n) => ({
      seriesId: id(n),
      axis: "left",
      aggregation: "sum",
    })),
  });
  assert.equal(
    analyze(r, evidence()).periods[0].values[0].value,
    "78.0000000000",
  );
  const e = evidence();
  e.semantics[id(2)].periodBasis = "end";
  r.inputs[1].aggregation = "end";
  assert.equal(analyze(r, e).periods[0].values[1].value, "12");
  e.inputs[0].observations.splice(3, 1);
  assert.equal(analyze(r, e).periods[0].values[0].value, null);
  e.semantics[id(1)].kind = "rate";
  assert.throws(() => analyze(r, e), code("weights_required"));
  e.semantics[id(1)].kind = "index";
  assert.throws(() => analyze(r, e), code("weights_required"));
  assert.throws(
    () =>
      analyze(
        req({ alignment: { policy: "aggregate", frequency: "daily" } }),
        evidence(),
      ),
    code("unsupported_frequency"),
  );
  assert.throws(
    () => analyze(req({ from: "2024-01-02" }), evidence()),
    code("partial_target_period"),
  );
});
test("common index checks every positive exact baseline; z-scores document population SD and preserve originals", () => {
  const r = req({
      mode: "overlay",
      normalization: { method: "index", basePeriod: "2024-01-01" },
    }),
    e = evidence();
  const result = analyze(r, e);
  assert.equal(result.series[0].baseline, "1");
  assert.equal(result.periods[1].values[0].value, "200.0000000000");
  assert.equal(result.sources[0].observations[1].value, "2");
  for (const value of ["0", null, "-1"]) {
    const bad = evidence();
    bad.inputs[1].observations[0].value = value;
    if (value === null) {
      bad.inputs[1].observations[0].status = "missing";
      bad.inputs[1].observations[0].statusReason = "synthetic";
    }
    assert.throws(() => analyze(r, bad), code("invalid_baseline"));
  }
  const z = analyze(
    req({ mode: "overlay", normalization: { method: "zscore" } }),
    e,
  );
  assert.equal(z.series[0].mean, "6.5000000000");
  assert.equal(z.series[0].standardDeviation, "3.4520525295");
});
test("calendar, region semantics and strict request bounds prevent invented joins and hostile options", () => {
  const e = evidence();
  e.inputs[1].series.timeZone = "Europe/Madrid";
  assert.throws(() => analyze(req(), e), code("incompatible_calendar"));
  e.inputs[1].series.timeZone = "UTC";
  e.inputs[1].series.regionId = id(51);
  assert.ok(
    analyze(req(), e).warnings.some((w) =>
      w.includes("Unterschiedliche Regionen"),
    ),
  );
  for (const bad of [
    req({ lag: 13 }),
    req({ lag: -13 }),
    req({ x: 2 }),
    req({ x: 1 }),
    req({ mode: "sql" }),
    req({ owner: id(2) }),
    req({ normalization: { method: "index" } }),
    req({ inputs: Array(9).fill(req().inputs[0]) }),
    req({ alignment: { policy: "interpolate", frequency: "monthly" } }),
    req({ to: "2036-01-01" }),
  ])
    assert.throws(() => parseAnalysis(bad));
  assert.deepEqual(parseAnalysis(req()), req());
});
test("analysis manifest v3 verifies profile, exact source grids, parameters and result hash; no correction/latest fallback", () => {
  const captured = captureAnalysis(req(), evidence());
  assert.equal(
    replayAnalysis(captured.text, captured.checksum),
    captured.canonicalResult,
  );
  for (const change of [
    (m) => m.sourceGrids[0].pop(),
    (m) => (m.resultChecksum = "0".repeat(64)),
    (m) => (m.parameters.lag = 1),
    (m) => (m.algorithm.id = "future"),
    (m) => (m.inputs[0].observations[0].value = "111"),
  ]) {
    const m = JSON.parse(captured.text);
    change(m);
    const text = canonical(m);
    assert.equal(replayAnalysis(text, checksum(text)), null);
  }
});
test("formula-v1 integrates named population/GDP/deflation/growth calculations and preserves exact owned versions", () => {
  const e = evidence(),
    v = {
      id: id(70),
      formulaId: id(71),
      versionNo: 1,
      name: "Private test formula",
      spec: {
        formatVersion: 1,
        ast: {
          op: "per_capita",
          left: { op: "input", name: "x" },
          right: { op: "input", name: "p" },
        },
        bindings: { x: { seriesId: id(1) }, p: { seriesId: id(2) } },
      },
    };
  e.versions = [v];
  e.semantics[id(2)].role = "population";
  e.semantics[id(2)].periodBasis = "average";
  const r = req({
    inputs: [
      { formulaVersionId: v.id, axis: "left", aggregation: "none" },
      req().inputs[0],
    ],
  });
  const result = analyze(r, e);
  assert.equal(result.series[0].kind, "derived");
  assert.equal(result.periods[0].values[0].value, "1.0000000000");
  assert.equal(result.series[0].formula.formulaVersionId, v.id);
  const safe = JSON.stringify(sharedAnalysis(result));
  assert.ok(!safe.includes(v.id));
  assert.ok(!safe.includes(v.name));
  assert.ok(!safe.includes("bindings"));
  e.inputs[1].series.regionId = id(52);
  assert.throws(() => analyze(r, e), code("incompatible_calendar_or_region"));
});
