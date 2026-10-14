import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
test("generated health contract describes required readiness and problem responses only", async () => {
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
  assert.deepEqual(Object.keys(doc.paths), ["/api/v1/health"]);
});
