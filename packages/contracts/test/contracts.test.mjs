import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
test("generated public contract preserves health and exact decimal/revision metadata", async () => {
  const doc = JSON.parse(
    await readFile(
      new URL("../../../openapi/generated.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(doc.openapi, "3.1.0");
  assert.deepEqual(
    doc.components.schemas.HealthResponse.properties.status.enum,
    ["ok"],
  );
  assert.deepEqual(doc.components.schemas.HealthResponse.required, ["status"]);
  assert.ok(
    doc.paths["/api/v1/health"].get.responses["503"].content[
      "application/problem+json"
    ],
  );
  assert.deepEqual(
    Object.keys(doc.paths).sort(),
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
      "/api/v1/dashboards/{id}/publication",
      "/api/v1/dashboards/{id}/shares",
      "/api/v1/dashboards/{id}/shares/{shareId}",
      "/api/v1/shares/resolve",
      "/api/v1/public/dashboards/{id}",
    ].sort(),
  );
  assert.deepEqual(doc.paths["/api/v1/dashboards"].get.security, [
    { browserSession: [] },
  ]);
  assert.ok(
    doc.paths["/api/v1/dashboards/{id}"].put.parameters.some(
      (p) => p.name === "If-Match" && p.required,
    ),
  );
  assert.ok(
    doc.paths["/api/v1/dashboards"].post.parameters.some(
      (p) => p.name === "X-CSRF-Token" && p.required,
    ),
  );
  assert.equal(doc.paths["/api/v1/shares/resolve"].post.security, undefined);
  assert.equal(
    doc.components.schemas.SharedTileDto.properties.manifestId,
    undefined,
  );
  assert.equal(
    doc.components.schemas.SharedDashboardDto.properties.ownerUserId,
    undefined,
  );
  const observation = doc.components.schemas.ObservationDto;
  assert.deepEqual(observation.properties.value.type, ["string", "null"]);
  assert.ok(
    new RegExp(observation.properties.value.pattern).test(
      "99999999999999999999.1234567890",
    ),
  );
  assert.deepEqual(observation.properties.publishedAt.type, ["string", "null"]);
  assert.ok(observation.required.includes("sourceVintage"));
  assert.ok(observation.required.includes("sourceUpdatedAt"));
  assert.ok(observation.allOf[0].then.required.includes("statusReason"));
  assert.deepEqual(
    doc.paths["/api/v1/series"].get.parameters.find(
      (x) => x.name === "frequency",
    ).schema.enum,
    ["daily", "weekly", "monthly", "quarterly", "annual"],
  );
});
