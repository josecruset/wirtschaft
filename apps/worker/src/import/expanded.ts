import Decimal from "decimal.js";
import registry from "./expanded-registry.json";
import {
  check,
  digest,
  months,
  nextMonth,
  object,
  parsePayload,
  strictJson,
} from "./source";

export interface CatalogEntry {
  id: string;
  provider: "WB" | "ECB" | "ESTAT";
  name: string;
  category: string;
  unit: string;
  definition: string;
  method: string;
  frequency: "Y" | "M";
  adjustment: "unadjusted" | "seasonally_adjusted";
  baseYear: number | null;
  regions: string[];
  metadataHash?: string;
  rights?: Record<string, string>;
  dimensions?: Record<string, string>;
  dataset?: string;
  flow?: string;
  key?: string;
  attributes?: Record<string, string>;
  semantics: "rate" | "index" | "unreviewed";
}
export const EXPANDED_REVIEW = "official-catalog-2026-10-16";
export const CATALOG = registry as CatalogEntry[];
export const AREAS: Record<
  string,
  { name: string; iso3: string; kind: "country" | "aggregate" }
> = {
  DE: { name: "Deutschland", iso3: "DEU", kind: "country" },
  ES: { name: "Spanien", iso3: "ESP", kind: "country" },
  US: { name: "Vereinigte Staaten", iso3: "USA", kind: "country" },
  FR: { name: "Frankreich", iso3: "FRA", kind: "country" },
  IT: { name: "Italien", iso3: "ITA", kind: "country" },
  NL: { name: "Niederlande", iso3: "NLD", kind: "country" },
  PL: { name: "Polen", iso3: "POL", kind: "country" },
  GB: { name: "Vereinigtes Königreich", iso3: "GBR", kind: "country" },
  CA: { name: "Kanada", iso3: "CAN", kind: "country" },
  JP: { name: "Japan", iso3: "JPN", kind: "country" },
  EA_CHANGING: {
    name: "Euroraum (wechselnde Zusammensetzung)",
    iso3: "",
    kind: "aggregate",
  },
};
export const PROVIDERS = {
  WB: {
    name: "World Bank — World Development Indicators",
    homepage: "https://data.worldbank.org/",
    licenseName:
      "CC BY 4.0 with World Bank additional terms; indicator exceptions apply",
    license: "https://data.worldbank.org/summary-terms-of-use",
  },
  ECB: {
    name: "European Central Bank",
    homepage: "https://data.ecb.europa.eu/",
    licenseName:
      "ECB statistical information reuse with attribution; third-party exceptions apply",
    license:
      "https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html",
  },
  ESTAT: {
    name: "Eurostat",
    homepage: "https://ec.europa.eu/eurostat",
    licenseName:
      "Eurostat statistical data reuse with source acknowledgement (Decision 2011/833/EU)",
    license: "https://ec.europa.eu/eurostat/help/copyright-notice",
  },
} as const;
export const catalogCode = (a: CatalogEntry) =>
  `reviewed:${a.provider}:${a.id}`;
export const indicatorCode = (a: CatalogEntry) => `${a.provider}:${a.id}`;
export function entry(id: string): CatalogEntry {
  const a = CATALOG.find((a) => indicatorCode(a) === id);
  check(a, "unknown_catalog_entry");
  return a;
}
export function bounds(a: CatalogEntry, from: string, to: string): string[] {
  if (a.frequency === "M") return months(from, to);
  check(
    /^20\d{2}$/.test(from) &&
      /^20\d{2}$/.test(to) &&
      to >= from &&
      Number(to) <= new Date().getUTCFullYear(),
    "invalid_range",
  );
  check(Number(to) - Number(from) < 10, "range_limit");
  return Array.from({ length: Number(to) - Number(from) + 1 }, (_, i) =>
    String(Number(from) + i),
  );
}
export function sourceLink(a: CatalogEntry) {
  if (a.provider === "WB")
    return `https://data.worldbank.org/indicator/${a.id}`;
  if (a.provider === "ECB")
    return `https://data.ecb.europa.eu/data/datasets/${a.flow}/${a.flow}.${a.key}`;
  return `https://doi.org/10.2908/${a.dataset!.toUpperCase()}`;
}
export function metadataLink(a: CatalogEntry) {
  return a.provider === "WB"
    ? `https://api.worldbank.org/v2/indicator/${a.id}?source=2&format=json`
    : sourceLink(a);
}
export const rightsLink = (a: CatalogEntry) =>
  `https://api.worldbank.org/v2/sources/2/series/${a.id}/metadata?format=json`;
