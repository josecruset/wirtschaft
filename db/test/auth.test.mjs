import { request as httpRequest } from "node:http";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { withDatabase } from "./helpers.mjs";
import { provisionAuth, AUTH_FUNCTIONS } from "../provision-auth.mjs";
import { provisionPublicApi } from "../provision-api.mjs";
const require = createRequire(import.meta.url);
const { createApp } = require("../../apps/api/dist/app.js");
const { DatabaseService } = require("../../apps/api/dist/database.service.js");
const {
  AuthDatabase,
  AUTH_SIGNATURES,
} = require("../../apps/api/dist/auth/database.js");
const { AuthService } = require("../../apps/api/dist/auth/service.js");
const { authConfig } = require("../../apps/api/dist/auth/config.js");
const { MemoryMailProvider } = require("../../apps/api/dist/auth/mail.js");
const {
  digest,
  approvedHash,
  checkPassword,
  opaqueToken,
} = require("../../apps/api/dist/auth/crypto.js");
async function rawRequest(url, options) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, options, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        const headers = new globalThis.Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2)
          headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        resolve({
          status: res.statusCode,
          headers,
          json: async () => JSON.parse(data),
          url,
        });
      });
    });
    req.on("error", reject);
    req.end(options.body);
  });
}
const PASSWORD = "Synthetic-Test-Password-2026";
const NEW_PASSWORD = "Synthetic-New-Password-2026";
const origin = "http://127.0.0.1:8080";
async function harness(ctx, run, options = {}) {
  const role = "auth_" + randomUUID().replaceAll("-", "");
  const pub = "public_" + randomUUID().replaceAll("-", "");
  await provisionAuth(ctx.url, role, "auth-fixture-not-a-secret");
  ctx.roles.push(role);
  await provisionPublicApi(ctx.url, pub, "public-fixture-not-a-secret");
  ctx.roles.push(pub);
  const url = new URL(ctx.url);
  url.username = role;
  url.password = "auth-fixture-not-a-secret";
  const database = new AuthDatabase(url.toString(), ctx.schema);
  const publicUrl = new URL(ctx.url);
  publicUrl.username = pub;
  publicUrl.password = "public-fixture-not-a-secret";
  const mail = new MemoryMailProvider();
  const config = authConfig({
    AUTH_MODE: "local",
    AUTH_PUBLIC_ORIGIN: origin,
    AUTH_MAIL_MODE: "memory",
  });
  const auth = new AuthService(
    database,
    config,
    mail,
    options.identityLimit ?? 1000,
  );
  const app = await createApp(
    new DatabaseService(publicUrl.toString(), ctx.schema),
    { authService: auth, authRequestsPerMinute: options.maximum ?? 1000 },
  );
  try {
    await app.listen(0, "127.0.0.1");
    const base = await app.getUrl();
    config.publicOrigin = base;
    const request = async (path, body, session, extra = {}) => {
      const response = await rawRequest(base + "/api/v1" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Host: new URL(base).host,
          Origin: base,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(session
            ? { Cookie: session.cookie, "X-CSRF-Token": session.csrf }
            : {}),
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const result = response.status === 204 ? null : await response.json();
      assert.equal(response.headers.get("cache-control"), "no-store");
      if (result) {
        const allowed =
          response.status === 200
            ? path === "/auth/export-account"
              ? ["section", "items", "nextCursor"]
              : ["id", "username", "email", "emailVerified", "expiresAt"]
            : response.status === 202
              ? ["status"]
              : ["type", "title", "status"];
        assert.ok(
          Object.keys(result).every((key) => allowed.includes(key)),
          "auth payload contains only documented fields",
        );
        assert.ok(
          !/passwordHash|token_hash|csrfHash|\$argon2|Synthetic-Test-Password/.test(
            JSON.stringify(result),
          ),
          "auth payload excludes secrets",
        );
      }
      const cookies = response.headers.getSetCookie();
      const sessionCookie = cookies.find((c) =>
        c.startsWith("wirtschaft_session="),
      );
      const csrfCookie = cookies.find((c) => c.startsWith("wirtschaft_csrf="));
      const next =
        sessionCookie && csrfCookie
          ? {
              cookie: cookies.map((c) => c.split(";")[0]).join("; "),
              csrf: csrfCookie.split(";")[0].split("=")[1],
              secret: sessionCookie.split(";")[0].split("=")[1],
            }
          : undefined;
      return { status: response.status, body: result, response, session: next };
    };
    const take = (address, purpose) => {
      const m = mail.take(address, purpose);
      assert.ok(m, "private in-process delivery");
      return new URL(m.link).hash.split("=")[1];
    };
    const register = async (name = "alice") => {
      const address = name + "@example.invalid";
      assert.equal(
        (
          await request("/auth/register", {
            username: name,
            email: address,
            password: PASSWORD,
          })
        ).status,
        202,
      );
      return { address, token: take(address, "verify_email") };
    };
    const verified = async (name = "alice") => {
      const u = await register(name);
      assert.equal(
        (await request("/auth/verify-email", { token: u.token })).status,
        204,
      );
      return u;
    };
    const login = async (name = "alice", pass = PASSWORD) => {
      const r = await request("/auth/login", {
        identity: name,
        password: pass,
      });
      assert.equal(r.status, 200);
      return r.session;
    };
    await run({
      request,
      take,
      register,
      verified,
      login,
      database,
      role,
      pub,
      config,
      mail,
    });
  } finally {
    await app.close();
  }
}
test("real restricted auth login: registration privacy, Argon2id, verification, cookies, reload and anonymous access", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      assert.deepEqual(AUTH_FUNCTIONS, AUTH_SIGNATURES);
      const u = await h.register();
      const stored = (
        await ctx.client.query("SELECT password_hash FROM app_user")
      ).rows[0].password_hash;
      assert.ok(approvedHash(stored));
      assert.ok(await checkPassword(stored, PASSWORD));
      const dup = await h.request("/auth/register", {
        username: "ALICE",
        email: u.address.toUpperCase(),
        password: PASSWORD,
      });
      assert.equal(dup.status, 202);
      assert.deepEqual(dup.body, { status: "accepted" });
      assert.equal(h.mail.take(u.address, "verify_email"), undefined);
      for (const identity of ["alice", "unknown"])
        assert.equal(
          (await h.request("/auth/login", { identity, password: PASSWORD }))
            .status,
          401,
        );
      assert.equal(
        (await h.request("/auth/verify-email", { token: u.token })).status,
        204,
      );
      assert.equal(
        (await h.request("/auth/verify-email", { token: u.token })).status,
        400,
      );
      const session = await h.login();
      const me = await h.request("/users/me", undefined, session);
      assert.equal(me.status, 200);
      assert.equal(me.body.username, "alice");
      assert.equal(me.body.emailVerified, true);
      const hash = (
        await ctx.client.query(
          "SELECT token_hash,csrf_hash FROM auth_session WHERE revoked_at IS NULL",
        )
      ).rows[0];
      assert.ok(
        hash.token_hash === digest(session.secret),
        "session digest stored",
      );
      assert.ok(hash.csrf_hash === digest(session.csrf), "CSRF digest stored");
      const cookie = (
        await h.request("/auth/login", {
          identity: "alice",
          password: PASSWORD,
        })
      ).response.headers.getSetCookie();
      assert.match(cookie[0].split(";").slice(1).join(";"), /HttpOnly/);
      assert.match(cookie[0].split(";").slice(1).join(";"), /SameSite=Lax/);
      assert.match(cookie[0].split(";").slice(1).join(";"), /Path=\//);
      assert.doesNotMatch(
        cookie.map((c) => c.split(";").slice(1).join(";")).join(""),
        /Domain=/,
      );
      assert.doesNotMatch(cookie[1].split(";").slice(1).join(";"), /HttpOnly/);
      // Anonymous statistics remain independent of the auth capabilities.
      const anonymous = await h.database.pool.query(
        "SELECT has_table_privilege(current_user,'observation','SELECT') AS readable",
      );
      assert.equal(anonymous.rows[0].readable, false);
      for (const sql of [
        "SELECT * FROM app_user",
        "SELECT * FROM auth_session",
        "SELECT * FROM auth_one_time_token",
        "SELECT * FROM observation",
        "SELECT * FROM dashboard",
        "UPDATE app_user SET account_status='disabled'",
        "TRUNCATE auth_session",
      ])
        await assert.rejects(
          h.database.pool.query(sql),
          (e) => e.code === "42501",
        );
      await ctx.client.query(`SET ROLE ${h.pub}`);
      try {
        await assert.rejects(
          ctx.client.query("SELECT auth_credentials('alice')"),
          (e) => e.code === "42501",
        );
      } finally {
        await ctx.client.query("RESET ROLE");
      }
    }),
  ));
