import { readFile, stat, realpath, open } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { resolve, relative, isAbsolute, dirname } from "node:path";
import { fileURLToPath } from "node:url";
export const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const roleKeys = [
  "API",
  "AUTH",
  "MANIFEST",
  "DASHBOARD",
  "FORMULA",
  "WORKER",
  "IMPORTER",
];
export const secretNames = [
  "postgres_password",
  "bootstrap_url",
  "runtime_passwords",
  ...roleKeys.map((n) => n.toLowerCase() + "_url"),
];
export function ensure(ok, message) {
  if (!ok) throw new Error(message);
}
export function outside(path) {
  ensure(
    isAbsolute(path) &&
      (relative(ROOT, resolve(path)).startsWith("../") ||
        isAbsolute(relative(ROOT, resolve(path)))),
    "Use an absolute path outside the repository",
  );
  return path;
}
export async function protectedFile(path, uid, limit = 65536) {
  const p = await realpath(path);
  outside(p);
  const s = await stat(p);
  ensure(
    s.isFile() &&
      s.size <= limit &&
      (s.mode & 0o077) === 0 &&
      (uid === undefined || s.uid === uid),
    "Secret/file permissions must be owner-only and readable by the configured UID",
  );
  return p;
}
export async function configuration(path, { files = true } = {}) {
  await protectedFile(path);
  const text = await readFile(path, "utf8"),
    e = {};
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = /^([A-Z_]+)=([^\r\n]*)$/.exec(line);
    ensure(m && !Object.hasOwn(e, m[1]), "Invalid/duplicate environment field");
    e[m[1]] = m[2];
  }
  const allowed = [
    "COMPOSE_PROJECT_NAME",
    "RELEASE_SHA",
    "POSTGRES_IMAGE",
    "API_IMAGE",
    "WEB_IMAGE",
    "WORKER_IMAGE",
    "MIGRATE_IMAGE",
    "DB_USER",
    "DB_NAME",
    "APP_UID",
    "APP_GID",
    "STAGING_WEB_PORT",
    "SECRET_DIR",
    "BACKUP_DIR",
    "BACKUP_KEY_FILE",
    ...roleKeys.map((n) => n + "_DB_USER"),
    ...(Object.hasOwn(e, "PROXY_MODE") ? ["PROXY_MODE"] : []),
  ];
  ensure(
    Object.keys(e).length === allowed.length &&
      Object.keys(e).every((k) => allowed.includes(k)),
    "Exact non-secret environment fields required",
  );
  ensure(
    /^wirtschaft-[a-z0-9-]+$/.test(e.COMPOSE_PROJECT_NAME) &&
      /^[0-9a-f]{40}$/.test(e.RELEASE_SHA),
    "Reviewed project and full commit required",
  );
  for (const name of ["POSTGRES", "API", "WEB", "WORKER", "MIGRATE"])
    ensure(
      /^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(
        e[name + "_IMAGE"],
      ),
      "All staging images must use reviewed immutable digests",
    );
  for (const n of ["APP_UID", "APP_GID"])
    ensure(
      /^\d+$/.test(e[n]) &&
        Number(e[n]) >= (n === "APP_UID" ? 100 : 1) &&
        Number(e[n]) <= 2147483647,
      "Non-root UID/GID required",
    );
  ensure(
    ["nginx", "traefik"].includes(e.PROXY_MODE ?? "nginx"),
    "Explicit supported proxy mode required",
  );
  ensure(
    e.PROXY_MODE === "traefik"
      ? e.STAGING_WEB_PORT === "0"
      : /^\d+$/.test(e.STAGING_WEB_PORT) &&
          Number(e.STAGING_WEB_PORT) >= 1024 &&
          Number(e.STAGING_WEB_PORT) <= 65535,
    "Reviewed loopback port required; Traefik mode requires unused sentinel 0",
  );
  for (const n of [
    "DB_USER",
    "DB_NAME",
    ...roleKeys.map((n) => n + "_DB_USER"),
  ])
    ensure(
      /^[a-z][a-z0-9_]{2,62}$/.test(e[n]) &&
        !["postgres", "template0", "template1"].includes(e[n]),
      "Safe distinct database/principal names required",
    );
  ensure(
    new Set([e.DB_USER, ...roleKeys.map((n) => e[n + "_DB_USER"])]).size === 8,
    "Bootstrap and all runtime/import principals must differ",
  );
  for (const n of ["SECRET_DIR", "BACKUP_DIR", "BACKUP_KEY_FILE"])
    outside(e[n]);
  if (files) {
    for (const d of [e.SECRET_DIR, e.BACKUP_DIR]) {
      const s = await stat(await realpath(d));
      outside(await realpath(d));
      ensure(
        s.isDirectory() && (s.mode & 0o077) === 0,
        "Private directories required",
      );
    }
    for (const name of secretNames)
      await protectedFile(resolve(e.SECRET_DIR, name), Number(e.APP_UID));
    const passwords = JSON.parse(
      await readFile(resolve(e.SECRET_DIR, "runtime_passwords"), "utf8"),
    );
    ensure(
      Object.keys(passwords).length === 7 &&
        roleKeys.every(
          (n) =>
            typeof passwords[n + "_DB_PASSWORD"] === "string" &&
            /^[A-Za-z0-9_-]{16,128}$/.test(passwords[n + "_DB_PASSWORD"]) &&
            !passwords[n + "_DB_PASSWORD"].startsWith("replace-"),
        ),
      "Protected runtime credential map required",
    );
    const admin = (
      await readFile(resolve(e.SECRET_DIR, "postgres_password"), "utf8")
    ).trim();
    ensure(
      /^[A-Za-z0-9_-]{16,128}$/.test(admin) &&
        new Set([admin, ...Object.values(passwords)]).size === 8,
      "Independent protected passwords required",
    );
    for (const n of ["bootstrap", ...roleKeys.map((n) => n.toLowerCase())]) {
      const raw = (
          await readFile(resolve(e.SECRET_DIR, n + "_url"), "utf8")
        ).trim(),
        url = new URL(raw);
      const user =
        n === "bootstrap" ? e.DB_USER : e[n.toUpperCase() + "_DB_USER"];
      const pass =
        n === "bootstrap" ? admin : passwords[n.toUpperCase() + "_DB_PASSWORD"];
      ensure(
        url.protocol === "postgresql:" &&
          url.hostname === "db" &&
          url.port === "5432" &&
          url.pathname === "/" + e.DB_NAME &&
          !url.search &&
          !url.hash &&
          decodeURIComponent(url.username) === user &&
          decodeURIComponent(url.password) === pass,
        "Secret database URL does not match reviewed principal/database",
      );
    }
    await protectedFile(e.BACKUP_KEY_FILE);
    ensure(
      /^[0-9a-f]{64}\n?$/.test(await readFile(e.BACKUP_KEY_FILE, "utf8")),
      "Backup key must contain 32 random bytes encoded as 64 hex digits",
    );
  }
  return e;
}
export function capture(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30000,
    ...options,
  });
  ensure(r.status === 0, "Operator command failed (details suppressed)");
  return r.stdout;
}
export function compose(e, args) {
  return [
    "compose",
    "--project-name",
    e.COMPOSE_PROJECT_NAME,
    "--env-file",
    "/dev/null",
    "-f",
    resolve(ROOT, "compose.staging.yaml"),
    ...(e.PROXY_MODE === "traefik"
      ? ["-f", resolve(ROOT, "compose.staging.traefik.yaml")]
      : []),
    ...args,
  ];
}
export function docker(e, args, options = {}) {
  return capture("docker", args, { env: { ...process.env, ...e }, ...options });
}
export function localDocker() {
  ensure(
    !process.env.DOCKER_HOST || process.env.DOCKER_HOST.startsWith("unix://"),
    "Remote Docker endpoints are not authorized",
  );
  const context =
    process.env.DOCKER_CONTEXT || capture("docker", ["context", "show"]).trim();
  const r = JSON.parse(capture("docker", ["context", "inspect", context]));
  ensure(
    r.length === 1 && r[0].Endpoints?.docker?.Host?.startsWith("unix://"),
    "Only a local Unix Docker context is supported",
  );
}
export function processDocker(e, args) {
  const p = spawn("docker", args, {
    env: { ...process.env, ...e },
    stdio: ["pipe", "pipe", "pipe"],
  });
  p.stderr.resume();
  p.stdin.on("error", () => {});
  const timer = setTimeout(() => p.kill("SIGKILL"), 300000);
  timer.unref();
  p.once("close", () => clearTimeout(timer));
  const done = new Promise((res, rej) => {
    p.once("error", () => rej(new Error("Operator process failed")));
    p.once("close", (code) =>
      code === 0
        ? res()
        : rej(new Error("Operator process failed (details suppressed)")),
    );
  });
  done.catch(() => {});
  return { p, done };
}
export async function uniqueOutput(path) {
  outside(path);
  outside(await realpath(dirname(path)));
  return open(path, "wx", 0o600);
}
