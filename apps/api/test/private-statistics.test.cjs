const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../dist/app");
const { AuthService } = require("../dist/auth/service");
const { authConfig } = require("../dist/auth/config");
const { digest } = require("../dist/auth/crypto");
const { readPrivateSnapshot } = require("../dist/private-statistics/service");
const owner = "11111111-1111-4111-8111-111111111111";
const foreign = "22222222-2222-4222-8222-222222222222";
function fixture() {
  const sources = ["gsk", "empl", "export"].map((s) => ({
    file: `${s}-d-202609.xlsx`,
    url: `https://www.ifo.de/sites/default/files/secure/timeseries/${s}-d-202609.xlsx`,
    sha256: "0".repeat(64),
  }));
  const labels = [
    "Geschäftsklima Deutschland",
    "Aktuelle Geschäftslage",
    "Geschäftserwartungen",
    "Verarbeitendes Gewerbe",
    "Dienstleistungen",
    "Handel",
    "Bauhauptgewerbe",
    "Beschäftigungsbarometer Deutschland",
    "Exporterwartungen im verarbeitenden Gewerbe",
  ];
  return {
    ownerId: owner,
    publisher: "ifo Institut, München",
    fileVintage: "2026-09",
    retrievedAt: "2026-10-17T00:00:00Z",
    sources,
    series: labels.map((name, i) => ({
      name,
      group:
        i < 3
          ? "climate"
          : i < 7
            ? "sectors"
            : i === 7
              ? "employment"
              : "exports",
      unit: i < 3 || i === 7 ? "Index 2015 = 100" : "Saldo in Prozentpunkten",
      sheet: "Synthetic sheet",
      column: 2,
      source: sources[i < 7 ? 0 : i === 7 ? 1 : 2].url,
      data: [
        { month: "2026-08", value: "1.2300000000000001" },
        { month: "2026-09", value: "-0.123456789" },
      ],
    })),
  };
}
test("strict private snapshot rejects unsafe permissions, links, duplicates, malformed dates/values and extra series", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "private-statistics-")),
    file = path.join(dir, "snapshot.json");
  try {
    const original = fixture();
    fs.writeFileSync(file, JSON.stringify(original), { mode: 0o600 });
    const parsed = readPrivateSnapshot(file);
    assert.equal(parsed.data.series[0].data[0].value, "1.2300000000000001");
    assert.ok(!("ownerId" in parsed.data));
    assert.equal(parsed.data.blocked.length, 3);
    assert.ok(
      parsed.data.blocked.every(
        (s) => !s.enabled && !s.imported && !("data" in s),
      ),
    );
    fs.chmodSync(file, 0o644);
    assert.throws(() => readPrivateSnapshot(file));
    fs.chmodSync(file, 0o600);
    fs.symlinkSync(file, path.join(dir, "link"));
    assert.throws(() => readPrivateSnapshot(path.join(dir, "link")));
    for (const mutate of [
      (d) => d.series[0].data.push(d.series[0].data[0]),
      (d) => (d.series[0].data[0].month = "2026-13"),
      (d) => (d.series[0].data[0].value = "NaN"),
      (d) => d.series.push(d.series[0]),
      (d) => (d.sources[0].url = "https://evil.invalid/x"),
      (d) => (d.ownerId = "josecruset"),
    ]) {
      const d = fixture();
      mutate(d);
      fs.writeFileSync(file, JSON.stringify(d));
      assert.throws(() => readPrivateSnapshot(file));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("HTTP reads require current verified exact owner; revoked/foreign sessions and public paths cannot obtain data", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "private-statistics-")),
    file = path.join(dir, "snapshot.json");
  fs.writeFileSync(file, JSON.stringify(fixture()), { mode: 0o600 });
  let identity = owner,
    verified = true,
    active = true;
  const secret = "A".repeat(43);
  const db = {
    assertRole: async () => {},
    close: async () => {},
    call: async (name, args) => {
      assert.equal(name, "auth_session_lookup(text)");
      return active && args[0] === digest(secret)
        ? {
            id: identity,
            username: "synthetic",
            email: "synthetic@example.invalid",
            emailVerified: verified,
            expiresAt: "2030-01-01T00:00:00Z",
          }
        : null;
    },
  };
  const config = authConfig({
    AUTH_MODE: "local",
    AUTH_PUBLIC_ORIGIN: "http://127.0.0.1",
  });
  const auth = new AuthService(db, config);
  const app = await createApp(
    { ready: async () => {} },
    { authService: auth, privateStatisticsFile: file },
  );
  await app.listen(0, "127.0.0.1");
  const base = await app.getUrl(),
    endpoint = base + "/api/v1/private/statistics";
  config.publicOrigin = base;
  const headers = { cookie: `wirtschaft_session=${secret}` };
  try {
    let r = await fetch(endpoint);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("cache-control"), "no-store");
    r = await fetch(endpoint, { headers });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("vary"), "Cookie");
    assert.equal(r.headers.get("cache-control"), "no-store");
    const data = await r.json();
    assert.equal(data.series.length, 9);
    assert.equal(data.blocked.length, 3);
    assert.ok(!JSON.stringify(data).includes(owner));
    identity = foreign;
    r = await fetch(endpoint, { headers });
    assert.equal(r.status, 404);
    assert.ok(!JSON.stringify(await r.json()).includes("ifo"));
    identity = owner;
    verified = false;
    r = await fetch(endpoint, { headers });
    assert.equal(r.status, 404);
    verified = true;
    active = false;
    r = await fetch(endpoint, { headers });
    assert.equal(r.status, 401);
    active = true;
    r = await fetch(endpoint + "?owner=" + owner, { headers });
    assert.equal(r.status, 400);
    config.publicOrigin = "http://evil.invalid";
    r = await fetch(endpoint, { headers });
    assert.equal(r.status, 403);
    config.publicOrigin = base;
    for (const p of [
      "/api/v1/public/statistics",
      "/api/v1/private/statistics/exports",
      "/api/v1/private/statistics/shares",
    ]) {
      r = await fetch(base + p, { headers });
      assert.equal(r.status, 404);
    }
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
