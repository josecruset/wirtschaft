import type { components } from "@wirtschaft/contracts";
export type ComparisonRequest = components["schemas"]["ComparisonRequestDto"];
export type Comparison = components["schemas"]["ComparisonResponseDto"];
export type Series = components["schemas"]["SeriesDto"];
export interface ChartConfiguration extends ComparisonRequest {
  chartType: "line" | "table";
}
export const initialConfiguration = (): ChartConfiguration => ({
  series: [],
  from: `${new Date().getUTCFullYear() - 2}-01-01`,
  to: `${new Date().getUTCFullYear() + 1}-01-01`,
  mode: "level",
  chartType: "line",
});
export const comparisonRequest = ({
  chartType: _chartType,
  ...request
}: ChartConfiguration): ComparisonRequest => request;
export const seriesLabel = (s: Series) =>
  `${s.region.name} · ${s.indicator.name} · ${s.dataset.externalCode}`;
export const displayDate = (iso: string) =>
  new Intl.DateTimeFormat("de-DE", {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(iso + "T00:00:00Z"));
export function safeUrl(value: string | null) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly retryAfter?: string,
    detail?: string,
  ) {
    super(
      detail ??
        (
          {
            400: "Bitte prüfen Sie Auswahl, Zeitfenster und Revisionsangaben. Maximal acht Reihen und 2.000 Perioden sind möglich.",
            404: "Mindestens eine Reihe ist nicht verfügbar oder nicht mehr veröffentlicht.",
            413: "Die Anfrage ist zu groß.",
            415: "Die Anfrage benötigt JSON.",
            422: "Diese Reihen oder die gewählte Indexbasis sind nicht kompatibel.",
            429: `Die öffentliche Kapazitätsgrenze ist erreicht. Bitte nach ${retryAfter ?? "einigen"} Sekunden erneut versuchen.`,
            503: "Die Datenbank ist derzeit nicht verfügbar.",
          } as Record<number, string>
        )[status] ??
        "Die Anfrage konnte nicht verarbeitet werden.",
    );
  }
}
export async function requestJson<T>(
  path: string,
  signal?: AbortSignal,
  body?: ComparisonRequest,
): Promise<T> {
  const response = await fetch("/api/v1" + path, {
    signal,
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new ApiError(
      response.status,
      response.headers.get("retry-after") ?? undefined,
      typeof error.detail === "string" ? error.detail : undefined,
    );
  }
  return response.json();
}
