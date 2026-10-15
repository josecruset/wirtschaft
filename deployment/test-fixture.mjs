// Local/CI only: synthetic credentials, never a source of deployment configuration.
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { roleKeys, configuration } from "./lib.mjs";
export async function fixture(extra = {}) {
  const dir = await mkdtemp(
    join(process.env.STAGING_TEST_TMPDIR || tmpdir(), "wirtschaft-phasea-"),
  );
  const secrets = join(dir, "secrets"),
    backups = join(dir, "backups");
  await mkdir(secrets, { mode: 0o700 });
  await mkdir(backups, { mode: 0o700 });
  const e = {
    COMPOSE_PROJECT_NAME: "wirtschaft-phasea-" + randomBytes(4).toString("hex"),
    RELEASE_SHA: "a".repeat(40),
    ...Object.fromEntries(
      ["API", "WORKER", "MIGRATE", "WEB", "POSTGRES"].map((n) => [
        n + "_IMAGE",
        "example.invalid/" + n.toLowerCase() + "@sha256:" + "a".repeat(64),
      ]),
    ),
    DB_USER: "wirtschaft_admin",
    DB_NAME: "wirtschaft_stage_test",
    APP_UID: String(process.getuid() || 1000),
    APP_GID: String(process.getgid() || 1000),
    STAGING_WEB_PORT: "18082",
    SECRET_DIR: secrets,
    BACKUP_DIR: backups,
    BACKUP_KEY_FILE: join(dir, "backup.key"),
    ...Object.fromEntries(
      roleKeys.map((n) => [n + "_DB_USER", "phasea_" + n.toLowerCase()]),
    ),
    ...extra,
  };
  const passwords = Object.fromEntries(
    roleKeys.map((n) => [n + "_DB_PASSWORD", randomBytes(24).toString("hex")]),
  );
  const admin = randomBytes(24).toString("hex");
  const put = (name, text) =>
    writeFile(join(secrets, name), text, { mode: 0o600 });
  await put("runtime_passwords", JSON.stringify(passwords));
  await put("postgres_password", admin);
  await put(
    "bootstrap_url",
    `postgresql://${e.DB_USER}:${admin}@db:5432/${e.DB_NAME}`,
  );
  for (const n of roleKeys)
    await put(
      n.toLowerCase() + "_url",
      `postgresql://${e[n + "_DB_USER"]}:${passwords[n + "_DB_PASSWORD"]}@db:5432/${e.DB_NAME}`,
    );
  await writeFile(e.BACKUP_KEY_FILE, randomBytes(32).toString("hex"), {
    mode: 0o600,
  });
  const env = join(dir, "release.env");
  await writeFile(
    env,
    Object.entries(e)
      .map(([k, v]) => k + "=" + v)
      .join("\n") + "\n",
    { mode: 0o600 },
  );
  return {
    dir,
    env,
    e: await configuration(env),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