export function verifyWorldBankRights(raw: string, a: CatalogEntry) {
  const d = object(strictJson(raw));
  check(Array.isArray(d.source) && d.source.length === 1, "source_rights");
  const source = object(d.source[0]);
  check(
    source.id === "2" &&
      Array.isArray(source.concept) &&
      source.concept.length === 1,
    "source_rights",
  );
  const concept = object(source.concept[0]);
  check(
    concept.id === "Series" &&
      Array.isArray(concept.variable) &&
      concept.variable.length === 1,
    "source_rights",
  );
  const variable = object(concept.variable[0]);
  check(
    variable.id === a.id && Array.isArray(variable.metatype),
    "source_rights",
  );
  const metadata = Object.fromEntries(
    variable.metatype.map((x) => {
      const m = object(x);
      return [m.id, m.value];
    }),
  );
  check(
    a.rights?.License_Type === "CC BY-4.0" &&
      Object.entries(a.rights).every(([key, value]) => metadata[key] === value),
    "source_rights_changed",
  );
}
export function retrievals(a: CatalogEntry, periods: string[]) {
  const from = periods[0]!,
    to = periods.at(-1)!;
  if (a.provider === "WB")
    return [
      {
        region: a.regions[0]!,
        url: `https://api.worldbank.org/v2/country/${a.regions.join(";")}/indicator/${a.id}?source=2&format=json&date=${from}:${to}&per_page=1000`,
      },
    ];
  if (a.provider === "ECB")
    return [
      {
        region: a.regions[0]!,
        url: `https://data-api.ecb.europa.eu/service/data/${a.flow}/${a.key}?startPeriod=${from}&endPeriod=${to}&format=jsondata`,
      },
    ];
  return a.regions.map((region) => ({
    region,
    url: `https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/${a.dataset}?${new URLSearchParams({ lang: "EN", ...a.dimensions, geo: region, sinceTimePeriod: from, untilTimePeriod: to })}`,
  }));
}
export interface CatalogRow {
  region: string;
  period: string;
  value: string | null;
  status: "final" | "provisional" | "estimated" | "missing" | "suppressed";
  reason: string | null;
  flags: string;
  hash: string;
}
export function decimalValue(raw: string | null) {
  if (raw === null) return { value: null, rounded: false };
  check(
    /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw) &&
      raw.length <= 100,
    "invalid_value",
  );
  const Precise = Decimal.clone({ precision: 60 });
  const d = new Precise(raw);
  check(d.isFinite() && d.abs().lt("1e20"), "invalid_value");
  const normalized = d.toDecimalPlaces(10, Decimal.ROUND_HALF_EVEN);
  check(normalized.abs().lt("1e20"), "invalid_value");
  return { value: normalized.toFixed(), rounded: !d.eq(normalized) };
}
function row(
  region: string,
  period: string,
  raw: string | null,
  status: CatalogRow["status"],
  reason: string | null,
  flags = "",
): CatalogRow {
  const { value, rounded } = decimalValue(raw);
  if (rounded)
    reason = `${reason ? reason + "; " : ""}Für numeric(30,10) auf zehn Nachkommastellen gerundet (half-even); Original im unveränderten Quellenbeleg.`;
  return {
    region,
    period,
    value,
    status,
    reason,
    flags,
    hash: digest(
      JSON.stringify([region, period, raw, value, status, reason, flags]),
    ),
  };
}
// Node 22's reviver source retains the exact JSON numeric token before binary floating-point conversion.
export function exactJson(raw: string): unknown {
  strictJson(raw);
  return JSON.parse(raw, ((
    key: string,
    value: unknown,
    context: { source?: string },
  ) => (typeof value === "number" ? { numeric: context.source } : value)) as (
    key: string,
    value: unknown,
  ) => unknown);
}
function integer(value: unknown) {
  const v = object(value);
  check(
    typeof v.numeric === "string" && /^\d+$/.test(v.numeric),
    "invalid_structure",
  );
  return Number(v.numeric);
}
function numeric(value: unknown): string | null {
  if (value === null) return null;
  const v = object(value);
  check(typeof v.numeric === "string", "invalid_value");
  return v.numeric;
}
export function verifyWorldBankMetadata(raw: string, a: CatalogEntry) {
  const d = strictJson(raw);
  check(
    Array.isArray(d) && Array.isArray(d[1]) && d[1].length === 1,
    "source_metadata",
  );
  const m = object(d[1][0]);
  check(
    m.id === a.id &&
      object(m.source).id === "2" &&
      digest(JSON.stringify(m)) === a.metadataHash,
    "source_metadata_changed",
  );
}
export function parseWorldBank(
  raw: string,
  a: CatalogEntry,
  periods: string[],
) {
  const d = exactJson(raw);
  check(
    Array.isArray(d) && d.length === 2 && Array.isArray(d[1]),
    "source_identity",
  );
  const header = object(d[0]);
  check(
    integer(header.page) === 1 &&
      integer(header.pages) === 1 &&
      integer(header.total) === d[1].length &&
      String(header.sourceid) === "2",
    "incomplete_source_page",
  );
  const updated = header.lastupdated;
  check(
    typeof updated === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(updated) &&
      Date.parse(updated) <= Date.now(),
    "source_update",
  );
  const found = new Map<string, CatalogRow>();
  for (const value of d[1]) {
    const v = object(value),
      country = object(v.country);
    check(
      object(v.indicator).id === a.id &&
        typeof country.id === "string" &&
        a.regions.includes(country.id) &&
        AREAS[country.id]!.iso3 === v.countryiso3code &&
        typeof v.date === "string" &&
        periods.includes(v.date),
      "dimension_mismatch",
    );
    check(
      v.unit === "" && (v.obs_status === "" || v.obs_status === null),
      "unsupported_source_flag",
    );
    check(integer(v.decimal) <= 15, "invalid_value");
    const key = country.id + ":" + v.date;
    check(!found.has(key), "duplicate_source_period");
    const n = numeric(v.value);
    found.set(
      key,
      row(
        country.id,
        v.date + "-01-01",
        n,
        n === null ? "missing" : "estimated",
        n === null
          ? "Von der Quelle nicht verfügbar"
          : "WDI-Quellstand; kein Finalitätskennzeichen übermittelt. Schätzungen und Revisionen gemäß Originaldefinition beachten.",
      ),
    );
  }
  const rows = a.regions.flatMap((region) =>
    periods.map(
      (p) =>
        found.get(region + ":" + p) ??
        row(
          region,
          p + "-01-01",
          null,
          "missing",
          "Periode nicht in der Quellenantwort enthalten",
        ),
    ),
  );
  return { updated: updated + "T00:00:00Z", rows };
}
export function parseEcb(raw: string, a: CatalogEntry, periods: string[]) {
  const plain = object(strictJson(raw)),
    d = object(exactJson(raw));
  check(
    object(object(plain.header).sender).id === "ECB" &&
      object(plain.header).test === false,
    "source_identity",
  );
  const structure = object(plain.structure),
    dims = object(structure.dimensions);
  check(
    Array.isArray(dims.series) &&
      dims.series
        .map((v) => {
          const x = object(v);
          check(
            Array.isArray(x.values) && x.values.length === 1,
            "dimension_mismatch",
          );
          return object(x.values[0]).id;
        })
        .join(".") === a.key,
    "dimension_mismatch",
  );
  const sets = plain.dataSets,
    exactSets = d.dataSets;
  check(
    Array.isArray(sets) && sets.length === 1 && Array.isArray(exactSets),
    "invalid_structure",
  );
  const all = object(object(sets[0]).series),
    exactAll = object(object(exactSets[0]).series);
  check(Object.keys(all).length === 1, "dimension_mismatch");
  const s = object(Object.values(all)[0]),
    exactS = object(Object.values(exactAll)[0]);
  const attrs = object(structure.attributes);
  check(
    Array.isArray(attrs.series) && Array.isArray(s.attributes),
    "invalid_structure",
  );
  for (const [id, expected] of Object.entries(a.attributes ?? {})) {
    const index = attrs.series.findIndex((v) => object(v).id === id);
    check(index >= 0, "dimension_mismatch");
    const def = object(attrs.series[index]),
      values = def.values;
    const position = s.attributes[index];
    check(
      Array.isArray(values) &&
        typeof position === "number" &&
        object(values[position]).id === expected,
      "source_metadata_changed",
    );
  }
  check(
    Array.isArray(dims.observation) && dims.observation.length === 1,
    "invalid_time_dimension",
  );
  const time = object(dims.observation[0]);
  check(
    time.id === "TIME_PERIOD" &&
      Array.isArray(time.values) &&
      Array.isArray(attrs.observation),
    "invalid_time_dimension",
  );
  const found = new Map<string, CatalogRow>();
  for (const [position, values] of Object.entries(
    object(exactS.observations),
  )) {
    check(
      /^\d+$/.test(position) && Array.isArray(values),
      "invalid_observation_index",
    );
    const p = object(time.values[Number(position)]).id;
    check(
      typeof p === "string" && periods.includes(p) && !found.has(p),
      "invalid_time_dimension",
    );
    const status: Record<string, string> = {};
    attrs.observation.forEach((def, i) => {
      const x = object(def),
        position = values[i + 1];
      if (position === null) return;
      const codes = x.values;
      check(Array.isArray(codes), "invalid_structure");
      const code = object(codes[integer(position)]);
      check(
        typeof x.id === "string" && typeof code.id === "string",
        "unsupported_source_flag",
      );
      status[x.id] = code.id;
    });
    check(
      status.OBS_CONF === "F" &&
        ["A", "P", "E", "M"].includes(status.OBS_STATUS ?? "") &&
        !status.OBS_COM &&
        !status.OBS_PRE_BREAK,
      "unsupported_source_flag",
    );
    const n = numeric(values[0]);
    check((status.OBS_STATUS === "M") === (n === null), "flag_value_conflict");
    found.set(
      p,
      row(
        a.regions[0]!,
        p + "-01",
        n,
        n === null
          ? "missing"
          : status.OBS_STATUS === "P"
            ? "provisional"
            : status.OBS_STATUS === "E"
              ? "estimated"
              : "final",
        `ECB: ${status.OBS_STATUS}; ${status.OBS_CONF}.`,
        `${status.OBS_STATUS};${status.OBS_CONF}`,
      ),
    );
  }
  // header.prepared is request time, NOT a source publication/revision timestamp.
  return {
    updated: null,
    rows: periods.map(
      (p) =>
        found.get(p) ??
        row(
          a.regions[0]!,
          p + "-01",
          null,
          "missing",
          "Periode nicht in der Quellenantwort enthalten",
        ),
    ),
  };
}
export function parseExpanded(
  raw: string,
  a: CatalogEntry,
  periods: string[],
  region: string,
): { updated: string | null; rows: CatalogRow[] } {
  if (a.provider === "WB") return parseWorldBank(raw, a, periods);
  if (a.provider === "ECB") return parseEcb(raw, a, periods);
  const parsed = parsePayload(
    raw,
    region as import("./source").Region,
    periods,
    {
      dataset: a.dataset!,
      dimensions: { ...a.dimensions, geo: region },
      annual: true,
      max: 1e9,
      min: a.id === "government-balance" ? -1e9 : 0,
    },
  );
  return {
    updated: parsed.updated,
    rows: parsed.rows.map((v) => ({
      region: v.region,
      period: v.month + "-01",
      value: v.value,
      status: v.status,
      reason: v.reason,
      flags: v.flags,
      hash: v.contentHash,
    })),
  };
}
export const periodEnd = (a: CatalogEntry, period: string) =>
  a.frequency === "Y"
    ? `${Number(period.slice(0, 4)) + 1}-01-01`
    : nextMonth(period.slice(0, 7)) + "-01";