test("CSRF, exact origin/host, spoofed headers, strict inputs and disabled accounts", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      await h.verified();
      const s = await h.login();
      for (const extra of [
        { Origin: "https://evil.invalid" },
        { Origin: "" },
        { Host: "evil.invalid", "X-Forwarded-Host": "127.0.0.1:8080" },
        { "Sec-Fetch-Site": "cross-site" },
      ])
        assert.equal(
          (await h.request("/auth/logout", {}, s, extra)).status,
          403,
        );
      for (const extra of [
        { "X-CSRF-Token": "" },
        { "X-CSRF-Token": opaqueToken() },
      ])
        assert.equal(
          (await h.request("/auth/refresh", {}, s, extra)).status,
          403,
        );
      assert.equal((await h.request("/auth/refresh", {})).status, 401);
      assert.equal(
        (
          await h.request("/users/me", undefined, undefined, {
            Authorization: "Bearer forged",
            "X-User-Id": randomUUID(),
            "X-Admin": "true",
          })
        ).status,
        401,
      );
      assert.equal(
        (await h.request("/auth/refresh", { userId: randomUUID() }, s)).status,
        400,
      );
      assert.equal(
        (
          await h.request(
            "/auth/login",
            { identity: "alice", password: PASSWORD },
            { ...s },
            { "X-Forwarded-Proto": "https", "X-Forwarded-For": "1.2.3.4" },
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await h.request("/auth/register", {
            username: "bad",
            email: "bad@example.invalid",
            password: "short",
          })
        ).status,
        400,
      );
      await ctx.client.query("UPDATE app_user SET account_status='disabled'");
      assert.equal((await h.request("/users/me", undefined, s)).status, 401);
      assert.equal(
        (
          await h.request("/auth/login", {
            identity: "alice",
            password: PASSWORD,
          })
        ).status,
        401,
      );
      for (const path of [
        "/dashboards/" + randomUUID() + "/charts",
        "/admin/imports",
      ]) {
        const r = await fetch(
          (await h.request("/users/me")).response.url.replace(
            "/users/me",
            path,
          ),
          { headers: { "X-Admin": "true" } },
        );
        assert.equal(r.status, 404);
      }
    }),
  ));
