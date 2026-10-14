import type { components } from "./generated";
export type { paths, components } from "./generated";
export type HealthResponse = components["schemas"]["HealthResponse"];
export function isHealthResponse(value: unknown): value is HealthResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    value.status === "ok"
  );
}

export type Indicator = components["schemas"]["IndicatorDto"];
export type Region = components["schemas"]["RegionDto"];
export type Source = components["schemas"]["SourceDto"];
export type Dataset = components["schemas"]["DatasetDto"];
export type Series = components["schemas"]["SeriesDto"];
export type Observation = components["schemas"]["ObservationDto"];
export type ObservationsResponse =
  components["schemas"]["ObservationsResponseDto"];
