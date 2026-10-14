const { test } = require("node:test");
const assert = require("node:assert/strict");
const { alignComparison, parseComparison } = require("../dist/analysis/model");
function inputs({
  frequency = "monthly",
  value = "99999999999999999999.1234567890",
  baseline = "1.0000000000",
} = {}) {
  return [0, 1].map((i) => ({
    series: {
      id: String(i),
      indicatorId: "shared-definition",
      indicator: { definition: "synthetic", name: "Test" },
      region: { name: String(i) },
      unit: "index",
      baseYear: 2025,
      frequency,
      methodology: "synthetic",
      seasonalAdjustment: "unadjusted",
      timeZone: "UTC",
      weekStartsOn: 1,
      warnings: [],
    },
    observations: [
      {
        periodStart: "2024-01-01",
        periodEnd: frequency === "annual" ? "2025-01-01" : "2024-02-01",
        value: baseline,
      },
      ...(frequency === "annual"
        ? []
        : [{ periodStart: "2024-02-01", periodEnd: "2024-03-01", value }]),
    ],
  }));
}
test("reindexing preserves 30-digit original measurements and decimal half-even rounding", () => {
  const result = alignComparison(
    {
      from: "2024-01-01",
      to: "2024-03-01",
      mode: "index",
      basePeriod: "2024-01-01",
    },
    inputs(),
    "2025-01-01T00:00:00Z",
  );
  assert.equal(
    result.periods[1].values[0].value,
    "9999999999999999999912.3456789000",
  );
  assert.equal(
    result.periods[1].values[0].observation.value,
    "99999999999999999999.1234567890",
  );
  const rounded = alignComparison(
    {
      from: "2024-01-01",
      to: "2024-03-01",
      mode: "index",
      basePeriod: "2024-01-01",
    },
    inputs({ value: "1.0000000001", baseline: "128" }),
    "2025-01-01T00:00:00Z",
  );
  assert.equal(rounded.periods[1].values[0].value, "0.7812500001");
});
test("zero/missing baselines reject, annual empty periods remain explicit and out-of-range boundaries cannot become malformed dates", () => {
  const request = {
    from: "2024-01-01",
    to: "2026-01-01",
    mode: "index",
    basePeriod: "2024-01-01",
  };
  for (const baseline of ["0", null])
    assert.throws(
      () =>
        alignComparison(request, inputs({ baseline }), "2025-01-01T00:00:00Z"),
      /Incompatible comparison/,
    );
  const result = alignComparison(
    { ...request, mode: "level" },
    inputs({ frequency: "annual" }),
    "2025-01-01T00:00:00Z",
  );
  assert.equal(result.periods[1].values[0].observation, null);
  assert.equal(result.periods[1].values[0].value, null);
  assert.throws(() =>
    alignComparison(
      { from: "9999-01-01", to: "9999-12-31", mode: "level" },
      inputs({ frequency: "annual" }).map((i) => ({ ...i, observations: [] })),
      "2025-01-01T00:00:00Z",
    ),
  );
});
test("body accepts exact per-series selectors in stable order and rejects arbitrary expressions", () => {
  const ids = [
    "00000000-0000-4000-8000-000000000102",
    "00000000-0000-4000-8000-000000000101",
  ];
  const body = {
    from: "2024-01-01",
    to: "2024-03-01",
    series: ids.map((seriesId) => ({ seriesId, revisionNo: 1 })),
  };
  assert.deepEqual(
    parseComparison(body).series.map((s) => s.seriesId),
    ids,
  );
  assert.throws(() => parseComparison({ ...body, formula: "process.exit()" }));
  assert.throws(() =>
    parseComparison({
      ...body,
      series: [{ seriesId: ids[0], revisionNo: "1" }, body.series[1]],
    }),
  );
});