test("refresh concurrency, absolute expiry, logout and all-session revocation", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      await h.verified();
      let s = await h.login();
      const cap = (
        await ctx.client.query(
          "SELECT absolute_expires_at FROM auth_session WHERE token_hash=$1",
          [digest(s.secret)],
        )
      ).rows[0].absolute_expires_at.toISOString();
      const parallel = await Promise.all([
        h.request("/auth/refresh", {}, s),
        h.request("/auth/refresh", {}, s),
      ]);
      assert.deepEqual(parallel.map((r) => r.status).sort(), [200, 401]);
      assert.equal((await h.request("/users/me", undefined, s)).status, 401);
      s = parallel.find((r) => r.status === 200).session;
      assert.equal(
        (
          await ctx.client.query(
            "SELECT absolute_expires_at FROM auth_session WHERE token_hash=$1",
            [digest(s.secret)],
          )
        ).rows[0].absolute_expires_at.toISOString(),
        cap,
      );
      const other = await h.login();
      assert.equal((await h.request("/auth/logout", {}, s)).status, 204);
      assert.equal((await h.request("/users/me", undefined, s)).status, 401);
      assert.equal(
        (await h.request("/users/me", undefined, other)).status,
        200,
      );
      assert.equal((await h.request("/auth/revoke", {}, other)).status, 204);
      assert.equal(
        (await h.request("/users/me", undefined, other)).status,
        401,
      );
      const expired = await h.login();
      await ctx.client.query(
        "UPDATE auth_session SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day',absolute_expires_at=now()-interval '1 hour' WHERE token_hash=$1",
        [digest(expired.secret)],
      );
      assert.equal(
        (await h.request("/users/me", undefined, expired)).status,
        401,
      );
    }),
  ));
