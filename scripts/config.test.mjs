import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
test("staging Compose has immutable image inputs, private database and no build paths", () => {
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--env-file",
      ".env.compose-test",
      "-f",
      "compose.staging.yaml",
      "config",
      "--format",
      "json",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ...Object.fromEntries(
          ["API", "WEB", "WORKER", "MIGRATE", "POSTGRES"].map((n) => [
            n + "_IMAGE",
            "example.invalid/" + n.toLowerCase() + "@sha256:" + "a".repeat(64),
          ]),
        ),
        APP_UID: "1000",
        APP_GID: "1000",
        STAGING_WEB_PORT: "18082",
        SECRET_DIR: "/tmp/fixture-secrets",
        IMPORTER_DB_USER: "wirtschaft_importer",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  for (const name of ["api", "worker", "migrate", "db"])
    assert.equal(config.services[name].ports, undefined);
  for (const name of ["api", "worker", "migrate", "web"]) {
    assert.equal(config.services[name].build, undefined);
    assert.equal(config.services[name].read_only, true);
  }
  assert.equal(config.services.web.ports[0].host_ip, "127.0.0.1");
  assert.equal(config.networks.backend.internal, true);
  assert.equal(config.services.api.environment.AUTH_MODE, "https");
  assert.equal(config.services.api.environment.AUTH_MAIL_MODE, "disabled");
  assert.equal(
    config.services.api.environment.AUTH_PUBLIC_ORIGIN,
    "https://wirtschaft.cruset.com",
  );
  for (const n of ["api", "worker", "migrate"]) {
    assert.equal(config.services[n].environment.DATABASE_URL, undefined);
    assert.match(
      config.services[n].environment.DATABASE_URL_FILE,
      /^\/run\/secrets\//,
    );
  }
  assert.equal(config.services.worker.secrets.length, 1);
  assert.ok(
    config.services.db.volumes.some((volume) => volume.type === "volume"),
  );
});
test("staging config refuses missing selected image/port prerequisites", () => {
  const env = {
    ...process.env,
    POSTGRES_PASSWORD: "fixture-only-not-a-secret",
    API_DB_PASSWORD: "public-api-fixture-not-a-secret",
  };
  delete env.IMAGE_PREFIX;
  delete env.IMAGE_TAG;
  delete env.STAGING_WEB_PORT;
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--env-file",
      "/dev/null",
      "-f",
      "compose.staging.yaml",
      "config",
    ],
    { env, encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
});
test("CI has no deployment path or write permissions", () => {
  const ci = readFileSync(".github/workflows/ci.yaml", "utf8");
  assert.match(ci, /contents: read/);
  assert.doesNotMatch(ci, /ssh |pull_request_target|secrets\./);
});

test("public API configuration never inherits migration credentials", () => {
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--env-file",
      ".env.compose-test",
      "config",
      "--format",
      "json",
    ],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.match(
    config.services.api.environment.DATABASE_URL,
    /wirtschaft_api:public-api-fixture-not-a-secret/,
  );
  assert.doesNotMatch(
    config.services.api.environment.DATABASE_URL,
    /fixture-only-not-a-secret/,
  );
  assert.match(
    config.services.api.environment.AUTH_DATABASE_URL,
    /wirtschaft_auth:auth-api-fixture-not-a-secret/,
  );
  assert.equal(config.services.worker.environment.AUTH_DATABASE_URL, undefined);
  assert.equal(config.services.worker.environment.AUTH_DB_PASSWORD, undefined);
  assert.match(
    config.services.api.environment.MANIFEST_DATABASE_URL,
    /wirtschaft_manifest:manifest-fixture-not-a-secret/,
  );
  assert.equal(
    config.services.worker.environment.MANIFEST_DATABASE_URL,
    undefined,
  );
  assert.equal(
    config.services.worker.environment.MANIFEST_DB_PASSWORD,
    undefined,
  );
  assert.equal(config.services.api.environment.MANIFEST_DB_PASSWORD, undefined);
  assert.equal(config.services.api.environment.AUTH_DB_PASSWORD, undefined);
  assert.match(
    config.services.api.environment.DASHBOARD_DATABASE_URL,
    /postgresql:\/\/wirtschaft_dashboard:dashboard-fixture-not-a-secret@db:5432\/wirtschaft_test/,
  );
  assert.equal(
    config.services.worker.environment.DASHBOARD_DATABASE_URL,
    undefined,
  );
  assert.equal(
    config.services.worker.environment.DASHBOARD_DB_PASSWORD,
    undefined,
  );
  assert.equal(
    config.services.api.environment.DASHBOARD_DB_PASSWORD,
    undefined,
  );
  assert.match(
    config.services.api.environment.FORMULA_DATABASE_URL,
    /wirtschaft_formula:formula-fixture-not-a-secret/,
  );
  assert.equal(
    config.services.worker.environment.FORMULA_DATABASE_URL,
    undefined,
  );
  assert.equal(
    config.services.worker.environment.FORMULA_DB_PASSWORD,
    undefined,
  );
  assert.equal(config.services.api.environment.FORMULA_DB_PASSWORD, undefined);
  assert.equal(config.services.api.environment.API_DB_PASSWORD, undefined);
  assert.equal(config.services.worker.environment.API_DB_PASSWORD, undefined);
});
