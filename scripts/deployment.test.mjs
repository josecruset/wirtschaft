import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, chmod, readFile, stat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fixture } from "../deployment/test-fixture.mjs";
import {
  configuration,
  outside,
  uniqueOutput,
  ROOT,
} from "../deployment/lib.mjs";
import { rollbackPlan, hashLedger } from "../deployment/plan.mjs";
import { renderProxy } from "../deployment/proxy.mjs";
import { verifyBackup, encryptArchive } from "../deployment/backup.mjs";
test("protected release rejects placeholders, ambiguous fields and credential permissions", async () => {
  const f = await fixture();
  try {
    assert.equal((await configuration(f.env)).DB_NAME, "wirtschaft_stage_test");
    const original = await readFile(f.env, "utf8");
    for (const content of [
      original + "DB_USER=other\n",
      original.replace(/API_IMAGE=.*/, "API_IMAGE=mutable:latest"),
      original.replace("APP_UID=" + f.e.APP_UID, "APP_UID=0"),
    ]) {
      await writeFile(f.env, content);
      await assert.rejects(configuration(f.env));
    }
    await writeFile(f.env, original);
    await chmod(join(f.e.SECRET_DIR, "api_url"), 0o644);
    await assert.rejects(configuration(f.env));
    assert.throws(() => outside(join(ROOT, "secret")));
    await assert.rejects(uniqueOutput(join(ROOT, "archive.wbackup")));
  } finally {
    await f.cleanup();
  }
});
test("proxy inputs cannot inject directives and all HTTPS routes inherit access gate", async () => {
  const input = {
    httpListen: "8081",
    httpsListen: "8443",
    certificate: "/tls/cert.pem",
    certificateKey: "/tls/private.key",
    authFile: "/tls/auth",
    upstreamPort: 8080,
  };
  const text = await renderProxy(input);
  assert.match(text, /auth_basic "Private/);
  assert.doesNotMatch(text, /auth_basic off|@@/);
  assert.match(text, /proxy_set_header Authorization ""/);
  await assert.rejects(
    renderProxy({ ...input, certificate: "/tls/x; auth_basic off;" }),
  );
  await assert.rejects(
    renderProxy({ ...input, httpsListen: "8443; return 200" }),
  );
});
test("rollback needs exact retained ledger and reviewed compatible release", () => {
  const current = {
    commit: "a".repeat(40),
    ledger: [{ name: "0010", checksum: "b".repeat(64) }],
  };
  const previous = {
    commit: "b".repeat(40),
    images: Object.fromEntries(
      ["api", "worker", "migrate", "web"].map((n) => [
        n,
        "registry.invalid/" + n + "@sha256:" + "c".repeat(64),
      ]),
    ),
  };
  const approval = {
    from: current.commit,
    to: previous.commit,
    schemaChecksum: hashLedger(current.ledger),
    compatible: true,
    ownerApprovalReference: "review-123",
  };
  assert.equal(rollbackPlan(current, previous, approval).execute, false);
  for (const patch of [
    { compatible: false },
    { schemaChecksum: "wrong" },
    { ownerApprovalReference: "" },
  ])
    assert.throws(() =>
      rollbackPlan(current, previous, { ...approval, ...patch }),
    );
  assert.throws(() =>
    rollbackPlan(
      current,
      { ...previous, images: { ...previous.images, api: "latest" } },
      approval,
    ),
  );
});
test("invalid backup and runtime inputs fail closed without disclosing credentials", async () => {
  const f = await fixture();
  try {
    const file = join(f.dir, "invalid.wbackup");
    await writeFile(file, Buffer.alloc(100000), { mode: 0o600 });
    await assert.rejects(verifyBackup(f.e, file), /Unknown backup format/);
    const r = spawnSync(process.execPath, ["deployment/runtime.cjs", "api"], {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://private:secret@invalid/db",
      },
    });
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stderr, /private|secret@/);
    const plan = spawnSync(
      process.execPath,
      ["deployment/plan.mjs", "deploy", f.env, "--execute"],
      { encoding: "utf8" },
    );
    assert.equal(plan.status, 1);
  } finally {
    await f.cleanup();
  }
});

test("inventory requires explicit authorization marker before any host inspection", () => {
  const r = spawnSync("bash", ["deployment/inventory-host.sh"], {
    encoding: "utf8",
  });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /Separate owner authorization/);
});

test("archive publication rejects stream/validation failure and never overwrites an existing backup", async () => {
  const f = await fixture();
  try {
    const file = join(f.e.BACKUP_DIR, "atomic.wbackup"),
      header = {
        format: 1,
        commit: f.e.RELEASE_SHA,
        database: f.e.DB_NAME,
        bootstrapUser: f.e.DB_USER,
        roles: "synthetic-only",
        snapshot: { ledger: [{ name: "synthetic" }] },
      };
    const good = async function* () {
      yield Buffer.from("Synthetic archive stream, not a PostgreSQL fixture");
    };
    const broken = async function* () {
      yield Buffer.alloc(100000);
      throw new Error("synthetic stream failure");
    };
    await assert.rejects(
      encryptArchive(f.e, file, header, broken(), async () => {}),
      /stream failure/,
    );
    await assert.rejects(stat(file), { code: "ENOENT" });
    assert.deepEqual(await readdir(f.e.BACKUP_DIR), []);
    await assert.rejects(
      encryptArchive(f.e, file, header, good(), async () => {
        throw new Error("synthetic metadata drift");
      }),
      /metadata drift/,
    );
    await assert.rejects(stat(file), { code: "ENOENT" });
    assert.deepEqual(await readdir(f.e.BACKUP_DIR), []);
    await encryptArchive(f.e, file, header, good(), async () => {});
    await verifyBackup(f.e, file);
    const saved = await readFile(file);
    await assert.rejects(
      encryptArchive(f.e, file, header, good(), async () => {}),
      { code: "EEXIST" },
    );
    assert.deepEqual(await readFile(file), saved);
    assert.deepEqual(await readdir(f.e.BACKUP_DIR), ["atomic.wbackup"]);
  } finally {
    await f.cleanup();
  }
});
