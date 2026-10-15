import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fixture } from "../deployment/test-fixture.mjs";
import { configuration, compose } from "../deployment/lib.mjs";
import { traefikConfiguration } from "../deployment/traefik.mjs";

const input = {
  project: "wirtschaft-test",
  httpEntryPoint: "web",
  httpsEntryPoint: "websecure",
  certificateResolver: "reviewed",
  authFile: "/proxy/private/wirtschaft.htpasswd",
};

test("Traefik manifest removes host ports and keeps backend out of the dedicated proxy network", async () => {
  const f = await fixture({ PROXY_MODE: "traefik", STAGING_WEB_PORT: "0" });
  try {
    const r = spawnSync(
      "docker",
      compose(f.e, ["--profile", "operator", "config", "--format", "json"]),
      { encoding: "utf8", env: { ...process.env, ...f.e } },
    );
    assert.equal(r.status, 0, r.stderr);
    const config = JSON.parse(r.stdout);
    assert.equal(config.networks.edge.external, true);
    assert.equal(
      config.networks.edge.name,
      f.e.COMPOSE_PROJECT_NAME + "-proxy",
    );
    assert.equal(config.networks.backend.internal, true);
    for (const [name, service] of Object.entries(config.services)) {
      assert.equal(service.ports?.length ?? 0, 0, name);
      assert.equal(service.labels["traefik.enable"], "false", name);
      if (name !== "web") assert.equal(service.networks.edge, undefined, name);
    }
    assert.deepEqual(config.services.web.networks.edge.aliases, [
      f.e.COMPOSE_PROJECT_NAME + "-web",
    ]);
    const original = await readFile(f.env, "utf8");
    for (const content of [
      original.replace("PROXY_MODE=traefik", "PROXY_MODE=unknown"),
      original.replace("PROXY_MODE=traefik", "PROXY_MODE=nginx"),
      original.replace("STAGING_WEB_PORT=0", "STAGING_WEB_PORT=8080"),
      original + "TRAEFIK_NETWORK=shared-network\n",
    ]) {
      await writeFile(f.env, content);
      await assert.rejects(configuration(f.env));
    }
  } finally {
    await f.cleanup();
  }
});

test("Traefik renderer refuses ambiguous routing, injected paths and credential-bearing inputs", () => {
  for (const patch of [
    { httpEntryPoint: "web@file" },
    { httpsEntryPoint: "web" },
    { certificateResolver: "" },
    { authFile: "/private/../other" },
    { authFile: "/file\npassword=secret" },
    { project: "other-application" },
    { upstream: "http://other-service:4000" },
    { users: ["username:hash"] },
  ])
    assert.throws(() => traefikConfiguration({ ...input, ...patch }));
  const config = traefikConfiguration(input);
  assert.equal(
    config.http.routers["wirtschaft-test-https"].tls.certResolver,
    "reviewed",
  );
  assert.equal(
    traefikConfiguration({ ...input, certificateResolver: null }).http.routers[
      "wirtschaft-test-https"
    ].tls.certResolver,
    undefined,
  );
});