test("one-time purpose, replacement, expiry, reset replay/concurrency and session invalidation", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      const u = await h.register();
      assert.equal(
        (
          await h.request("/auth/reset-password", {
            token: u.token,
            password: NEW_PASSWORD,
          })
        ).status,
        400,
      );
      await h.request("/auth/request-verification", { email: u.address });
      const newVerify = h.take(u.address, "verify_email");
      assert.equal(
        (await h.request("/auth/verify-email", { token: u.token })).status,
        400,
      );
      assert.equal(
        (await h.request("/auth/verify-email", { token: newVerify })).status,
        204,
      );
      const s = await h.login();
      for (const email of [u.address, "unknown@example.invalid"])
        assert.deepEqual(
          (await h.request("/auth/request-password-reset", { email })).body,
          { status: "accepted" },
        );
      const expired = h.take(u.address, "reset_password");
      await ctx.client.query(
        "UPDATE auth_one_time_token SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE token_hash=$1",
        [digest(expired)],
      );
      assert.equal(
        (
          await h.request("/auth/reset-password", {
            token: expired,
            password: NEW_PASSWORD,
          })
        ).status,
        400,
      );
      await h.request("/auth/request-password-reset", { email: u.address });
      const token = h.take(u.address, "reset_password");
      const results = await Promise.all([
        h.request("/auth/reset-password", { token, password: NEW_PASSWORD }),
        h.request("/auth/reset-password", { token, password: NEW_PASSWORD }),
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [204, 400]);
      assert.equal((await h.request("/users/me", undefined, s)).status, 401);
      assert.equal(
        (
          await h.request("/auth/login", {
            identity: "alice",
            password: PASSWORD,
          })
        ).status,
        401,
      );
      await h.login("alice", NEW_PASSWORD);
      assert.equal(
        (
          await h.request("/auth/reset-password", {
            token,
            password: NEW_PASSWORD,
          })
        ).status,
        400,
      );
      assert.ok(
        (
          await ctx.client.query(
            "SELECT count(*)::int AS n FROM auth_one_time_token WHERE consumed_at IS NOT NULL",
          )
        ).rows[0].n >= 3,
      );
    }),
  ));
test("auth guard fails closed after dangerous grants, role membership and function path drift", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      await h.database.assertRole();
      await ctx.client.query(`GRANT SELECT(username) ON app_user TO ${h.role}`);
      await assert.rejects(h.database.assertRole());
      await ctx.client.query(
        `REVOKE SELECT(username) ON app_user FROM ${h.role}`,
      );
      await h.database.assertRole();
      await ctx.client.query(`GRANT wirtschaft_auth_executor TO ${h.role}`);
      await assert.rejects(h.database.assertRole());
      await ctx.client.query(`REVOKE wirtschaft_auth_executor FROM ${h.role}`);
      await ctx.client.query(
        "ALTER FUNCTION auth_credentials(text) SET search_path=public",
      );
      await assert.rejects(h.database.assertRole());
      assert.equal(
        (
          await h.request("/auth/login", {
            identity: "unknown",
            password: PASSWORD,
          })
        ).status,
        503,
      );
    }),
  ));
test("independent per-identity abuse limits and production HTTPS configuration", async () =>
  withDatabase(async (ctx) =>
    harness(
      ctx,
      async (h) => {
        for (let i = 0; i < 5; i++)
          assert.equal(
            (
              await h.request("/auth/login", {
                identity: "unknown",
                password: PASSWORD,
              })
            ).status,
            401,
          );
        const limited = await h.request("/auth/login", {
          identity: "unknown",
          password: PASSWORD,
        });
        assert.equal(limited.status, 429);
        assert.equal(limited.response.headers.get("retry-after"), "300");
        assert.equal(
          (
            await h.request("/auth/login", {
              identity: "another",
              password: PASSWORD,
            })
          ).status,
          401,
        );
        assert.throws(() =>
          authConfig({ AUTH_MODE: "https", AUTH_PUBLIC_ORIGIN: origin }),
        );
        assert.throws(() =>
          authConfig({
            AUTH_MODE: "local",
            AUTH_PUBLIC_ORIGIN: "http://external.invalid",
          }),
        );
        assert.throws(() =>
          authConfig({
            AUTH_MODE: "https",
            AUTH_PUBLIC_ORIGIN: "https://example.invalid",
            AUTH_MAIL_MODE: "memory",
          }),
        );
        const cfg = authConfig({
          AUTH_MODE: "https",
          AUTH_PUBLIC_ORIGIN: "https://example.invalid",
        });
        assert.ok(cfg.secure);
        assert.equal(cfg.sessionCookie, "__Host-wirtschaft_session");
        assert.equal(cfg.csrfCookie, "__Host-wirtschaft_csrf");
      },
      { identityLimit: 5 },
    ),
  ));
