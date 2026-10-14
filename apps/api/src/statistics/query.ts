import { BadRequestException } from "@nestjs/common";
import { createHash } from "node:crypto";
export const FREQUENCIES = {
  daily: "D",
  weekly: "W",
  monthly: "M",
  quarterly: "Q",
  annual: "Y",
} as const;
export type Kind =
  "indicators" | "regions" | "sources" | "datasets" | "series" | "observations";
export interface QueryOptions {
  limit: number;
  cursor?: string;
  q?: string;
  category?: string;
  code?: string;
  kind?: string;
  indicatorId?: string;
  region?: string;
  regionId?: string;
  datasetId?: string;
  sourceId?: string;
  frequency?: keyof typeof FREQUENCIES;
  unit?: string;
  methodology?: string;
  seasonalAdjustment?: string;
  from?: string;
  to?: string;
  asOf?: string;
  revisionNo?: number;
  sourceVintage?: string;
}
export interface Cursor {
  version: 1;
  kind: Kind;
  binding: string;
  after: string;
  cutoff?: string;
  watermark?: string;
}
const allowed: Record<Kind, string[]> = {
  indicators: ["q", "category", "code"],
  regions: ["q", "code", "kind"],
  sources: ["q"],
  datasets: ["q", "sourceId"],
  series: [
    "indicatorId",
    "region",
    "regionId",
    "datasetId",
    "sourceId",
    "frequency",
    "unit",
    "methodology",
    "seasonalAdjustment",
    "from",
    "to",
  ],
  observations: ["from", "to", "asOf", "revisionNo", "sourceVintage"],
};
export function invalid(): never {
  throw new BadRequestException();
}
export function uuid(input: string): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      input,
    )
  )
    invalid();
  return input.toLowerCase();
}
export function date(input: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || input.startsWith("0000")) invalid();
  const parsed = new Date(input + "T00:00:00Z");
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== input
  )
    invalid();
  return input;
}
export function timestamp(input: string): string {
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      input,
    ) ||
    !Number.isFinite(Date.parse(input)) ||
    Date.parse(input) > Date.now()
  )
    invalid();
  date(input.slice(0, 10));
  return input; // Preserve microseconds; Date.toISOString would silently round them away.
}
export function parseQuery(
  kind: Kind,
  raw: Record<string, unknown>,
): QueryOptions {
  const result: Record<string, string | number> = {};
  const keys = ["limit", "cursor", ...allowed[kind]];
  for (const [key, value] of Object.entries(raw)) {
    if (
      !keys.includes(key) ||
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > (key === "cursor" ? 4096 : 200)
    )
      invalid();
    result[key] = value;
  }
  const integer = (key: string, max: number, fallback?: number) => {
    const value = result[key];
    if (value === undefined) return fallback;
    if (
      typeof value !== "string" ||
      !/^[1-9]\d{0,9}$/.test(value) ||
      Number(value) > max
    )
      invalid();
    return Number(value);
  };
  result.limit = integer(
    "limit",
    kind === "observations" ? 10000 : 200,
    kind === "observations" ? 1000 : 50,
  )!;
  if (result.revisionNo !== undefined)
    result.revisionNo = integer("revisionNo", 2147483647)!;
  for (const key of ["indicatorId", "regionId", "datasetId", "sourceId"])
    if (result[key] !== undefined) result[key] = uuid(String(result[key]));
  if (
    result.frequency !== undefined &&
    !Object.keys(FREQUENCIES).includes(String(result.frequency))
  )
    invalid();
  if (
    result.kind !== undefined &&
    !["country", "subnational", "aggregate"].includes(String(result.kind))
  )
    invalid();
  if (
    result.seasonalAdjustment !== undefined &&
    !["unadjusted", "seasonally_adjusted", "calendar_adjusted"].includes(
      String(result.seasonalAdjustment),
    )
  )
    invalid();
  if (
    result.region !== undefined &&
    !/^[A-Z0-9_-]{1,40}$/.test(String(result.region))
  )
    invalid();
  if (result.region !== undefined && result.regionId !== undefined) invalid();
  if (result.from !== undefined) result.from = date(String(result.from));
  if (result.to !== undefined) result.to = date(String(result.to));
  if (
    (result.from === undefined) !== (result.to === undefined) ||
    (kind === "observations" && result.from === undefined)
  )
    invalid();
  if (
    result.from !== undefined &&
    (String(result.to) <= String(result.from) ||
      (Date.parse(String(result.to)) - Date.parse(String(result.from))) /
        86400000 >
        36600)
  )
    invalid();
  if (result.asOf !== undefined) result.asOf = timestamp(String(result.asOf));
  if (
    [result.asOf, result.revisionNo, result.sourceVintage].filter(
      (x) => x !== undefined,
    ).length > 1
  )
    invalid();
  return result as unknown as QueryOptions;
}
export const binding = (
  kind: Kind,
  options: QueryOptions,
  seriesId?: string,
) => {
  const filters = Object.fromEntries(
    Object.entries(options).filter(
      ([key]) => key !== "cursor" && key !== "limit",
    ),
  );
  return createHash("sha256")
    .update(
      JSON.stringify([
        kind,
        seriesId,
        Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest("hex");
};
export const encodeCursor = (cursor: Cursor) =>
  Buffer.from(JSON.stringify(cursor)).toString("base64url");
export function decodeCursor(
  kind: Kind,
  options: QueryOptions,
  seriesId?: string,
): Cursor | undefined {
  if (!options.cursor) return undefined;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(options.cursor)) invalid();
    const text = Buffer.from(options.cursor, "base64url").toString("utf8");
    if (Buffer.from(text).toString("base64url") !== options.cursor) invalid();
    const value = JSON.parse(text) as Cursor;
    if (
      !value ||
      value.version !== 1 ||
      value.kind !== kind ||
      value.binding !== binding(kind, options, seriesId) ||
      typeof value.after !== "string"
    )
      invalid();
    const expected =
      kind === "observations"
        ? ["version", "kind", "binding", "after", "cutoff", "watermark"]
        : ["version", "kind", "binding", "after"];
    if (Object.keys(value).sort().join() !== expected.sort().join()) invalid();
    if (kind === "observations") {
      date(value.after);
      timestamp(value.cutoff!);
      if (
        typeof value.watermark !== "string" ||
        !/^(0|[1-9]\d{0,18})$/.test(value.watermark) ||
        BigInt(value.watermark) > 9223372036854775807n ||
        value.after < options.from! ||
        value.after >= options.to!
      )
        invalid();
    } else uuid(value.after);
    return value;
  } catch {
    invalid();
  }
}
