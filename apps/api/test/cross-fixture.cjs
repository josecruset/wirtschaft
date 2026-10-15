const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stamp = "2025-01-01T00:00:00.000000Z";
const source = (
  n,
  values = Array.from({ length: 12 }, (_, i) => String(i + 1)),
  frequency = "monthly",
) => ({
  series: {
    id: id(n),
    indicatorId: id(n + 100),
    regionId: id(50),
    indicator: { definition: "Synthetic " + n, name: "Synthetic " + n },
    region: { name: "Synthetic region" },
    unit: n === 1 ? "persons" : "EUR",
    baseYear: null,
    frequency,
    methodology: "Synthetic",
    seasonalAdjustment: "unadjusted",
    timeZone: "UTC",
    weekStartsOn: 1,
    warnings: [],
    dataset: {},
  },
  observations: values.map((value, i) => ({
    id: String(n * 100 + i + 1),
    periodStart: new Date(Date.UTC(2024, i, 1)).toISOString().slice(0, 10),
    periodEnd: new Date(Date.UTC(2024, i + 1, 1)).toISOString().slice(0, 10),
    value,
    status: value === null ? "missing" : "final",
    statusReason: value === null ? "Synthetic missing" : null,
    revisionNo: 1,
    sourceVintage: "synthetic",
    publishedAt: null,
    importedAt: stamp,
    sourceUpdatedAt: null,
    retrievedAt: null,
    sourceFlags: null,
    payloadSha256: null,
    sourceUrl: null,
    attribution: null,
  })),
});
const review = {
  kind: "quantity",
  role: "ordinary",
  currency: null,
  scale: "1",
  priceBasis: "none",
  periodBasis: "total",
  citation: "Synthetic operator review",
};
const req = (patch = {}) => ({
  kind: "analysis",
  inputs: [1, 2].map((n) => ({
    seriesId: id(n),
    axis: "left",
    aggregation: "none",
  })),
  from: "2024-01-01",
  to: "2025-01-01",
  mode: "scatter",
  alignment: { policy: "exact", frequency: "monthly" },
  normalization: { method: "none" },
  lag: 0,
  x: 0,
  y: 1,
  correlate: true,
  ...patch,
});
const evidence = (inputs = [source(1), source(2)]) => ({
  inputs,
  semantics: Object.fromEntries(
    inputs.map((i) => [i.series.id, { ...review }]),
  ),
  versions: [],
  selection: { from: "2024-01-01", to: "2025-01-01" },
  snapshotAt: stamp,
});
module.exports = { id, source, review, req, evidence };
