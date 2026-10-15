// Local isolated acceptance only. Never SSH, real DNS, certificates or source data.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile, readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { fixture } from "../deployment/test-fixture.mjs";
import {
  capture,
  compose,
  docker,
  localDocker,
  configuration,
} from "../deployment/lib.mjs";
import { renderProxy } from "../deployment/proxy.mjs";
import {
  backup,
  verifyBackup,
  restoreDrill,
  snapshot,
} from "../deployment/backup.mjs";
import { hashLedger, rollbackPlan } from "../deployment/plan.mjs";
localDocker();
const pgImage = JSON.parse(
  capture("docker", ["image", "inspect", "postgres:17-bookworm"]),
)[0].RepoDigests[0];
const f = await fixture({ POSTGRES_IMAGE: pgImage });
const { e } = f,
  override = join(f.dir, "test-override.json"),
  proxy = e.COMPOSE_PROJECT_NAME + "-proxy";
const dc = (args, options = {}) => {
  const r = spawnSync("docker", [...compose(e, []), "-f", override, ...args], {
    env: { ...process.env, ...e },
    encoding: "utf8",
    timeout: 240000,
    maxBuffer: 4 * 1024 * 1024,
    ...options,
  });
  if (r.status !== 0)
    throw new Error("Synthetic local Compose failure: " + r.stderr);
  return r.stdout;
};
const sql = (text) =>
  dc(
    [
      "exec",
      "-T",
      "db",
      "sh",
      "-c",
      'exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ],
    { input: text },
  );
let started = false,
  proxyStarted = false;
try {
  await writeFile(
    override,
    JSON.stringify({
      services: {
        importer: { image: "wirtschaft/worker:local", pull_policy: "never" },
        ...Object.fromEntries(
          ["api", "worker", "migrate", "web"].map((n) => [
            n,
            { image: "wirtschaft/" + n + ":local", pull_policy: "never" },
          ]),
        ),
        web: {
          image: "wirtschaft/web:local",
          pull_policy: "never",
          ports: ["127.0.0.1::8443", "127.0.0.1::8081"],
        },
      },
    }),
  );
  await configuration(f.env);
  dc(["config", "--quiet"]);
  started = true;
  dc(["up", "-d", "--wait", "--wait-timeout", "180"]);
  console.log("Staging: standalone manifest and file-based bootstrap healthy");
  dc(["run", "--rm", "--no-deps", "migrate"]);
  const before = snapshot(e);
  assert.equal(before.ledger.length, 10);
  // Native database authorization, independent of edge and HTTP identity.
  assert.equal(
    sql(`SET ROLE ${e.WORKER_DB_USER}; SELECT 1; RESET ROLE;`).trim(),
    "SET\n1\nRESET",
  );
  for (const role of [e.WORKER_DB_USER, e.IMPORTER_DB_USER]) {
    assert.throws(() => sql(`SET ROLE ${role}; SELECT * FROM app_user;`));
    assert.throws(() => sql(`SET ROLE ${role}; SELECT * FROM dashboard;`));
  }
  for (const role of ["worker", "importer"]) {
    const code = `const pg=require('pg'),fs=require('fs'),a=require('node:assert/strict'); (async()=>{const c=new pg.Client({connectionString:fs.readFileSync('/run/secrets/${role}_url','utf8').trim()});await c.connect();await c.query('SELECT 1');for(const q of ['SELECT * FROM app_user','SELECT * FROM dashboard','SET ROLE ${e.DB_USER}'])await a.rejects(c.query(q),{code:'42501'});await c.end()})().catch(()=>process.exit(1));`;
    dc(
      role === "worker"
        ? ["exec", "-T", "worker", "node", "-e", code]
        : [
            "run",
            "--rm",
            "--no-deps",
            "--entrypoint",
            "node",
            "importer",
            "-e",
            code,
          ],
    );
  }
  assert.equal(
    sql(
      `SELECT count(*) FROM pg_roles WHERE rolname IN ('${e.WORKER_DB_USER}','${e.IMPORTER_DB_USER}') AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreatedb AND NOT rolcreaterole;`,
    ).trim(),
    "2",
  );
  for (const n of ["api", "worker", "migrate"]) {
    const id = dc(["ps", "-aq", n]).trim();
    const env = JSON.parse(docker(e, ["inspect", id]))[0].Config.Env;
    assert.ok(
      !env.some((s) => /^(?:[A-Z_]*DATABASE_URL|[A-Z_]*DB_PASSWORD)=/.test(s)),
    );
  }
  // Keep all data synthetic. Only this new dedicated _test DB is modified.
  const require = createRequire(
    new URL("../apps/api/package.json", import.meta.url),
  );
  const { hashPassword } = require("./dist/auth/crypto.js");
  const hash = await hashPassword("Synthetic-PhaseA-Password-2026");
  assert.match(hash, /^\$argon2id\$/);
  sql(
    `INSERT INTO app_user(username,email,password_hash,email_verified_at) VALUES ('phasea_fixture','phasea@example.invalid','${hash}',now());`,
  );
  const tls = join(f.dir, "tls");
  await mkdir(tls, { mode: 0o755 });
  capture("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    join(tls, "private.key"),
    "-out",
    join(tls, "cert.pem"),
    "-days",
    "1",
    "-subj",
    "/CN=wirtschaft.cruset.com",
    "-addext",
    "subjectAltName=DNS:wirtschaft.cruset.com",
  ]);
  const edgePassword = "Synthetic-Edge-" + randomBytes(12).toString("hex");
  const crypt = capture("openssl", ["passwd", "-6", "-stdin"], {
    input: edgePassword + "\n",
  }).trim();
  await writeFile(join(tls, "auth"), "phasea:" + crypt + "\n", { mode: 0o644 });
  const proxyText = await renderProxy({
    httpListen: "8081",
    httpsListen: "8443",
    certificate: "/tls/cert.pem",
    certificateKey: "/tls/private.key",
    authFile: "/tls/auth",
    upstreamPort: 8080,
  });
  await writeFile(
    join(tls, "nginx.conf"),
    `pid /tmp/phasea-nginx.pid; events {} http { ${proxyText} }`,
  );
  const webID = dc(["ps", "-q", "web"]).trim();
  const proxyArgs = [
    "--user",
    "0",
    "--network",
    "container:" + webID,
    "--mount",
    `type=bind,src=${tls},dst=/tls,readonly`,
    "wirtschaft/web:local",
    "nginx",
    "-c",
    "/tls/nginx.conf",
  ];
  docker(e, ["run", "--rm", ...proxyArgs, "-t"]);
  docker(e, ["run", "-d", "--name", proxy, ...proxyArgs, "-g", "daemon off;"]);
  proxyStarted = true;
  const port = dc(["port", "web", "8443"]).trim().split(":").at(-1);
  const httpPort = dc(["port", "web", "8081"]).trim().split(":").at(-1);
  const headers = join(f.dir, "headers"),
    body = join(f.dir, "response");
  // Credentials in a protected curl config, never process argv/logs.
  const curlConfig = join(f.dir, "curl.conf");
  await writeFile(curlConfig, `user = "phasea:${edgePassword}"\n`, {
    mode: 0o600,
  });
  const request = (
    path,
    { auth = false, method = "GET", data, extra = [] } = {},
  ) => {
    const code = capture("curl", [
      "--silent",
      "--show-error",
      "--noproxy",
      "*",
      "--max-time",
      "15",
      "--cacert",
      join(tls, "cert.pem"),
      "--connect-to",
      `wirtschaft.cruset.com:443:127.0.0.1:${port}`,
      ...(auth ? ["--config", curlConfig] : []),
      "-D",
      headers,
      "-o",
      body,
      "-w",
      "%{http_code}",
      "-X",
      method,
      ...(data
        ? [
            "-H",
            "Content-Type: application/json",
            "--data",
            JSON.stringify(data),
          ]
        : []),
      ...extra,
      "https://wirtschaft.cruset.com" + path,
    ]);
    return Number(code);
  };
  let edgeReady = false;
  for (let i = 0; i < 30; i++) {
    try {
      edgeReady = request("/api/v1/health") === 401;
      if (edgeReady) break;
    } catch {
      /* Proxy process may still be binding its local listener. */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(edgeReady, true, "local HTTPS proxy readiness");
  for (const path of [
    "/",
    "/api/v1/health",
    "/api/v1/openapi.json",
    "/healthz",
    "/assets/test.js",
    "/api/v1/dashboards",
    "/api/v1/public/dashboards/test",
  ])
    assert.equal(request(path), 401, path);
  assert.equal(
    request("/api/v1/health", {
      extra: ["--user", "phasea:deliberately-invalid-fixture"],
    }),
    401,
  );
  assert.equal(request("/api/v1/health", { auth: true }), 200);
  assert.equal(
    request("/api/v1/users/me", {
      auth: true,
      extra: [
        "-H",
        "X-User-Id: 00000000-0000-4000-8000-000000000001",
        "-H",
        "X-Admin: true",
      ],
    }),
    401,
  );
  assert.equal(
    request("/api/v1/auth/register", {
      auth: true,
      method: "POST",
      data: {
        username: "blocked_fixture",
        email: "blocked@example.invalid",
        password: "Synthetic-PhaseA-Password-2026",
      },
      extra: ["-H", "Origin: https://wirtschaft.cruset.com"],
    }),
    503,
  );
  assert.equal(
    sql(
      "SELECT count(*) FROM app_user WHERE email='blocked@example.invalid';",
    ).trim(),
    "0",
  );
  assert.equal(
    request("/api/v1/auth/login", {
      auth: true,
      method: "POST",
      data: {
        identity: "phasea_fixture",
        password: "Synthetic-PhaseA-Password-2026",
      },
      extra: ["-H", "Origin: https://attacker.invalid"],
    }),
    403,
  );
  assert.equal(
    request("/api/v1/auth/login", {
      auth: true,
      method: "POST",
      data: {
        identity: "phasea_fixture",
        password: "Synthetic-PhaseA-Password-2026",
      },
      extra: [
        "-H",
        "Origin: https://wirtschaft.cruset.com",
        "-H",
        "X-Forwarded-Proto: http",
        "-H",
        "Forwarded: proto=http",
      ],
    }),
    200,
  );
  const cookies = await readFile(headers, "utf8");
  assert.match(cookies, /set-cookie: __Host-[^\r\n]*Secure[^\r\n]*/i);
  assert.match(cookies, /HttpOnly/i);
  assert.match(cookies, /SameSite=Lax/i);
  assert.doesNotMatch(cookies, /Domain=/i);
  const redirect = capture("curl", [
    "--silent",
    "--noproxy",
    "*",
    "--connect-to",
    `wirtschaft.cruset.com:80:127.0.0.1:${httpPort}`,
    "-D",
    "-",
    "-o",
    "/dev/null",
    "http://wirtschaft.cruset.com/api/v1/health",
  ]);
  assert.match(redirect, /308/);
  assert.match(
    redirect,
    /Location: https:\/\/wirtschaft.cruset.com\/api\/v1\/health/i,
  );
  const logs = docker(e, ["logs", proxy]);
  assert.doesNotMatch(
    logs,
    /phasea:|phasea_fixture|Synthetic-|Authorization:|GET \/api/,
  );
  console.log(
    "Staging: Nginx syntax, local TLS, all-route gate, denied ownership, disabled signup and Secure cookies passed",
  );
  dc(["stop", "api", "worker"]);
  const archive = join(e.BACKUP_DIR, "synthetic.wbackup");
  await backup(e, archive);
  const verified = await verifyBackup(e, archive);
  assert.equal(verified.header.snapshot.counts.app_user, 1);
  const corrupted = join(e.BACKUP_DIR, "corrupted.wbackup"),
    bytes = await readFile(archive);
  bytes[bytes.length - 20] ^= 1;
  await writeFile(corrupted, bytes, { mode: 0o600 });
  await assert.rejects(verifyBackup(e, corrupted));
  await assert.rejects(restoreDrill(e, corrupted));
  const wrong = join(f.dir, "wrong.key");
  await writeFile(wrong, randomBytes(32).toString("hex"), { mode: 0o600 });
  await assert.rejects(verifyBackup({ ...e, BACKUP_KEY_FILE: wrong }, archive));
  const restored = await restoreDrill(e, archive);
  assert.equal(restored.restored, true);
  const previous = {
    commit: "b".repeat(40),
    images: Object.fromEntries(
      ["api", "worker", "migrate", "web"].map((n) => [
        n,
        e[n.toUpperCase() + "_IMAGE"],
      ]),
    ),
  };
  const current = {
    commit: e.RELEASE_SHA,
    ledger: verified.header.snapshot.ledger,
  };
  assert.equal(
    rollbackPlan(current, previous, {
      from: current.commit,
      to: previous.commit,
      compatible: true,
      schemaChecksum: hashLedger(current.ledger),
      ownerApprovalReference: "synthetic-local-drill",
    }).execute,
    false,
  );
  dc(["up", "-d", "--no-deps", "--wait", "api", "worker"]);
  assert.equal(request("/api/v1/health", { auth: true }), 200);
  console.log(
    "Staging: authenticated encrypted backup, corruption/wrong-key denial, exact isolated restore and rollback plan passed",
  );
} catch (error) {
  if (started)
    console.error(
      dc(["logs", "--tail", "30", "migrate", "api", "worker", "web"]),
    );
  throw error;
} finally {
  if (proxyStarted) docker(e, ["rm", "-f", proxy]);
  if (started) dc(["down", "--remove-orphans", "--volumes"]); // Only this freshly created synthetic project.
  await f.cleanup();
}
