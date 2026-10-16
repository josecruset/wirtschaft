import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { withDatabase } from "./helpers.mjs";
import { provisionAuth } from "../provision-auth.mjs";
import { rollback } from "../migrate.mjs";
const require = createRequire(import.meta.url);
const { AuthDatabase } = require("../../apps/api/dist/auth/database");
const {
  DurableMailDispatcher,
  sealMail,
  unsealMail,
} = require("../../apps/api/dist/auth/outbox");
const {
  hashPassword,
  opaqueToken,
  digest,
} = require("../../apps/api/dist/auth/crypto");
const origin = "https://wirtschaft.example.invalid";
async function harness(run) {
  await withDatabase(async (ctx) => {
    const role = "mail_" + randomUUID().replaceAll("-", "");
    ctx.roles.push(role);
    await provisionAuth(ctx.url, role, "mail-fixture-not-a-secret");
    const url = new URL(ctx.url);
    url.username = role;
    url.password = "mail-fixture-not-a-secret";
    let db = new AuthDatabase(url.toString(), ctx.schema);
    const key = randomBytes(32),
      config = { publicOrigin: origin, mailMode: "smtp", outboxKey: key },
      phc = await hashPassword("Synthetic-Outbox-Password-2026");
    const register = async (name = "alice", sealedOverride) => {
      const secret = opaqueToken(),
        message = {
          to: name + "@example.invalid",
          purpose: "verify_email",
          link: origin + "/#verify=" + secret,
          expiresAt: Date.now() + 86400000,
        };
      const sealed = sealedOverride ?? sealMail(message, key);
      const created = await db.call(
        "auth_mail_register(text,text,text,text,text)",
        [name, message.to, phc, digest(secret), sealed],
      );
      return { secret, message, created };
    };
    try {
      await run({
        ctx,
        get db() {
          return db;
        },
        key,
        config,
        register,
        phc,
        restart: async () => {
          await db.close();
          db = new AuthDatabase(url.toString(), ctx.schema);
          return db;
        },
      });
    } finally {
      await db.close();
    }
  });
}
test("mail/account/token enqueue is atomic, encrypted, isolated and restart-safe with retry and leased concurrency", async () => {
  await harness(async (h) => {
    await assert.rejects(h.register("bad", "invalid"));
    assert.equal(
      (
        await h.ctx.client.query(
          "SELECT count(*)::int n FROM app_user WHERE username='bad'",
        )
      ).rows[0].n,
      0,
    );
    const a = await h.register();
    assert.equal(a.created, true);
    const rows = (await h.ctx.client.query("SELECT * FROM auth_mail_outbox"))
      .rows;
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(a.secret));
    assert.ok(!JSON.stringify(rows).includes(a.message.to));
    await assert.rejects(h.db.pool.query("SELECT * FROM auth_mail_outbox"), {
      code: "42501",
    });
    await assert.rejects(h.db.pool.query("SELECT auth_mail_sweep()"), {
      code: "42501",
    });
    const leases = [randomUUID(), randomUUID()];
    const claims = await Promise.all(
      leases.map((l) => h.db.call("auth_mail_claim(uuid)", [l])),
    );
    assert.equal(claims.filter(Boolean).length, 1);
    const index = claims.findIndex(Boolean),
      claimed = claims[index];
    assert.equal(unsealMail(claimed, h.key, origin).link, a.message.link);
    assert.throws(() =>
      unsealMail({ ...claimed, tokenHash: "0".repeat(64) }, h.key, origin),
    );
    assert.throws(() => unsealMail(claimed, randomBytes(32), origin));
    assert.equal(
      await h.db.call("auth_mail_finish(uuid,uuid,boolean,text)", [
        claimed.id,
        randomUUID(),
        true,
        null,
      ]),
      false,
    );
    assert.equal(
      await h.db.call("auth_mail_finish(uuid,uuid,boolean,text)", [
        claimed.id,
        leases[index],
        false,
        "untrusted provider details",
      ]),
      true,
    );
    let row = (await h.ctx.client.query("SELECT * FROM auth_mail_outbox"))
      .rows[0];
    assert.equal(row.state, "queued");
    assert.equal(row.error_code, "provider_unavailable");
    assert.ok(Date.parse(row.next_attempt_at) > Date.now() + 25000);
    await h.restart();
    const delivered = [];
    const dispatcher = new DurableMailDispatcher(
      h.db,
      { send: async (m) => delivered.push(m) },
      h.config,
    );
    assert.equal(await dispatcher.runOnce(), false);
    await h.ctx.client.query(
      "UPDATE auth_mail_outbox SET next_attempt_at=clock_timestamp()-interval '1 second'",
    );
    assert.equal(await dispatcher.runOnce(), true);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].to, a.message.to);
    row = (await h.ctx.client.query("SELECT * FROM auth_mail_outbox")).rows[0];
    assert.equal(row.state, "accepted");
    assert.equal(row.attempts, 2);
    assert.equal(row.ciphertext, null);
    assert.equal(row.token_hash, null);
    await rollback(h.ctx.url, "0014_account_controls.sql");
    await assert.rejects(
      rollback(h.ctx.url, "0013_auth_mail_outbox.sql"),
      /Retained mail receipts/,
    );
    await dispatcher.close();
  });
});
test("crashed leases recover with stable message ID; consumed tokens expire and exhausted/payload failures erase ciphertext", async () => {
  await harness(async (h) => {
    const a = await h.register();
    const first = await h.db.call("auth_mail_claim(uuid)", [randomUUID()]);
    const message = unsealMail(first, h.key, origin);
    await h.ctx.client.query(
      "UPDATE auth_mail_outbox SET lease_until=clock_timestamp()-interval '1 second'",
    );
    await h.restart();
    const delivered = [];
    const dispatcher = new DurableMailDispatcher(
      h.db,
      { send: async (m) => delivered.push(m) },
      h.config,
    );
    assert.equal(await dispatcher.runOnce(), true);
    assert.equal(delivered[0].messageId, message.messageId);
    const b = await h.register("bob");
    await h.db.call("auth_consume_token(text,text,text)", [
      digest(b.secret),
      "verify_email",
      null,
    ]);
    assert.equal(await dispatcher.runOnce(), false);
    assert.equal(
      (
        await h.ctx.client.query(
          "SELECT count(*)::int n FROM auth_mail_outbox WHERE state='expired' AND ciphertext IS NULL AND token_hash IS NULL",
        )
      ).rows[0].n,
      1,
    );
    await h.register("carol");
    await h.ctx.client.query(
      "UPDATE auth_mail_outbox SET attempts=7 WHERE state='queued'",
    );
    const failing = new DurableMailDispatcher(
      h.db,
      {
        send: async () => {
          throw Error("SECRET PROVIDER ERROR");
        },
      },
      h.config,
    );
    assert.equal(await failing.runOnce(), true);
    let row = (
      await h.ctx.client.query(
        "SELECT * FROM auth_mail_outbox WHERE state='failed'",
      )
    ).rows[0];
    assert.equal(row.attempts, 8);
    assert.equal(row.ciphertext, null);
    await h.register("david");
    await h.ctx.client.query(
      "UPDATE auth_mail_outbox SET ciphertext=regexp_replace(ciphertext,':[^:]+$',':'||repeat('A',120)) WHERE state='queued'",
    );
    assert.equal(await dispatcher.runOnce(), true);
    row = (
      await h.ctx.client.query(
        "SELECT * FROM auth_mail_outbox WHERE error_code='payload_invalid'",
      )
    ).rows[0];
    assert.equal(row.ciphertext, null);
    assert.equal(delivered.length, 1);
    await failing.close();
    await dispatcher.close();
    assert.ok(a.created);
  });
});
test("persistent global capacity is enumeration-safe, bounded across restarts and throttles token replacement", async () => {
  await harness(async (h) => {
    const a = await h.register();
    for (let i = 0; i < 4; i++) {
      const secret = opaqueToken(),
        m = {
          ...a.message,
          purpose: "reset_password",
          link: origin + "/#reset=" + secret,
          expiresAt: Date.now() + 1800000,
        };
      const issued = await h.db.call("auth_mail_issue(text,text,text,text)", [
        a.message.to,
        m.purpose,
        digest(secret),
        sealMail(m, h.key),
      ]);
      assert.equal(issued, i < 2);
    }
    const count = (
      await h.ctx.client.query("SELECT count(*)::int n FROM auth_mail_outbox")
    ).rows[0].n;
    assert.equal(count, 3);
    // Only terminal anonymous monitoring receipts populate this synthetic daily-capacity fixture.
    await h.ctx.client.query(
      "INSERT INTO auth_mail_outbox(purpose,state,expires_at,finished_at) SELECT 'verify_email','accepted',clock_timestamp(),clock_timestamp() FROM generate_series(1,97)",
    );
    await h.restart();
    await assert.rejects(h.register("newperson"));
    await assert.rejects(h.register("alice"));
    assert.equal(
      (
        await h.ctx.client.query(
          "SELECT count(*)::int n FROM app_user WHERE username='newperson'",
        )
      ).rows[0].n,
      0,
    );
    await h.ctx.client.query(
      "UPDATE auth_mail_outbox SET created_at=clock_timestamp()-interval '8 days',finished_at=clock_timestamp()-interval '8 days' WHERE state='accepted'",
    );
    assert.equal((await h.register("newperson")).created, true);
    assert.equal(
      (
        await h.ctx.client.query(
          "SELECT count(*)::int n FROM auth_mail_outbox WHERE state='accepted'",
        )
      ).rows[0].n,
      0,
    );
  });
});
