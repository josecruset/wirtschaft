import { createHash } from "node:crypto";

export const SOURCE_REVIEW = "eurostat-hicp-2026-10-14";
export const DATASET = "prc_hicp_minr";
export const LICENSE_URL =
  "https://ec.europa.eu/eurostat/help/copyright-notice";
export const METADATA_URL =
  "https://ec.europa.eu/eurostat/cache/metadata/en/prc_hicp_esms.htm";
export const DOI = "https://doi.org/10.2908/PRC_HICP_MINR";
export const MAX_BYTES = 2 * 1024 * 1024;
export type Region = "DE" | "ES" | "EU27_2020" | "EA20" | "EA21" | "US";
export class ImportError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
export function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new ImportError(code);
}
export const digest = (input: string) =>
  createHash("sha256").update(input).digest("hex");
export function months(from: string, to: string): string[] {
  const valid = (month: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  check(
    valid(from) && valid(to) && from >= "1996-01" && to >= from,
    "invalid_range",
  );
  const result: string[] = [];
  for (let month = from; month <= to; month = nextMonth(month)) {
    result.push(month);
    check(result.length <= 120, "range_limit");
  }
  check(to <= new Date().toISOString().slice(0, 7), "future_range");
  return result;
}
export function nextMonth(month: string): string {
  const year = Number(month.slice(0, 4)),
    number = Number(month.slice(5));
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 7);
}
export function sourceUrl(region: Region, from: string, to: string): string {
  const url = new URL(
    `https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/${DATASET}`,
  );
  url.search = new URLSearchParams({
    lang: "EN",
    freq: "M",
    unit: "I25",
    coicop18: "TOTAL",
    geo: region,
    sinceTimePeriod: from,
    untilTimePeriod: to,
  }).toString();
  return url.toString();
}
export const attribution = (date: string) =>
  `Source: Eurostat, ${DOI}, accessed ${date}. Original index values; missing-value/status mapping by Wirtschaft. Eurostat is not responsible for this mapping.`;

