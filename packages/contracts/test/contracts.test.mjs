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
      "/api/v1/auth/register",
      "/api/v1/auth/login",
      "/api/v1/auth/refresh",
      "/api/v1/auth/logout",
      "/api/v1/auth/revoke",
      "/api/v1/auth/request-verification",
      "/api/v1/auth/verify-email",
      "/api/v1/auth/request-password-reset",
      "/api/v1/auth/reset-password",
      "/api/v1/users/me",
    ].sort(),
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
