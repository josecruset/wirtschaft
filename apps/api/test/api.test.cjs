const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createApp, createDocument } = require("../dist/app");
const SwaggerParser = require("@apidevtools/swagger-parser");
async function withApp(database, run, options) {
  const app = await createApp(database, options);
  await app.listen(0, "127.0.0.1");
  try {
    await run(await app.getUrl(), app);
  } finally {
    await app.close();
  }
}
test("anonymous health probes PostgreSQL and matches generated OpenAPI 3.1", async () => {
  let probes = 0;
  await withApp(
    {
      ready: async () => {
        probes++;
      },
    },
    async (url, app) => {
      const response = await fetch(url + "/api/v1/health");
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: "ok" });
      assert.equal(probes, 1);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("x-powered-by"), null);
      assert.equal(response.headers.get("access-control-allow-origin"), null);
      const document = createDocument(app);
      await SwaggerParser.validate(document);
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
      assert.deepEqual(document.components.schemas.HealthResponse.required, [
        "status",
      ]);
    },
  );
});
test("global capacity cannot be bypassed by forged proxy headers, case or catalog route changes", async () => {
  await withApp(
    { ready: async () => {} },
    async (url) => {
      for (const path of ["/series?limit=0", "/SERIES?limit=0"]) {
        assert.equal((await fetch(url + "/api/v1" + path)).status, 400);
      }
      for (const path of ["/series", "/regions", "/datasets", "/INDICATORS"]) {
        const response = await fetch(url + "/api/v1" + path, {
          headers: {
            "X-Forwarded-For": "203.0.113.7, 127.0.0.1",
            "X-Real-IP": "2001:db8::7",
            Forwarded: 'for="[2001:db8::7]";proto=https',
            "X-User-Role": "admin",
          },
        });
        assert.equal(response.status, 429);
        assert.match(response.headers.get("retry-after"), /^[1-9]\d*$/);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.deepEqual(await response.json(), {
          type: "about:blank",
          title: "Too Many Requests",
          status: 429,
        });
      }
      for (const path of ["/health", "/openapi.json"]) {
        assert.equal((await fetch(url + "/api/v1" + path)).status, 200);
      }
      assert.equal((await fetch(url + "/api/v1/admin/imports")).status, 404);
    },
    { globalRequestsPerMinute: 2 },
  );
});
test("database outage returns sanitized 503 problem details", async () => {
  await withApp(
    {
      ready: async () => {
        throw new Error("postgres://secret@private-host");
      },
    },
    async (url) => {
      const response = await fetch(url + "/api/v1/health");
      assert.equal(response.status, 503);
      assert.match(
        response.headers.get("content-type"),
        /application\/problem\+json/,
      );
      assert.deepEqual(await response.json(), {
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
      });
    },
  );
});
test("unimplemented private/admin routes fail closed, even with forged identity", async () => {
  await withApp({ ready: async () => {} }, async (url) => {
    for (const path of [
      "/dashboards/other-owner/charts",
      "/admin/imports",
      "/admin/catalog",
    ]) {
      for (const method of ["GET", "POST", "PUT", "DELETE"]) {
        const response = await fetch(url + "/api/v1" + path, {
          method,
          headers: {
            Authorization: "Bearer forged",
            Cookie: "session=forged",
            "X-User-Role": "admin",
          },
        });
        assert.equal(response.status, 404, method + " " + path);
      }
    }
    assert.equal((await fetch(url + "/health")).status, 404);
    assert.equal(
      (await fetch(url + "/api/v1/health", { method: "POST" })).status,
      404,
    );
  });
});
