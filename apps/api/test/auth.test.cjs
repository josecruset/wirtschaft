const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setImmediate } = require("node:timers");
const assert = require("node:assert/strict");
const { AuthService } = require("../dist/auth/service");
const { authConfig } = require("../dist/auth/config");
const { IdentityLimits, authLimits } = require("../dist/auth/limits");
const { MemoryMailProvider, MailDispatcher } = require("../dist/auth/mail");
const { opaqueToken, digest } = require("../dist/auth/crypto");
const { email, body } = require("../dist/auth/input");
test("HTTPS cookies and clearing stay Secure/host-only despite forwarded scheme; strict boundary and missing mail", async () => {
  const config = authConfig({
    AUTH_MODE: "https",
    AUTH_PUBLIC_ORIGIN: "https://example.invalid",
  });
  const writes = [];
  const clears = [];
  const response = {
    cookie: (name, value, options) => writes.push({ name, options }),
    clearCookie: (name, options) => clears.push({ name, options }),
  };
  const database = {
    call: async () => ({
      id: "synthetic",
      username: "synthetic",
      email: "synthetic@example.invalid",
      emailVerified: true,
      csrfHash: digest(csrf),
      expiresAt: new Date(Date.now() + 1000).toISOString(),
    }),
  };
  const service = new AuthService(database, config);
  const secret = opaqueToken(),
    csrf = opaqueToken();
  const request = {
    headers: {
      host: "example.invalid",
      origin: "https://example.invalid",
      "x-forwarded-proto": "http",
      cookie: `__Host-wirtschaft_session=${secret}`,
      "x-csrf-token": csrf,
    },
  };
  service.boundary(request, true);
  await service.refresh({}, request, response);
  assert.equal(writes.length, 2);
  assert.ok(
    writes.every(
      (x) =>
        x.options.secure && x.options.path === "/" && !("domain" in x.options),
    ),
  );
  assert.equal(writes[0].name, "__Host-wirtschaft_session");
  assert.ok(writes[0].options.httpOnly);
  assert.equal(writes[1].options.httpOnly, false);
  await service.revoke({}, request, response);
  assert.ok(
    clears.every(
      (x) =>
        x.options.secure && x.options.path === "/" && !("domain" in x.options),
    ),
  );
  assert.throws(
    () =>
      service.boundary(
        {
          headers: {
            host: "evil.invalid",
            origin: config.publicOrigin,
            "x-forwarded-host": "example.invalid",
          },
        },
        true,
      ),
    (e) => e.status === 403,
  );
  await assert.rejects(
    service.register({
      username: "user",
      email: "user@example.invalid",
      password: "Synthetic-Password-2026",
    }),
    (e) => e.status === 503,
  );
  assert.throws(() => body({ unexpected: "property" }, []));
  assert.throws(() => email("a.@example.invalid"));
});
test("global auth concurrency/backoff never consumes public statistical capacity or trusts forwarded addresses", () => {
  const middleware = authLimits(2);
  let calls = 0;
  const callbacks = [];
  const outcomes = [];
  const res = () => ({
    setHeader() {},
    once: (name, cb) => {
      if (name === "finish") callbacks.push(cb);
    },
    status: (code) => ({ type: () => ({ json: () => outcomes.push(code) }) }),
  });
  middleware(
    { path: "/api/v1/auth/login", method: "POST" },
    res(),
    () => calls++,
  );
  middleware(
    { path: "/api/v1/auth/login", method: "POST" },
    res(),
    () => calls++,
  );
  middleware(
    { path: "/api/v1/auth/login", method: "POST" },
    res(),
    () => calls++,
  );
  middleware({ path: "/api/v1/series", method: "GET" }, res(), () => calls++);
  assert.equal(calls, 3);
  assert.deepEqual(outcomes, [429]);
  callbacks.forEach((cb) => cb());
  middleware({ path: "/api/v1/users/me", method: "GET" }, res(), () => calls++);
  assert.deepEqual(outcomes, [429, 429]);
  let clock = 0;
  const limits = new IdentityLimits(2, () => clock);
  limits.check(["unknown"]);
  limits.check(["unknown"]);
  assert.throws(
    () => limits.check(["unknown"]),
    (e) => e.status === 429,
  );
  limits.check(["different"]);
  clock = 300001;
  limits.check(["unknown"]);
});
test("private mail sink is bounded, expiring and destructive; provider failure stays private", async () => {
  const sink = new MemoryMailProvider();
  for (let i = 0; i < 110; i++)
    await sink.send({
      to: String(i),
      purpose: "verify_email",
      link: "private",
      expiresAt: Date.now() + 1000,
    });
  assert.equal(sink.take("0", "verify_email"), undefined);
  assert.ok(sink.take("109", "verify_email"));
  assert.equal(sink.take("109", "verify_email"), undefined);
  const dispatcher = new MailDispatcher({
    send: async () => {
      throw new Error("sensitive-provider-detail");
    },
  });
  dispatcher.enqueue({
    to: "synthetic@example.invalid",
    purpose: "verify_email",
    link: "private",
    expiresAt: Date.now() + 1000,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dispatcher.failures, 1);
  dispatcher.close();
  sink.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wirtschaft-mail-test-"));
  const key = path.join(dir, "outbox-key");
  fs.writeFileSync(key, "a".repeat(64), { mode: 0o600 });
  const cfg = authConfig({
    AUTH_MODE: "https",
    AUTH_PUBLIC_ORIGIN: "https://example.invalid",
    AUTH_MAIL_MODE: "smtp",
    AUTH_SMTP_HOST: "mail.example.invalid",
    AUTH_SMTP_FROM: "no-reply@example.invalid",
    AUTH_SMTP_PORT: "587",
    AUTH_OUTBOX_KEY_FILE: key,
  });
  assert.equal(cfg.smtp.secure, false);
  assert.equal(cfg.smtp.port, 587);
  fs.rmSync(dir, { recursive: true });
});