test("registration uniqueness races and bounded live sessions", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      const register = {
        username: "alice",
        email: "alice@example.invalid",
        password: PASSWORD,
      };
      const r = await Promise.all([
        h.request("/auth/register", register),
        h.request("/auth/register", register),
      ]);
      assert.deepEqual(
        r.map((x) => x.status),
        [202, 202],
      );
      assert.equal(
        (await ctx.client.query("SELECT count(*)::int n FROM app_user")).rows[0]
          .n,
        1,
      );
      const token = h.take(register.email, "verify_email");
      assert.equal(
        (await h.request("/auth/verify-email", { token })).status,
        204,
      );
      for (let i = 0; i < 7; i++) await h.login();
      assert.equal(
        (
          await ctx.client.query(
            "SELECT count(*)::int n FROM auth_session WHERE revoked_at IS NULL",
          )
        ).rows[0].n,
        5,
      );
    }),
  ));

test("cross-account isolation, fixation defense, legacy sessions and reset versus stale credentials", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      const alice = await h.verified("alice");
      await h.verified("bob");
      const a = await h.login("alice");
      const b = await h.login("bob");
      const mixed = { ...a, csrf: b.csrf };
      assert.equal((await h.request("/auth/revoke", {}, mixed)).status, 403);
      assert.equal((await h.request("/auth/logout", {}, a)).status, 204);
      assert.equal((await h.request("/users/me", undefined, b)).status, 200);
      const replacement = await h.request(
        "/auth/login",
        { identity: "bob", password: PASSWORD },
        b,
      );
      assert.equal(replacement.status, 200);
      assert.equal((await h.request("/users/me", undefined, b)).status, 401);
      const old = (
        await ctx.client.query(
          "SELECT id,password_hash FROM app_user WHERE username='alice'",
        )
      ).rows[0];
      await h.request("/auth/request-password-reset", { email: alice.address });
      const token = h.take(alice.address, "reset_password");
      assert.equal(
        (
          await h.request("/auth/reset-password", {
            token,
            password: NEW_PASSWORD,
          })
        ).status,
        204,
      );
      const stale = await h.database.call(
        "auth_create_session(uuid,text,text,text)",
        [
          old.id,
          old.password_hash,
          digest(opaqueToken()),
          digest(opaqueToken()),
        ],
      );
      assert.equal(stale, null);
      const nullHash = await h.database.call(
        "auth_create_session(uuid,text,text,text)",
        [old.id, null, digest(opaqueToken()), digest(opaqueToken())],
      );
      assert.equal(nullHash, null);
      const legacy = opaqueToken();
      await ctx.client.query(
        "INSERT INTO auth_session(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')",
        [old.id, digest(legacy)],
      );
      assert.equal(
        (
          await h.request("/users/me", undefined, {
            cookie: "wirtschaft_session=" + legacy,
            csrf: opaqueToken(),
          })
        ).status,
        401,
      );
    }),
  ));

