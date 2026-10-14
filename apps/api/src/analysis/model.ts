import { HttpException } from "@nestjs/common";
import Decimal from "decimal.js";
import { date, invalid, parseQuery, uuid } from "../statistics/query";
import type { ObservationDto } from "../statistics/dto";
import type { seriesDto } from "../statistics/service";
export interface ComparisonRequest {
  series: { seriesId: string; revisionNo?: number; sourceVintage?: string }[];
  from: string;
  to: string;
  asOf?: string;
  mode: "level" | "index";
  basePeriod?: string;
}
export class ComparisonError extends HttpException {
  constructor(
    public readonly code: string,
    public readonly detail: string,
  ) {
    super("Incompatible comparison", 422);
  }
}
export function parseComparison(raw: unknown): ComparisonRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid();
  const b = raw as Record<string, unknown>;
  if (
    Object.keys(b).some(
      (k) =>
        !["series", "from", "to", "asOf", "mode", "basePeriod"].includes(k),
    )
  )
    invalid();
  if (!Array.isArray(b.series) || b.series.length < 2 || b.series.length > 8)
    invalid();
  const series = b.series.map((s: unknown) => {
    if (!s || typeof s !== "object" || Array.isArray(s)) invalid();
    const value = s as Record<string, unknown>;
    if (
      Object.keys(value).some(
        (k) => !["seriesId", "revisionNo", "sourceVintage"].includes(k),
      ) ||
      typeof value.seriesId !== "string"
    )
      invalid();
    if (
      value.revisionNo !== undefined &&
      (!Number.isInteger(value.revisionNo) ||
        Number(value.revisionNo) < 1 ||
        Number(value.revisionNo) > 2147483647)
    )
      invalid();
    const q = parseQuery("observations", {
      from: b.from,
      to: b.to,
      ...(value.revisionNo === undefined
        ? {}
        : { revisionNo: String(value.revisionNo) }),
      ...(value.sourceVintage === undefined
        ? {}
        : { sourceVintage: value.sourceVintage }),
      ...(b.asOf === undefined ? {} : { asOf: b.asOf }),
    });
    return {
      seriesId: uuid(value.seriesId),
      ...(q.revisionNo ? { revisionNo: q.revisionNo } : {}),
      ...(q.sourceVintage ? { sourceVintage: q.sourceVintage } : {}),
    };
  });
  if (new Set(series.map((s) => s.seriesId)).size !== series.length) invalid();
  const q = parseQuery("observations", {
    from: b.from,
    to: b.to,
    ...(b.asOf === undefined ? {} : { asOf: b.asOf }),
  });
  if ((Date.parse(q.to!) - Date.parse(q.from!)) / 86400000 > 3660) invalid();
  const mode = b.mode ?? "level";
  if (mode !== "level" && mode !== "index") invalid();
  if (
    mode === "index"
      ? typeof b.basePeriod !== "string"
      : b.basePeriod !== undefined
  )
    invalid();
  const basePeriod =
    b.basePeriod === undefined ? undefined : date(String(b.basePeriod));
  if (basePeriod && (basePeriod < q.from! || basePeriod >= q.to!)) invalid();
  return {
    series,
    from: q.from!,
    to: q.to!,
    ...(q.asOf ? { asOf: q.asOf } : {}),
    mode,
    ...(basePeriod ? { basePeriod } : {}),
  };
}
export type ComparisonInput = {
  series: ReturnType<typeof seriesDto>;
  observations: ObservationDto[];
};
const D = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_EVEN });
export function alignComparison(
  request: ComparisonRequest,
  inputs: ComparisonInput[],
  snapshotAt: string,
) {
  const first = inputs[0]!.series;
  const reject = (code: string, detail: string): never => {
    throw new ComparisonError(code, detail);
  };
  for (const { series } of inputs) {
    if (
      series.indicatorId !== first.indicatorId ||
      series.indicator.definition !== first.indicator.definition ||
      series.methodology !== first.methodology
    )
      reject(
        "incompatible_definition",
        "Kennzahldefinition und Methodik müssen übereinstimmen; HICP/CPI oder M2/M3 sind nicht gleichzusetzen.",
      );
    if (
      series.frequency !== first.frequency ||
      series.timeZone !== first.timeZone ||
      (series.frequency === "weekly" &&
        series.weekStartsOn !== first.weekStartsOn)
    )
      reject(
        "incompatible_calendar",
        "Frequenz, Zeitzone und Wochenanker müssen übereinstimmen. Es erfolgt keine automatische Neuabtastung.",
      );
    if (
      series.unit !== first.unit ||
      series.seasonalAdjustment !== first.seasonalAdjustment
    )
      reject(
        "incompatible_unit",
        "Einheit und Saisonbereinigung müssen übereinstimmen.",
      );
    if (
      request.mode === "level" &&
      series.unit === "index" &&
      (series.baseYear === null || series.baseYear !== first.baseYear)
    )
      reject(
        "incompatible_base",
        "Indexniveaus benötigen dieselbe bekannte Basis. Wählen Sie gegebenenfalls eine gemeinsame Indexbasis.",
      );
  }
  if (request.mode === "index" && first.unit !== "index")
    reject(
      "incompatible_unit",
      "Die gemeinsame Indexbasis ist hier nur für kompatible Indexreihen verfügbar.",
    );
  const baselines = inputs.map((input) =>
    request.mode === "index"
      ? (input.observations.find((o) => o.periodStart === request.basePeriod) ??
        null)
      : null,
  );
  if (
    request.mode === "index" &&
    baselines.some(
      (b) =>
        !b ||
        b.value === null ||
        !new D(b.value).isFinite() ||
        new D(b.value).lte(0),
    )
  )
    reject(
      "invalid_baseline",
      "Für jede Reihe wird am Basisperiodenbeginn ein vorhandener, positiver Indexwert benötigt.",
    );
  const maps = inputs.map(
    (i) => new Map(i.observations.map((o) => [o.periodStart, o])),
  );
  const day = new Date(request.from + "T00:00:00Z");
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const advance = (d: Date) => {
    if (first.frequency === "daily") d.setUTCDate(d.getUTCDate() + 1);
    else if (first.frequency === "weekly") d.setUTCDate(d.getUTCDate() + 7);
    else if (first.frequency === "monthly") d.setUTCMonth(d.getUTCMonth() + 1);
    else if (first.frequency === "quarterly")
      d.setUTCMonth(d.getUTCMonth() + 3);
    else d.setUTCFullYear(d.getUTCFullYear() + 1);
  };
  if (first.frequency === "weekly")
    day.setUTCDate(
      day.getUTCDate() + ((first.weekStartsOn - day.getUTCDay() + 7) % 7),
    );
  if (["monthly", "quarterly", "annual"].includes(first.frequency)) {
    day.setUTCDate(1);
    if (first.frequency === "quarterly")
      day.setUTCMonth(Math.floor(day.getUTCMonth() / 3) * 3);
    if (first.frequency === "annual") day.setUTCMonth(0);
    if (fmt(day) < request.from) advance(day);
  }
  const periods = [];
  while (fmt(day) < request.to) {
    if (periods.length >= 2000) invalid();
    const periodStart = fmt(day);
    advance(day);
    if (day.getUTCFullYear() > 9999) invalid();
    const periodEnd = fmt(day);
    const values = maps.map((map, i) => {
      const observation = map.get(periodStart) ?? null;
      if (observation && observation.periodEnd !== periodEnd)
        reject(
          "incompatible_calendar",
          "Die gespeicherten Periodengrenzen sind nicht kompatibel.",
        );
      const value = observation?.value ?? null;
      return {
        value:
          value === null
            ? null
            : request.mode === "level"
              ? value
              : new D(value).div(baselines[i]!.value!).times(100).toFixed(10),
        observation,
      };
    });
    periods.push({ periodStart, periodEnd, values });
  }
  const canonical = new Set(periods.map((p) => p.periodStart));
  if (
    inputs.some((i) =>
      i.observations.some((o) => !canonical.has(o.periodStart)),
    )
  )
    reject(
      "incompatible_calendar",
      "Nichtkanonische Perioden können nicht verglichen werden.",
    );
  return {
    mode: request.mode,
    from: request.from,
    to: request.to,
    basePeriod: request.basePeriod ?? null,
    unit: request.mode === "index" ? "index" : first.unit,
    snapshotAt,
    alignment: "canonical-calendar-union" as const,
    series: inputs.map((i, index) => ({
      metadata: i.series,
      baseline: baselines[index]!,
    })),
    periods,
    warnings: [
      ...new Set([
        ...inputs.flatMap((i) => i.series.warnings),
        "Keine Interpolation, Aggregation, Währungsumrechnung oder Kausalitätsaussage. Nationale Warenkörbe können sich unterscheiden.",
        ...(request.mode === "index"
          ? [
              `Berechneter Index: ${request.basePeriod}=100; Dezimalarithmetik, 10 Nachkommastellen, Half-even-Rundung. Originalwerte und Basisrevisionen bleiben erhalten.`,
            ]
          : []),
      ]),
    ],
  };
}
