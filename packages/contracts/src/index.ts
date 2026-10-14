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
