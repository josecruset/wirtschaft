// Synthetic wire fixture for UI tests only.
import type { AnalysisResult } from "./AnalysisChart";
import { fixtureComparison, fixtureSeries } from "./test-fixtures";
export const analysisFixture: AnalysisResult = {
  kind: "analysis",
  profile: {
    id: "cross-analysis-v1",
    precision: 60,
    places: 10,
    rounding: "half-even",
    missing: "complete-periods-and-pairwise",
    maxWork: 128000,
  },
  from: "2024-01-01",
  to: "2024-03-01",
  snapshotAt: "2025-01-01T00:00:00Z",
  mode: "scatter",
  alignment: { policy: "exact", frequency: "monthly" },
  normalization: { method: "none" },
  lag: 1,
  lagDefinition: "x(t), y(t+lag); monthly",
  x: 0,
  y: 1,
  series: fixtureSeries.map((metadata, index) => ({
    index,
    kind: "measurement",
    name: metadata.region.name,
    unit: index ? "EUR" : "persons",
    axis: "left",
    dimension: String(index),
    frequency: "monthly",
    metadata,
    review: null,
    formula: null,
    steps: ["exact periods"],
    baseline: null,
    mean: null,
    standardDeviation: null,
  })),
  periods: fixtureComparison.periods.map((p) => ({
    ...p,
    values: p.values.map((v) => ({
      value: v.value,
      sourcePeriods: [p.periodStart],
      missingReason: v.value === null ? "suppressed" : null,
    })),
  })),
  pairs: [
    {
      xPeriod: "2024-01-01",
      yPeriod: "2024-02-01",
      x: "100.1234567890",
      y: "110.0000000000",
    },
  ],
  association: {
    pearson: null,
    reason: "insufficient_pairs",
    n: 1,
    candidatePairs: 1,
    missingPairs: 0,
    missingRule: "pairwise complete",
  },
  sources: fixtureSeries.map((series, i) => ({
    series,
    observations: fixtureComparison.periods.flatMap((p) =>
      p.values[i]!.observation ? [p.values[i]!.observation!] : [],
    ),
  })),
  warnings: ["Synthetic fixtures only. Korrelation ist keine Kausalität."],
};
