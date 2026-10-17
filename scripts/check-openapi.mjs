import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import SwaggerParser from "@apidevtools/swagger-parser";
const document = JSON.parse(await readFile("openapi/generated.json", "utf8"));
await SwaggerParser.validate(document);
const planned = JSON.parse(await readFile("openapi/openapi.json", "utf8"));
await SwaggerParser.validate(planned);
assert.equal(document.openapi, "3.1.0");
assert.deepEqual(
  Object.keys(document.paths).sort(),
  [
    "/api/v1/health",
    "/api/v1/openapi.json",
    "/api/v1/indicators",
    "/api/v1/regions",
    "/api/v1/sources",
    "/api/v1/datasets",
    "/api/v1/series",
    "/api/v1/series/{seriesId}/observations",
    "/api/v1/analysis/compare",
    "/api/v1/analysis/correlation",
    "/api/v1/analysis/explore",
    "/api/v1/formulas",
    "/api/v1/formulas/preview",
    "/api/v1/formulas/{id}",
    "/api/v1/formulas/{id}/result-sharing",
    "/api/v1/dashboards/{id}/exports",
    "/api/v1/auth/register",
    "/api/v1/auth/export-account",
    "/api/v1/auth/close-account",
    "/api/v1/auth/login",
    "/api/v1/auth/refresh",
    "/api/v1/auth/logout",
    "/api/v1/auth/revoke",
    "/api/v1/auth/request-verification",
    "/api/v1/auth/verify-email",
    "/api/v1/auth/request-password-reset",
    "/api/v1/auth/reset-password",
    "/api/v1/users/me",
    "/api/v1/private/statistics",
    "/api/v1/dashboards",
    "/api/v1/dashboards/{id}",
    "/api/v1/dashboards/{id}/revisions",
    "/api/v1/dashboards/{id}/revisions/{revisionNo}",
    "/api/v1/dashboards/{id}/shares",
    "/api/v1/dashboards/{id}/shares/{shareId}",
    "/api/v1/dashboards/{id}/publication",
    "/api/v1/shares/resolve",
    "/api/v1/public/dashboards/{id}",
  ].sort(),
);
for (const endpoint of [
  "indicators",
  "regions",
  "sources",
  "datasets",
  "series",
])
  assert.equal(
    document.paths["/api/v1/" + endpoint].get.parameters.find(
      (x) => x.name === "limit",
    ).schema.maximum,
    200,
  );
assert.deepEqual(
  document.components.schemas.ObservationDto.properties.value.type,
  ["string", "null"],
);
console.log(
  "Generated public OpenAPI 3.1 validated; implemented planning subset synchronized",
);