// JSON.parse silently discards duplicate keys. Reject ambiguity before interpreting source values.
// This bounded lexical pass also prevents deeply nested/unbounded untrusted structures.
export function strictJson(raw: string): unknown {
  check(Buffer.byteLength(raw, "utf8") <= MAX_BYTES, "payload_limit");
  let offset = 0,
    nodes = 0;
  const whitespace = () => {
    while (/[ \t\r\n]/.test(raw[offset] ?? "") && offset < raw.length) offset++;
  };
  const string = () => {
    // JSON string grammar explicitly excludes ASCII control characters.
    const match =
      // eslint-disable-next-line no-control-regex
      /^"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/.exec(
        raw.slice(offset),
      );
    check(match, "invalid_json");
    offset += match[0].length;
    return JSON.parse(match[0]) as string;
  };
  const value = (depth: number): void => {
    check(depth <= 32 && ++nodes <= 100000, "json_complexity");
    whitespace();
    const token = raw[offset];
    if (token === "{") {
      offset++;
      whitespace();
      const keys = new Set<string>();
      if (raw[offset] === "}") {
        offset++;
        return;
      }
      while (true) {
        whitespace();
        const key = string();
        check(!keys.has(key), "duplicate_source_key");
        keys.add(key);
        whitespace();
        check(raw[offset++] === ":", "invalid_json");
        value(depth + 1);
        whitespace();
        const end = raw[offset++];
        if (end === "}") break;
        check(end === ",", "invalid_json");
      }
    } else if (token === "[") {
      offset++;
      whitespace();
      if (raw[offset] === "]") {
        offset++;
        return;
      }
      while (true) {
        value(depth + 1);
        whitespace();
        const end = raw[offset++];
        if (end === "]") break;
        check(end === ",", "invalid_json");
      }
    } else if (token === '"') string();
    else {
      const match =
        /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
          raw.slice(offset),
        );
      check(match, "invalid_json");
      offset += match[0].length;
    }
  };
  value(0);
  whitespace();
  check(offset === raw.length, "invalid_json");
  try {
    return JSON.parse(raw);
  } catch {
    throw new ImportError("invalid_json");
  }
}
type ObjectValue = Record<string, unknown>;
export function object(value: unknown): ObjectValue {
  check(
    value && typeof value === "object" && !Array.isArray(value),
    "invalid_structure",
  );
  return value as ObjectValue;
}
export interface StagedObservation {
  region: Region;
  month: string;
  value: string | null;
  status: "final" | "provisional" | "estimated" | "missing" | "suppressed";
  reason: string | null;
  flags: string;
  contentHash: string;
}
export function parsePayload(
  raw: string,
  region: Region,
  expectedMonths: string[],
  selection: {
    dataset: string;
    dimensions: Record<string, string>;
    max: number;
    min?: number;
    annual?: boolean;
    integer?: boolean;
  } = {
    dataset: DATASET,
    dimensions: { freq: "M", unit: "I25", coicop18: "TOTAL", geo: region },
    max: 1e9,
  },
) {
  const data = object(strictJson(raw));
  check(
    data.version === "2.0" &&
      data.class === "dataset" &&
      data.source === "ESTAT",
    "source_identity",
  );
  check(
    JSON.stringify(data.id) ===
      JSON.stringify([...Object.keys(selection.dimensions), "time"]),
    "dimension_mismatch",
  );
  check(
    Array.isArray(data.size) &&
      data.size.length === Object.keys(selection.dimensions).length + 1 &&
      data.size.slice(0, -1).every((n) => n === 1),
    "dimension_mismatch",
  );
  const dims = object(data.dimension);
  const indices: Record<string, ObjectValue> = {};
  for (const name of [...Object.keys(selection.dimensions), "time"])
    indices[name] = object(object(object(dims[name]).category).index);
  for (const [name, code] of Object.entries(selection.dimensions))
    check(
      JSON.stringify(indices[name]) === JSON.stringify({ [code]: 0 }),
      "dimension_mismatch",
    );
  const time = object(indices.time);
  check(
    Object.keys(time).length === data.size[data.size.length - 1] &&
      Object.keys(time).length > 0,
    "invalid_time_dimension",
  );
  const positions = new Set<number>();
  for (const [month, position] of Object.entries(time)) {
    check(
      expectedMonths.includes(month) &&
        typeof position === "number" &&
        Number.isInteger(position) &&
        position >= 0 &&
        position < data.size[data.size.length - 1] &&
        !positions.has(position),
      "invalid_time_dimension",
    );
    positions.add(position);
  }
  const values = object(data.value);
  const statuses = data.status === undefined ? {} : object(data.status);
  for (const mapping of [values, statuses])
    for (const position of Object.keys(mapping))
      check(
        /^(0|[1-9]\d*)$/.test(position) && Number(position) < positions.size,
        "invalid_observation_index",
      );
  check(
    typeof data.updated === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:?\d{2})$/.test(
        data.updated,
      ) &&
      Number.isFinite(Date.parse(data.updated)),
    "invalid_source_update",
  );
  check(
    new Date(data.updated.slice(0, 10) + "T00:00:00Z")
      .toISOString()
      .slice(0, 10) === data.updated.slice(0, 10),
    "invalid_source_update",
  );
  const updated = new Date(data.updated).toISOString();
  check(Date.parse(updated) <= Date.now(), "future_source_update");
  const extension = object(data.extension);
  check(
    extension.id === selection.dataset.toUpperCase() &&
      extension.agencyId === "ESTAT",
    "source_identity",
  );
  const rows = expectedMonths.map((month) => {
    const position = time[month];
    const rawValue =
      position === undefined ? undefined : values[String(position)];
    const rawFlags =
      position === undefined ? "" : (statuses[String(position)] ?? "");
    check(
      typeof rawFlags === "string" &&
        /^[bdeimpunrszcCNP ]{0,20}$/.test(rawFlags),
      "unsupported_source_flag",
    );
    const flags = [...new Set(rawFlags.replaceAll(" ", ""))].sort().join("");
    const suppressed = /[cCNP]/.test(flags);
    const absent = rawValue === null || rawValue === undefined;
    check(!suppressed || absent, "confidential_value_present");
    check(!flags.includes("m") || absent, "missing_value_present");
    check(
      absent ||
        (typeof rawValue === "number" &&
          Number.isFinite(rawValue) &&
          rawValue >= (selection.min ?? 0) &&
          rawValue <= selection.max &&
          (!selection.integer || Number.isSafeInteger(rawValue)) &&
          /^-?\d+(?:\.\d{1,10})?$/.test(String(rawValue))),
      "invalid_value",
    );
    check(!absent || !/[epi]/.test(flags), "flag_value_conflict");
    const status: StagedObservation["status"] = suppressed
      ? "suppressed"
      : absent
        ? "missing"
        : /[esi]/.test(flags)
          ? "estimated"
          : flags.includes("p")
            ? "provisional"
            : "final";
    const reason = suppressed
      ? `Source confidentiality flag: ${flags}`
      : position === undefined
        ? "Period absent from source time dimension"
        : absent
          ? `Source value unavailable${flags ? ` (${flags})` : ""}`
          : flags
            ? `Source flags: ${flags}`
            : null;
    const value = absent ? null : String(rawValue);
    const contentHash = digest(
      JSON.stringify([month, value, status, reason, flags]),
    );
    return {
      region,
      month: selection.annual ? month + "-01" : month,
      value,
      status,
      reason,
      flags,
      contentHash,
    };
  });
  return { updated, rows };
}
