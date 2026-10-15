// Isolated LOCAL acceptance only: no SSH, real DNS, real certificates or user data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixture } from "../deployment/test-fixture.mjs";
import { capture, compose, docker, localDocker } from "../deployment/lib.mjs";
import { traefikConfiguration } from "../deployment/traefik.mjs";

localDocker();
const f = await fixture({ PROXY_MODE: "traefik", STAGING_WEB_PORT: "0" });
const { e } = f,
  project = e.COMPOSE_PROJECT_NAME,
  proxy = project + "-traefik",
  network = project + "-proxy",
  outsider = project + "-outsider",
  override = join(f.dir, "echo.json"),
  tls = join(f.dir, "tls"),
  image =
    process.env.TRAEFIK_TEST_IMAGE ||
    "traefik:v3.6@sha256:31267173a15b4944e797a76ffd9c419707c8d8b32fe5b610f80cd0cfa05f372d";
const dc = (args) => docker(e, [...compose(e, []), "-f", override, ...args]);
let edgeCreated = false,
  outsiderCreated = false,
  proxyCreated = false,
  webStarted = false;
try {
  await mkdir(tls, { mode: 0o700 });
  await mkdir(join(tls, "dynamic"), { mode: 0o700 });
  capture("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    join(tls, "key.pem"),
    "-out",
    join(tls, "cert.pem"),
    "-days",
    "1",
    "-subj",
    "/CN=wirtschaft.cruset.com",
    "-addext",
    "subjectAltName=DNS:wirtschaft.cruset.com",
  ]);
  // Deliberately public synthetic SHA1 fixture, NEVER use this as a real password.
  const password = "Synthetic-Traefik-Password",
    hash = "{SHA}" + createHash("sha1").update(password).digest("base64");
  await writeFile(join(tls, "auth"), "fixture:" + hash + "\n", { mode: 0o600 });
  const config = traefikConfiguration({
    project,
    httpEntryPoint: "fixture-http",
    httpsEntryPoint: "fixture-https",
    certificateResolver: null,
    authFile: "/tls/auth",
  });
  config.tls.certificates = [
    { certFile: "/tls/cert.pem", keyFile: "/tls/key.pem" },
  ];
  // Publish complete provider snapshots. writeFile on the watched file truncates
  // it first: a concurrent provider read can drop both routing and certificates.
  const publish = async () => {
    const next = join(tls, "wirtschaft.next");
    await writeFile(next, JSON.stringify(config), { mode: 0o600 });
    // Publish inside the local Docker VM so Linux inotify also observes the
    // rename on macOS shared mounts. Traefik keeps its own mount read-only.
    docker(e, [
      "run",
      "--rm",
      "--network",
      "none",
      "--user",
      e.APP_UID + ":" + e.APP_GID,
      "--mount",
      `type=bind,src=${tls},dst=/tls`,
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges:true",
      "--entrypoint",
      "node",
      "wirtschaft/worker:local",
      "-e",
      "require('fs').renameSync('/tls/wirtschaft.next','/tls/dynamic/wirtschaft.yaml')",
    ]);
  };
  await publish();
  const echo =
    "require('http').createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({url:req.url,headers:req.headers}))}).listen(8080,'0.0.0.0')";
  await writeFile(
    override,
    JSON.stringify({
      services: {
        web: {
          image: "wirtschaft/worker:local",
          pull_policy: "never",
          user: e.APP_UID + ":" + e.APP_GID,
          entrypoint: ["node", "-e", echo],
          command: [],
          healthcheck: {
            test: [
              "CMD",
              "node",
              "-e",
              "fetch('http://127.0.0.1:8080/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
            ],
          },
        },
      },
    }),
  );
  docker(e, ["network", "create", network]);
  edgeCreated = true;
  docker(e, ["network", "create", outsider]);
  outsiderCreated = true;
  dc(["config", "--quiet"]);
  webStarted = true;
  dc(["up", "-d", "--no-deps", "web"]);
  const webId = dc(["ps", "-q", "web"]).trim();
  assert.equal(
    docker(e, [
      "inspect",
      "--format",
      "{{json .HostConfig.PortBindings}}",
      webId,
    ]).trim(),
    "{}",
  );
  docker(e, [
    "run",
    "-d",
    "--name",
    proxy,
    "--user",
    e.APP_UID + ":" + e.APP_GID,
    "--network",
    network,
    "--publish",
    "127.0.0.1::8081",
    "--publish",
    "127.0.0.1::8443",
    "--mount",
    `type=bind,src=${tls},dst=/tls,readonly`,
    "--read-only",
    "--tmpfs",
    "/tmp",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    image,
    "--entrypoints.fixture-http.address=:8081",
    "--entrypoints.fixture-https.address=:8443",
    "--providers.file.directory=/tls/dynamic",
    "--providers.file.watch=true",
    "--log.level=ERROR",
    "--accesslog=true",
    "--accesslog.filepath=/tmp/access.log",
  ]);
  proxyCreated = true;
  const port = docker(e, ["port", proxy, "8443"]).trim().split(":").at(-1),
    httpPort = docker(e, ["port", proxy, "8081"]).trim().split(":").at(-1),
    headers = join(f.dir, "headers"),
    body = join(f.dir, "body"),
    curlConfig = join(f.dir, "curl.conf");
  await writeFile(curlConfig, `user = "fixture:${password}"\n`, {
    mode: 0o600,
  });
  const request = (path, { auth = false, extra = [] } = {}) =>
    Number(
      capture("curl", [
        "--silent",
        "--show-error",
        "--noproxy",
        "*",
        "--max-time",
        "10",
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
        ...extra,
        "https://wirtschaft.cruset.com" + path,
      ]),
    );
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      ready = request("/api/v1/health") === 401;
      if (ready) break;
    } catch {
      /* binding */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(
    ready,
    true,
    "Traefik must load the production fragment with real TLS/auth: " +
      (ready ? "ready" : docker(e, ["logs", proxy]).slice(-4096)),
  );
  for (const path of [
    "/",
    "/api/v1/health",
    "/api/v1/openapi.json",
    "/healthz",
    "/assets/example.js",
    "/api/v1/dashboards",
    "/api/v1/public/dashboards/synthetic-token",
    "/api/v1/formulas",
  ])
    assert.equal(request(path), 401, path);
  assert.equal(
    request("/", { extra: ["--user", "fixture:wrong-password"] }),
    401,
  );
  assert.equal(
    request("/", { extra: ["--request", "POST", "--data", "x".repeat(17000)] }),
    401,
  );
  assert.equal(
    request("/", {
      auth: true,
      extra: ["--request", "POST", "--data", "x".repeat(17000)],
    }),
    413,
  );
  const marker = "synthetic-secret-query";
  assert.equal(
    request("/api/v1/health?token=" + marker, {
      auth: true,
      extra: [
        "-H",
        "Forwarded: for=spoofed;proto=http",
        "-H",
        "X-Forwarded-For: spoofed",
        "-H",
        "X-Forwarded-Host: attacker.invalid",
        "-H",
        "X-Real-IP: spoofed",
        "-H",
        "X-Forwarded-Proto: http",
        "-H",
        "X-User-Id: spoofed",
        "-H",
        "X-Admin: true",
      ],
    }),
    200,
  );
  const result = JSON.parse(await readFile(body, "utf8"));
  assert.equal(result.headers.authorization, undefined);
  assert.equal(result.headers.forwarded, undefined);
  assert.equal(result.headers["x-real-ip"], undefined);
  assert.equal(result.headers["x-user-id"], undefined);
  assert.equal(result.headers["x-admin"], undefined);
  assert.equal(result.headers["x-forwarded-proto"], "https");
  assert.equal(result.headers.host, "wirtschaft.cruset.com");
  assert.doesNotMatch(
    JSON.stringify(result.headers),
    /spoofed|attacker\.invalid/,
  );
  assert.match(
    await readFile(headers, "utf8"),
    /strict-transport-security: max-age=300/i,
  );
  assert.equal(
    request("/", { auth: true, extra: ["-H", "Host: attacker.invalid"] }),
    404,
  );
  assert.equal(
    request("/", { auth: true, extra: ["--tlsv1.2", "--tls-max", "1.2"] }),
    200,
  );
  // macOS system curl can lack TLS 1.3; Node 22 verifies trust and negotiation.
  const handshake = `const tls=require('node:tls'),fs=require('node:fs');const c=tls.connect({host:'127.0.0.1',port:Number(process.argv[2]),servername:'wirtschaft.cruset.com',ca:fs.readFileSync(process.argv[1]),minVersion:'TLSv1.3',maxVersion:'TLSv1.3'},()=>{if(c.getProtocol()!=='TLSv1.3')process.exitCode=1;c.end()});c.setTimeout(5000,()=>c.destroy(new Error('timeout')));c.on('error',()=>{process.exitCode=1});`;
  capture(process.execPath, ["-e", handshake, join(tls, "cert.pem"), port]);
  assert.throws(() =>
    request("/", { auth: true, extra: ["--tls-max", "1.1"] }),
  );
  const redirect = capture("curl", [
    "--silent",
    "--noproxy",
    "*",
    "--max-time",
    "10",
    "--connect-to",
    `wirtschaft.cruset.com:80:127.0.0.1:${httpPort}`,
    "-D",
    "-",
    "-o",
    "/dev/null",
    "http://wirtschaft.cruset.com/api/v1/health",
  ]);
  assert.match(redirect, /HTTP\/1.1 301/);
  assert.match(
    redirect,
    /location: https:\/\/wirtschaft.cruset.com\/api\/v1\/health/i,
  );
  const ip = docker(e, [
    "inspect",
    "--format",
    `{{with index .NetworkSettings.Networks "${network}"}}{{.IPAddress}}{{end}}`,
    webId,
  ]).trim();
  const denied = `fetch('http://${ip}:8080/',{signal:AbortSignal.timeout(3000)}).then(()=>process.exit(1)).catch(()=>process.exit(0))`;
  docker(e, [
    "run",
    "--rm",
    "--network",
    outsider,
    "--entrypoint",
    "node",
    "wirtschaft/worker:local",
    "-e",
    denied,
  ]);
  const logs =
    docker(e, ["logs", proxy]) +
    docker(e, [
      "exec",
      proxy,
      "sh",
      "-c",
      "test ! -f /tmp/access.log || cat /tmp/access.log",
    ]);
  assert.doesNotMatch(
    logs,
    new RegExp(
      marker +
        "|Synthetic-|fixture:|Authorization:|unknown field|field not found",
      "i",
    ),
  );
  assert.doesNotMatch(logs, /level=error|"level":"error"|ERR /i);
  // A missing usersFile must fail closed, including with previously valid credentials.
  config.http.middlewares[project + "-auth"].basicAuth.usersFile =
    "/tls/nonexistent";
  await publish();
  let closed = false;
  for (let i = 0; i < 60; i++) {
    // An arbitrary connection failure is not proof that the intended invalid
    // auth configuration was loaded. Require its diagnostic and trusted TLS/404.
    if (
      docker(e, ["logs", proxy]).includes("/tls/nonexistent") &&
      request("/", { auth: true }) === 404
    ) {
      closed = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(closed, true, "missing auth store must not expose upstream");
  config.http.middlewares[project + "-auth"].basicAuth.usersFile = "/tls/auth";
  await publish();
  let recovered = false;
  for (let i = 0; i < 60; i++) {
    if (request("/", { auth: true }) === 200) {
      recovered = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(recovered, true, "valid auth store must restore the router");
  assert.equal(request("/"), 401, "recovery must retain authentication");
  console.log(
    "Traefik: production Compose variant, TLS 1.2/1.3, all-route authorization, header removal, redirect, no host ports, bridge isolation, log privacy and missing-auth fail-closed passed",
  );
} finally {
  if (proxyCreated)
    try {
      docker(e, ["rm", "-f", proxy]);
    } catch {
      /* own fixture only */
    }
  if (webStarted)
    try {
      dc(["down", "--remove-orphans"]);
    } catch {
      /* own fixture only */
    }
  if (outsiderCreated)
    try {
      docker(e, ["network", "rm", outsider]);
    } catch {
      /* own fixture only */
    }
  if (edgeCreated)
    try {
      docker(e, ["network", "rm", network]);
    } catch {
      /* own fixture only */
    }
  await f.cleanup();
}