test("real HTTP auth capacity is independent; malformed/media/size abuse fails before identity mutation", async () =>
  withDatabase(async (ctx) =>
    harness(
      ctx,
      async (h) => {
        const base = (await h.request("/users/me")).response.url.replace(
          "/api/v1/users/me",
          "",
        );
        const hdr = { Host: new URL(base).host, Origin: base };
        const malformed = await rawRequest(base + "/api/v1/auth/register", {
          method: "POST",
          headers: { ...hdr, "Content-Type": "application/json" },
          body: "{",
        });
        assert.equal(malformed.status, 400);
        const large = await rawRequest(base + "/api/v1/auth/login", {
          method: "POST",
          headers: { ...hdr, "Content-Type": "application/json" },
          body: JSON.stringify({ padding: "x".repeat(20000) }),
        });
        assert.equal(large.status, 413);
        const unsupported = await rawRequest(base + "/api/v1/auth/login", {
          method: "POST",
          headers: { ...hdr, "Content-Type": "text/plain" },
          body: "{}",
        });
        assert.equal(unsupported.status, 415);
        assert.equal((await h.request("/users/me")).status, 429);
        const stats = await fetch(base + "/api/v1/series");
        assert.equal(stats.status, 200);
        assert.equal(
          (await ctx.client.query("SELECT count(*)::int n FROM app_user"))
            .rows[0].n,
          0,
        );
      },
      { maximum: 4 },
    ),
  ));

test("owner export excludes credentials and other owners; closure requires password and CSRF and immediately invalidates sessions, tokens and public shares", async () =>
  withDatabase(async (ctx) =>
    harness(ctx, async (h) => {
      await h.verified("alice");
      await h.verified("bob");
      const a = await h.login("alice"),
        b = await h.login("bob");
      const alice = (await h.request("/users/me", undefined, a)).body,
        bob = (await h.request("/users/me", undefined, b)).body;
      const aid = (
        await ctx.client.query(
          "INSERT INTO dashboard(owner_user_id,title,visibility) VALUES($1,'Alice private','public') RETURNING id",
          [alice.id],
        )
      ).rows[0].id;
      await ctx.client.query(
        "INSERT INTO dashboard(owner_user_id,title) VALUES($1,'Bob private')",
        [bob.id],
      );
      assert.equal(
        (await h.request("/auth/export-account", { section: "account" }))
          .status,
        401,
      );
      assert.equal(
        (
          await h.request("/auth/export-account", { section: "account" }, a, {
            "X-CSRF-Token": "bad",
          })
        ).status,
        403,
      );
      assert.equal(
        (await h.request("/auth/export-account", { section: "passwords" }, a))
          .status,
        400,
      );
      const account = await h.request(
        "/auth/export-account",
        { section: "account" },
        a,
      );
      assert.equal(account.status, 200);
      assert.equal(account.body.items[0].username, "alice");
      assert.ok(
        !/password|token_hash|csrfHash|argon2/i.test(
          JSON.stringify(account.body),
        ),
      );
      const exports = await h.request(
        "/auth/export-account",
        { section: "dashboards" },
        a,
      );
      assert.equal(exports.status, 200);
      assert.equal(exports.body.items.length, 1);
      assert.equal(exports.body.items[0].id, aid);
      assert.ok(!JSON.stringify(exports.body).includes("Bob private"));
      assert.equal(
        (await h.request("/auth/close-account", { password: NEW_PASSWORD }, a))
          .status,
        401,
      );
      assert.equal(
        (
          await h.request("/auth/close-account", { password: PASSWORD }, a, {
            "X-CSRF-Token": "bad",
          })
        ).status,
        403,
      );
      assert.equal(
        (await h.request("/auth/close-account", { password: PASSWORD }, a))
          .status,
        204,
      );
      assert.equal((await h.request("/users/me", undefined, a)).status, 401);
      assert.equal((await h.request("/users/me", undefined, b)).status, 200);
      assert.equal(
        (
          await h.request("/auth/login", {
            identity: "alice",
            password: PASSWORD,
          })
        ).status,
        401,
      );
      const state = (
        await ctx.client.query(
          "SELECT account_status,closed_at FROM app_user WHERE id=$1",
          [alice.id],
        )
      ).rows[0];
      assert.equal(state.account_status, "disabled");
      assert.ok(state.closed_at);
      // Retained personal evidence is unchanged. Closure is a deletion request, not a claim of erasure.
      assert.equal(
        (
          await ctx.client.query("SELECT title FROM dashboard WHERE id=$1", [
            aid,
          ])
        ).rows[0].title,
        "Alice private",
      );
      assert.equal(
        (await h.request("/auth/export-account", { section: "dashboards" }, a))
          .status,
        401,
      );
      await assert.rejects(h.database.pool.query("SELECT * FROM dashboard"), {
        code: "42501",
      });
    }),
  ));
