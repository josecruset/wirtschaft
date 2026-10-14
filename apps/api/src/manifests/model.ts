import { createHash } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import {
  alignComparison,
  parseComparison,
  type ComparisonInput,
  type ComparisonRequest,
} from "../analysis/model";
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
export const ALGORITHM = Object.freeze({
  id: "comparison-v1",
  decimalPrecision: 60,
  decimalPlaces: 10,
  rounding: "half-even",
});
export type ComparisonResult = ReturnType<typeof alignComparison>;
export interface Manifest {
  formatVersion: 1;
  kind: "observation-selection";
  algorithm: typeof ALGORITHM;
  parameters: ComparisonRequest;
  selectionCutoff: string;
  scope: {
    alignment: "canonical-calendar-union";
    frequency: string;
    timeZone: string;
    weekStartsOn: number;
    missing: "absent-from-resolved-selection";
  };
  inputs: ComparisonInput[];
  grid: { periodStart: string; periodEnd: string; ids: (string | null)[] }[];
  resultChecksum: string;
}
// Project canonical JSON v1: sorted object keys, original array order and lossless decimal strings.
// Reject non-JSON values and bound nesting; never evaluate stored expressions.
export function canonical(value: unknown, depth = 0): string {
  if (depth > 24) throw new BadRequestException();
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value))
    return JSON.stringify(value);
  if (Array.isArray(value))
    return "[" + value.map((v) => canonical(v, depth + 1)).join(",") + "]";
  if (
    typeof value !== "object" ||
    !value ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw new BadRequestException();
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map(
        (k) =>
          JSON.stringify(k) +
          ":" +
          canonical((value as Record<string, unknown>)[k], depth + 1),
      )
      .join(",") +
    "}"
  );
}
export const checksum = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");
export function validateObservations(inputs: ComparisonInput[]) {
  canonical(inputs); // Enforce JSON-only values and depth before running the algorithm.
  for (const input of inputs) {
    const ids = new Set<string>(),
      starts = new Set<string>();
    for (const observation of input.observations) {
      const keys = [
        "id",
        "periodStart",
        "periodEnd",
        "value",
        "status",
        "statusReason",
        "revisionNo",
        "sourceVintage",
        "publishedAt",
        "importedAt",
        "sourceUpdatedAt",
        "retrievedAt",
        "sourceFlags",
        "payloadSha256",
        "sourceUrl",
        "attribution",
      ];
      if (
        Object.keys(observation).length !== keys.length ||
        Object.keys(observation).some((k) => !keys.includes(k)) ||
        typeof observation.id !== "string" ||
        !/^[1-9][0-9]{0,18}$/.test(observation.id) ||
        ids.has(observation.id) ||
        starts.has(observation.periodStart) ||
        typeof observation.periodStart !== "string" ||
        typeof observation.periodEnd !== "string" ||
        !Number.isInteger(observation.revisionNo) ||
        observation.revisionNo < 1 ||
        observation.revisionNo > 2147483647 ||
        typeof observation.sourceVintage !== "string" ||
        typeof observation.importedAt !== "string" ||
        ![
          "final",
          "provisional",
          "estimated",
          "missing",
          "suppressed",
          "retracted",
        ].includes(observation.status) ||
        (observation.value !== null &&
          (typeof observation.value !== "string" ||
            !/^-?[0-9]{1,20}(\.[0-9]{1,10})?$/.test(observation.value))) ||
        [
          "statusReason",
          "publishedAt",
          "sourceUpdatedAt",
          "retrievedAt",
          "sourceFlags",
          "payloadSha256",
          "sourceUrl",
          "attribution",
        ].some((k) => {
          const v = observation[k as keyof typeof observation];
          return v !== null && typeof v !== "string";
        }) ||
        (["missing", "suppressed", "retracted"].includes(observation.status)
          ? observation.value !== null || !observation.statusReason
          : observation.value === null)
      )
        throw new BadRequestException();
      ids.add(observation.id);
      starts.add(observation.periodStart);
    }
  }
}
export function captureManifest(
  request: ComparisonRequest,
  inputs: ComparisonInput[],
  selectionCutoff: string,
) {
  const parameters = parseComparison(request);
  if (
    inputs.length !== parameters.series.length ||
    inputs.some(
      (i, n) =>
        i.series.id !== parameters.series[n]!.seriesId ||
        i.observations.length > 2000,
    ) ||
    inputs.reduce((n, i) => n + i.observations.length, 0) > 8000
  )
    throw new BadRequestException();
  validateObservations(inputs);
  const result = alignComparison(parameters, inputs, selectionCutoff);
  const manifest: Manifest = {
    formatVersion: 1,
    kind: "observation-selection",
    algorithm: ALGORITHM,
    parameters,
    selectionCutoff,
    scope: {
      alignment: result.alignment,
      frequency: inputs[0]!.series.frequency,
      timeZone: inputs[0]!.series.timeZone,
      weekStartsOn: inputs[0]!.series.weekStartsOn,
      missing: "absent-from-resolved-selection",
    },
    inputs,
    grid: result.periods.map((p) => ({
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      ids: p.values.map((v) => v.observation?.id ?? null),
    })),
    resultChecksum: checksum(canonical(result)),
  };
  const text = canonical(manifest);
  if (Buffer.byteLength(text, "utf8") > MAX_MANIFEST_BYTES)
    throw new BadRequestException();
  return { text, checksum: checksum(text), canonicalResult: canonical(result) };
}
export function replayManifest(text: string, digest: string): string | null {
  try {
    if (
      Buffer.byteLength(text, "utf8") > MAX_MANIFEST_BYTES ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      checksum(text) !== digest
    )
      return null;
    const m = JSON.parse(text) as Manifest;
    if (
      m.formatVersion !== 1 ||
      m.kind !== "observation-selection" ||
      canonical(m.algorithm) !== canonical(ALGORITHM)
    )
      return null;
    const rebuilt = captureManifest(m.parameters, m.inputs, m.selectionCutoff);
    // Checks all fields, canonical grid/missing markers, scope and result checksum; rejects extras/tampering.
    return rebuilt.text === text ? rebuilt.canonicalResult : null;
  } catch {
    return null;
  }
}
