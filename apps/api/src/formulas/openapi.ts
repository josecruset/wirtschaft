import type { SchemaObject } from "@nestjs/swagger/dist/interfaces/open-api-spec.interface";
import { FORMULA_PROFILE } from "./model";
const ref = (name: string) => ({ $ref: "#/components/schemas/" + name });
const text = { type: "string" } as const,
  id = { ...text, format: "uuid" },
  day = { ...text, format: "date" },
  number = { type: "integer", minimum: 1 } as const;
const array = (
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
const expr = ref("FormulaExpr");
export const formulaSchemas: Record<string, SchemaObject> = {
  FormulaSemantics: obj({
    kind: { ...text, enum: ["quantity", "currency", "index", "rate"] },
    role: { ...text, enum: ["ordinary", "population", "gdp", "price_index"] },
    currency: {
      type: ["string", "null"],
      pattern: "^[A-Z]{3}$",
    } as unknown as SchemaObject,
    scale: {
      ...text,
      enum: ["1", "10", "100", "1000", "1000000", "1000000000"],
    },
    priceBasis: { ...text, enum: ["nominal", "real", "none"] },
    periodBasis: { ...text, enum: ["average", "total", "end", "index"] },
    citation: { ...text, minLength: 1, maxLength: 2000 },
  }),
  CorrelationResult: obj({
    pearson: text,
    covariance: text,
    covarianceDefinition: text,
    n: { ...number, minimum: 3, maximum: 2000 },
    lag: { type: "integer", minimum: 0, maximum: 12 },
    lagDefinition: text,
    candidatePairs: { type: "integer", minimum: 3, maximum: 2000 },
    missingPairs: { type: "integer", minimum: 0, maximum: 2000 },
    from: day,
    to: day,
    frequency: text,
    unit: text,
    snapshotAt: { ...text, format: "date-time" },
    warning: text,
  }),
  FormulaExpr: {
    description:
      "Closed recursive AST, depth <=8 and <=64 nodes including leaves. Unknown keys/operators forbidden. Inputs reference declared bindings. Decimal constants are dimensionless strings; typed arithmetic and reviewed denominator semantics enforced before evaluation.",
    oneOf: [
      obj({
        op: { enum: ["input"], ...text },
        name: { ...text, pattern: "^[A-Za-z][A-Za-z0-9_]{0,31}$" },
      }),
      obj({
        op: { enum: ["decimal"], ...text },
        value: {
          ...text,
          pattern: "^-?(0|[1-9][0-9]{0,19})([.][0-9]{1,10})?$",
        },
      }),
      obj({
        op: {
          ...text,
          enum: [
            "add",
            "subtract",
            "multiply",
            "divide",
            "per_capita",
            "percent_gdp",
            "deflate",
          ],
        },
        left: expr,
        right: expr,
      }),
      obj({
        op: { ...text, enum: ["change"] },
        value: expr,
        lag: { ...number, maximum: 24 },
      }),
      obj({ op: { ...text, enum: ["rebase"] }, value: expr, basePeriod: day }),
    ],
  },
  FormulaSpec: obj({
    formatVersion: { type: "integer", enum: [1] },
    ast: expr,
    bindings: {
      type: "object",
      minProperties: 1,
      maxProperties: 8,
      propertyNames: { pattern: "^[A-Za-z][A-Za-z0-9_]{0,31}$" },
      additionalProperties: {
        oneOf: [obj({ seriesId: id }), obj({ formulaVersionId: id })],
      },
    },
  } as Parameters<typeof obj>[0]),
  FormulaWrite: obj({
    name: { ...text, minLength: 1, maxLength: 120 },
    spec: ref("FormulaSpec"),
  }),
  FormulaVersion: obj({
    id,
    formulaId: id,
    versionNo: { ...number, maximum: 20 },
    name: text,
    spec: ref("FormulaSpec"),
  }),
  FormulaDocument: obj({
    id,
    name: text,
    version: number,
    resultSharing: { type: "boolean" },
    versions: array(ref("FormulaVersion"), 20),
  }),
  FormulaList: obj({
    items: array(
      obj({
        id,
        name: text,
        version: number,
        resultSharing: { type: "boolean" },
        versions: array(obj({ id, versionNo: number }), 20),
      }),
      20,
    ),
    usage: obj({
      formulas: { type: "integer", minimum: 0, maximum: 20 },
      formulaLimit: { type: "integer", enum: [20] },
      archivedFormulas: { type: "integer", minimum: 0 },
      formulaHistoryLimit: { type: "integer", enum: [1000] },
      versionLimit: { type: "integer", enum: [20] },
    }),
  }),
  FormulaRequest: obj({
    kind: { ...text, enum: ["formula"] },
    formulaVersionId: id,
    from: day,
    to: day,
  }),
  FormulaSharing: obj({
    resultSharing: {
      type: "boolean",
      description:
        "Explicit approval of redacted computed results in separately reviewed dashboard shares; all dependencies also require approval. Definitions remain private. Revocation withholds shared formula tiles.",
    },
  }),
  EmptyFormulaBody: obj({}),
  FormulaProfile: obj(
    Object.fromEntries(
      Object.entries(FORMULA_PROFILE).map(([k, v]) => [
        k,
        { type: typeof v === "number" ? "integer" : "string", enum: [v] },
      ]),
    ),
  ),
  FormulaSource: obj({
    series: ref("SeriesDto"),
    observations: array(ref("ObservationDto"), 2000),
  }),
  FormulaStep: obj({ versionId: id, operator: text, unit: text }),
  FormulaPeriod: obj({
    periodStart: day,
    periodEnd: day,
    value: {
      type: ["string", "null"],
      pattern: "^-?[0-9]{1,30}[.][0-9]{10}$",
    } as unknown as SchemaObject,
    status: { ...text, enum: ["derived", "missing-input-or-baseline"] },
  }),
  FormulaResult: obj({
    kind: { ...text, enum: ["derived"] },
    name: text,
    formulaVersionId: id,
    versionNo: number,
    profile: ref("FormulaProfile"),
    definitions: array(ref("FormulaVersion"), 8, 1),
    semantics: {
      type: "object",
      additionalProperties: ref("FormulaSemantics"),
    },
    unit: text,
    from: day,
    to: day,
    snapshotAt: { ...text, format: "date-time" },
    sources: array(ref("FormulaSource"), 8, 1),
    steps: array(ref("FormulaStep"), 512),
    periods: array(ref("FormulaPeriod"), 2000),
    warnings: array(text, 16),
  }),
  SharedFormulaResult: obj({
    kind: { ...text, enum: ["derived"] },
    name: text,
    versionNo: number,
    profile: ref("FormulaProfile"),
    unit: text,
    from: day,
    to: day,
    snapshotAt: { ...text, format: "date-time" },
    sources: array(ref("FormulaSource"), 8, 1),
    steps: array(obj({ operator: text, unit: text }), 512),
    periods: array(ref("FormulaPeriod"), 2000),
    warnings: array(text, 16),
  }),
};
