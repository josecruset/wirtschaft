import type { SchemaObject } from "@nestjs/swagger/dist/interfaces/open-api-spec.interface";
import { ANALYSIS_PROFILE } from "./model";
const ref = (name: string) => ({ $ref: "#/components/schemas/" + name });
const text = { type: "string" } as const,
  day = { ...text, format: "date" },
  id = { ...text, format: "uuid" },
  integer = { type: "integer", minimum: 0 } as const;
const nil = (s: SchemaObject | { $ref: string }): SchemaObject => ({
  anyOf: [s, { type: "null" } as unknown as SchemaObject],
});
const arr = (
  items: SchemaObject | { $ref: string },
  maxItems: number,
  minItems = 0,
): SchemaObject => ({ type: "array", items, maxItems, minItems });
const obj = (
  properties: Record<string, SchemaObject | { $ref: string }>,
  required = Object.keys(properties),
): SchemaObject => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const commonSelection = {
  axis: { ...text, enum: ["left", "right"] },
  aggregation: { ...text, enum: ["none", "sum", "end"] },
};
const seriesProperties = {
  index: integer,
  kind: { ...text, enum: ["measurement", "derived"] },
  name: text,
  unit: text,
  axis: commonSelection.axis,
  dimension: text,
  frequency: text,
  metadata: ref("SeriesDto"),
  review: nil(ref("FormulaSemantics")),
  formula: nil(ref("FormulaResult")),
  steps: arr(text, 512),
  baseline: nil(text),
  mean: nil(text),
  standardDeviation: nil(text),
};
const properties = {
  kind: { ...text, enum: ["analysis"] },
  profile: ref("AnalysisProfile"),
  from: day,
  to: day,
  snapshotAt: { ...text, format: "date-time" },
  mode: { ...text, enum: ["overlay", "dual-axis", "scatter"] },
  alignment: ref("AnalysisAlignment"),
  normalization: ref("AnalysisNormalization"),
  lag: { type: "integer", minimum: -12, maximum: 12 } as SchemaObject,
  lagDefinition: text,
  x: integer,
  y: integer,
  series: arr(ref("AnalysisSeries"), 8, 2),
  periods: arr(
    obj({
      periodStart: day,
      periodEnd: day,
      values: arr(
        obj({
          value: nil(text),
          sourcePeriods: arr(day, 2000),
          missingReason: nil(text),
        }),
        8,
        2,
      ),
    }),
    2000,
  ),
  pairs: arr(obj({ xPeriod: day, yPeriod: day, x: text, y: text }), 2000),
  association: obj({
    pearson: nil(text),
    reason: nil(text),
    n: { ...integer, maximum: 2000 },
    candidatePairs: { ...integer, maximum: 2000 },
    missingPairs: { ...integer, maximum: 2000 },
    missingRule: text,
  }),
  sources: arr(ref("FormulaSource"), 8, 1),
  warnings: arr(text, 64),
};
export const analysisSchemas: Record<string, SchemaObject> = {
  AnalysisSelection: {
    oneOf: [
      obj(
        {
          ...commonSelection,
          seriesId: id,
          revisionNo: { type: "integer", minimum: 1, maximum: 2147483647 },
          sourceVintage: { ...text, maxLength: 200 },
        },
        ["axis", "aggregation", "seriesId"],
      ),
      obj({ ...commonSelection, formulaVersionId: id }),
    ],
  },
  AnalysisAlignment: obj({
    policy: { ...text, enum: ["exact", "aggregate"] },
    frequency: {
      ...text,
      enum: ["daily", "weekly", "monthly", "quarterly", "annual"],
    },
  }),
  AnalysisNormalization: {
    oneOf: [
      obj({ method: { ...text, enum: ["none", "zscore"] } }),
      obj({ method: { ...text, enum: ["index"] }, basePeriod: day }),
    ],
  },
  AnalysisRequest: obj(
    {
      kind: { ...text, enum: ["analysis"] },
      inputs: arr(ref("AnalysisSelection"), 8, 2),
      from: day,
      to: day,
      asOf: { ...text, format: "date-time" },
      mode: properties.mode,
      alignment: ref("AnalysisAlignment"),
      normalization: ref("AnalysisNormalization"),
      lag: properties.lag,
      x: { ...integer, maximum: 7 },
      y: { ...integer, maximum: 7 },
      correlate: { type: "boolean" },
    },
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
  ),
  AnalysisProfile: obj(
    Object.fromEntries(
      Object.entries(ANALYSIS_PROFILE).map(([k, v]) => [
        k,
        { type: typeof v === "number" ? "integer" : "string", enum: [v] },
      ]),
    ),
  ),
  AnalysisSeries: obj(seriesProperties),
  SharedAnalysisSeries: obj({
    ...seriesProperties,
    formula: nil(
      obj({
        kind: { ...text, enum: ["derived"] },
        unit: text,
        steps: arr(obj({ operator: text, unit: text }), 512),
      }),
    ),
  }),
  AnalysisResult: obj(properties),
  SharedAnalysisResult: obj({
    ...properties,
    series: arr(ref("SharedAnalysisSeries"), 8, 2),
  }),
};
