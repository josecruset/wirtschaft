import {
  attribution,
  check,
  DATASET,
  DOI,
  LICENSE_URL,
  METADATA_URL,
  months,
  object,
  parsePayload,
  SOURCE_REVIEW,
  sourceUrl,
  strictJson,
  digest,
  type Region,
  type StagedObservation,
} from "./source";
export interface Family {
  dataset: string;
  catalogCode?: string;
  source: string;
  homepage: string;
  licenseName: string;
  license: string;
  metadata: string;
  doi: string;
  review: string;
  regions: readonly Region[];
  annual: boolean;
  title: string;
  definition: string;
  indicator: string;
  category: string;
  unit: string;
  adjustment: string;
  method: string;
  baseYear: number | null;
  range: (from: string, to: string) => string[];
  url: (region: Region, from: string, to: string) => string;
  parse: (
    raw: string,
    region: Region,
    periods: string[],
  ) => { updated: string | null; rows: StagedObservation[] };
  attribution: (date: string) => string;
}
const licenseName =
  "Eurostat statistical data reuse with source acknowledgement (Decision 2011/833/EU)";
const regions = ["DE", "ES", "EU27_2020", "EA20"] as const;
export const REGION_NAMES: Record<Region, string> = {
  DE: "Germany",
  ES: "Spain",
  EU27_2020: "European Union — 27 countries (from 2020)",
  EA20: "Euro area — 20 countries (2023–2025 composition)",
  EA21: "Euro area — 21 countries (from 2026 composition)",
  US: "United States",
};
export const HICP: Family = {
  dataset: DATASET,
  source: "Eurostat",
  homepage: "https://ec.europa.eu/eurostat",
  licenseName,
  license: LICENSE_URL,
  metadata: METADATA_URL,
  doi: DOI,
  review: SOURCE_REVIEW,
  regions: ["DE", "ES"],
  annual: false,
  title: "HICP total — ECOICOP version 2, index 2025=100",
  definition:
    "Official HICP household final monetary consumption expenditure; ECOICOP version 2. National baskets differ; HICP is not identical to national CPI.",
  indicator: "HICP_TOTAL",
  category: "prices",
  unit: "index",
  adjustment: "unadjusted",
  method: "ECOICOP version 2; TOTAL",
  baseYear: 2025,
  range: months,
  url: sourceUrl,
  parse: parsePayload,
  attribution,
};
function years(from: string, to: string) {
  check(
    /^\d{4}$/.test(from) && /^\d{4}$/.test(to) && from >= "1996" && to >= from,
    "invalid_range",
  );
  check(Number(to) - Number(from) < 10, "range_limit");
  check(to <= new Date().toISOString().slice(0, 4), "future_range");
  return Array.from({ length: Number(to) - Number(from) + 1 }, (_, i) =>
    String(Number(from) + i),
  );
}
function eurostat(
  dataset: string,
  dimensions: Record<string, string>,
  details: Pick<
    Family,
    | "title"
    | "definition"
    | "indicator"
    | "category"
    | "unit"
    | "adjustment"
    | "method"
    | "metadata"
  >,
  max: number,
): Family {
  const annual = dimensions.freq === "A",
    doi = `https://doi.org/10.2908/${dataset.toUpperCase()}`;
  return {
    dataset,
    source: "Eurostat",
    homepage: "https://ec.europa.eu/eurostat",
    licenseName,
    license: LICENSE_URL,
    doi,
    review: `eurostat-${dataset}-2026-10-15`,
    regions,
    annual,
    baseYear: null,
    ...details,
    range: annual ? years : months,
    url: (region, from, to) => {
      const u = new URL(
        `https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/${dataset}`,
      );
      u.search = new URLSearchParams({
        lang: "EN",
        ...dimensions,
        geo: region,
        sinceTimePeriod: from,
        untilTimePeriod: to,
      }).toString();
      return u.toString();
    },
    parse: (raw, region, periods) =>
      parsePayload(raw, region, periods, {
        dataset,
        dimensions: { ...dimensions, geo: region },
        max,
        annual,
        integer: dataset === "demo_pjan",
      }),
    attribution: (date) =>
      `Source: Eurostat, ${doi}, accessed ${date}. Original published values; missing-value/status mapping by Wirtschaft. Eurostat is not responsible for this mapping.`,
  };
}
export const FAMILIES: Record<string, Family> = {
  unemployment: eurostat(
    "une_rt_m",
    { freq: "M", s_adj: "SA", age: "TOTAL", unit: "PC_ACT", sex: "T" },
    {
      title: "Unemployment — labour force share, total, seasonally adjusted",
      definition:
        "EU-LFS/ILO unemployment ages 15–74 as percent of labour force; monthly estimates, national methods and census breaks differ. Germany uses trend estimates in this SA selection. Not registered unemployment; not identical to US CPS age 16+.",
      indicator: "EU_ILO_UNEMPLOYMENT",
      category: "labour",
      unit: "percent labour force",
      adjustment: "seasonally_adjusted",
      method:
        "EU-LFS ILO ages 15–74; monthly SA (Germany trend); TOTAL PC_ACT T",
      metadata:
        "https://ec.europa.eu/eurostat/cache/metadata/en/une_rt_m_esms.htm",
    },
    100,
  ),
  population: eurostat(
    "demo_pjan",
    { freq: "A", unit: "NR", age: "TOTAL", sex: "T" },
    {
      title: "Population on 1 January — total",
      definition:
        "Resident population on 1 January of the reference year, persons, all ages and sexes. Census/register and residence-definition differences and breaks apply. Start-of-year stock, not annual average population.",
      indicator: "POPULATION_JAN1",
      category: "demography",
      unit: "persons",
      adjustment: "unadjusted",
      method: "Population stock on 1 January; NR TOTAL T; not annual average",
      metadata:
        "https://ec.europa.eu/eurostat/cache/metadata/en/demo_pop_esms.htm",
    },
    1e9,
  ),
  fertility: eurostat(
    "demo_find",
    { freq: "A", indic_de: "TOTFERRT" },
    {
      title: "Total fertility rate — children per woman",
      definition:
        "Sum of period age-specific fertility rates: hypothetical lifetime live births per woman under current-year rates. Not observed births, not completed cohort fertility; revisions to population denominators affect rates.",
      indicator: "TOTAL_FERTILITY_RATE",
      category: "demography",
      unit: "children per woman",
      adjustment: "unadjusted",
      method: "Eurostat period total fertility rate; TOTFERRT; age completed",
      metadata:
        "https://ec.europa.eu/eurostat/cache/metadata/en/demo_fer_esms.htm",
    },
    20,
  ),
};
const BLS_LICENSE = "https://www.bls.gov/opub/copyright-information.htm";
export const BLS: Family = {
  dataset: "LNS14000000",
  source: "US Bureau of Labor Statistics",
  homepage: "https://www.bls.gov",
  licenseName:
    "BLS public domain statistical data; source attribution requested",
  license: BLS_LICENSE,
  metadata: "https://www.bls.gov/cps/definitions.htm",
  doi: "https://data.bls.gov/timeseries/LNS14000000",
  review: "bls-cps-2026-10-15",
  regions: ["US"],
  annual: false,
  baseYear: null,
  title: "US unemployment — CPS U-3, age 16+, seasonally adjusted",
  definition:
    "CPS civilian noninstitutional population age 16+, unemployment as share of civilian labour force, U-3 seasonally adjusted. EU age 15–74 and national survey methods differ; exploratory international comparison only.",
  indicator: "US_CPS_UNEMPLOYMENT",
  category: "labour",
  unit: "percent civilian labour force",
  adjustment: "seasonally_adjusted",
  method:
    "BLS CPS U-3 civilian noninstitutional age 16+; SA LNS14000000; differs from EU ages 15–74",
  range: (from, to) => {
    const r = months(from, to);
    check(
      r.length <= 36 && Number(to.slice(0, 4)) - Number(from.slice(0, 4)) < 3,
      "range_limit",
    );
    return r;
  },
  url: (_region, from, to) => {
    check(from.slice(0, 4) === to.slice(0, 4), "invalid_range");
    return `https://api.bls.gov/publicAPI/v2/timeseries/data/LNS14000000?startyear=${from.slice(0, 4)}&endyear=${to.slice(0, 4)}`;
  },
  attribution: (date) =>
    `Source: U.S. Bureau of Labor Statistics, CPS LNS14000000, accessed ${date}. Public domain. Missing/status mapping by Wirtschaft; age 16+ differs from EU 15–74.`,
  parse: (raw, region, periods) => {
    const d = object(strictJson(raw));
    check(
      d.status === "REQUEST_SUCCEEDED" &&
        Array.isArray(d.message) &&
        d.message.length === 0,
      "source_identity",
    );
    const series = object(d.Results).series;
    check(Array.isArray(series) && series.length === 1, "dimension_mismatch");
    const s = object(series[0]);
    check(
      s.seriesID === "LNS14000000" && Array.isArray(s.data),
      "source_identity",
    );
    const found = new Map<string, { value: string | null; flags: string }>();
    for (const input of s.data) {
      const row = object(input);
      check(
        typeof row.year === "string" &&
          /^\d{4}$/.test(row.year) &&
          typeof row.period === "string" &&
          /^M(0[1-9]|1[0-2])$/.test(row.period),
        "invalid_time_dimension",
      );
      const month = row.year + "-" + row.period.slice(1);
      check(
        row.year === periods[0]?.slice(0, 4) && !found.has(month),
        "invalid_time_dimension",
      );
      check(Array.isArray(row.footnotes), "invalid_structure");
      const flags: string[] = [];
      for (const note of row.footnotes) {
        const n = object(note);
        check(
          Object.keys(n).every((k) => k === "code" || k === "text"),
          "unsupported_source_flag",
        );
        if (Object.keys(n).length) {
          if (n.code === "P" && n.text === "Preliminary.") flags.push("p");
          else if (
            n.code === "12" &&
            n.text ===
              "January 2026 estimates were revised to incorporate updated population controls. For more information, see www.bls.gov/cps/documentation.htm#pop." &&
            month === "2026-01" &&
            row.value !== null &&
            row.value !== "-"
          ) {
            // BLS population-control revision note; retain measured value and provenance.
            flags.push("12");
          } else {
            // BLS CPS shutdown note, independently reviewed 2026-10-16:
            // https://www.bls.gov/cps/methods/2025-federal-government-shutdown-impact-cps.htm
            check(
              n.code === "9" &&
                n.text ===
                  "Data unavailable due to the 2025 lapse in appropriations." &&
                month === "2025-10" &&
                row.value === "-",
              "unsupported_source_flag",
            );
            flags.push("9");
          }
        }
      }
      const absent = row.value === null || row.value === "-";
      check(
        absent ||
          (typeof row.value === "string" &&
            /^\d{1,3}(?:\.\d{1,10})?$/.test(row.value) &&
            Number(row.value) <= 100),
        "invalid_value",
      );
      check(new Set(flags).size === flags.length, "unsupported_source_flag");
      check(!absent || flags.every((f) => f === "9"), "flag_value_conflict");
      // Formatting alone (4.10 vs 4.1) must not manufacture a revision.
      const [whole, fraction] = absent
        ? ["0", ""]
        : (row.value as string).split(".");
      const tail = fraction?.replace(/0+$/, "");
      const canonical = String(BigInt(whole!)) + (tail ? "." + tail : "");
      found.set(month, {
        value: absent ? null : canonical,
        flags: flags.join(""),
      });
    }
    check(found.size > 0, "empty_source_series");
    return {
      updated: null,
      rows: periods.map((month) => {
        const item = found.get(month),
          value = item?.value ?? null,
          flags = item?.flags ?? "",
          status =
            value === null
              ? "missing"
              : flags.includes("p")
                ? "provisional"
                : "final",
          reason =
            value === null
              ? flags === "9"
                ? "BLS footnote 9: Data unavailable due to the 2025 lapse in appropriations."
                : "Source value unavailable"
              : flags.includes("12")
                ? "BLS footnote 12: January 2026 estimates were revised to incorporate updated population controls. See https://www.bls.gov/cps/documentation.htm#pop. Source flags: " +
                  flags
                : flags
                  ? "Source flags: p"
                  : null;
        return {
          region,
          month,
          value,
          flags,
          status,
          reason,
          contentHash: digest(
            JSON.stringify([month, value, status, reason, flags]),
          ),
        };
      }),
    };
  },
};
FAMILIES["us-unemployment"] = BLS;

FAMILIES.unemployment!.regions = ["DE", "ES", "EU27_2020", "EA21"];

FAMILIES["unemployment-unadjusted"] = eurostat(
  "une_rt_m",
  { freq: "M", s_adj: "NSA", age: "TOTAL", unit: "PC_ACT", sex: "T" },
  {
    title: "Unemployment — labour force share, total, unadjusted",
    definition:
      "EU-LFS/ILO unemployment ages 15–74 as percent of labour force; monthly non-seasonally-adjusted estimates, national methods and census breaks differ. Not registered unemployment; not identical to US CPS age 16+.",
    indicator: "EU_ILO_UNEMPLOYMENT_NSA",
    category: "labour",
    unit: "percent labour force",
    adjustment: "unadjusted",
    method: "EU-LFS ILO ages 15–74; monthly NSA; TOTAL PC_ACT T",
    metadata:
      "https://ec.europa.eu/eurostat/cache/metadata/en/une_rt_m_esms.htm",
  },
  100,
);
FAMILIES["unemployment-unadjusted"]!.regions = [
  "DE",
  "ES",
  "EU27_2020",
  "EA21",
];

FAMILIES["unemployment-unadjusted"]!.catalogCode = "une_rt_m_nsa";
