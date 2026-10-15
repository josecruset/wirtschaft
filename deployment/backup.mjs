import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  readFile,
  stat,
  unlink,
  mkdtemp,
  writeFile,
  rm,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import {
  configuration,
  ensure,
  docker,
  compose,
  localDocker,
  processDocker,
  uniqueOutput,
  protectedFile,
} from "./lib.mjs";
const MAGIC = Buffer.from("WIRTSCHAFT-BACKUP-1\n"),
  LIMIT = 16 * 1024 ** 3;
const query = (e, sql) =>
  JSON.parse(
    docker(
      e,
      compose(e, [
        "exec",
        "-T",
        "db",
        "sh",
        "-c",
        'exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
      ]),
      { input: sql },
    ),
  );
export const snapshotSQL = `SELECT json_build_object(
 'roles',(SELECT json_agg(t ORDER BY rolname) FROM (SELECT rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolconnlimit,rolvaliduntil,rolbypassrls,rolconfig FROM pg_roles WHERE rolname !~ '^pg_') t),
 'memberships',(SELECT json_agg(t ORDER BY role_name,member_name,grantor_name) FROM (SELECT r.rolname role_name,u.rolname member_name,g.rolname grantor_name,m.admin_option,m.inherit_option,m.set_option FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member JOIN pg_roles g ON g.oid=m.grantor) t),
 'ledger',(SELECT json_agg(t ORDER BY name) FROM (SELECT name,checksum,down_checksum FROM _wirtschaft_migrations) t),
 'relations',(SELECT json_agg(t ORDER BY name) FROM (SELECT c.relname name,r.rolname owner,c.relkind,c.relrowsecurity,c.relforcerowsecurity,c.relacl::text FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','v','S') ) t),
 'functions',(SELECT json_agg(t ORDER BY signature) FROM (SELECT p.oid::regprocedure::text signature,r.rolname owner,p.prosecdef,p.proacl::text,p.proconfig,pg_get_functiondef(p.oid) definition FROM pg_proc p JOIN pg_roles r ON r.oid=p.proowner WHERE p.pronamespace='public'::regnamespace AND p.prokind='f') t),
 'policies',(SELECT json_agg(t ORDER BY tablename,policyname) FROM (SELECT tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public') t));`;
export function snapshot(e) {
  const result = query(e, snapshotSQL);
  const names = JSON.parse(
    docker(
      e,
      compose(e, [
        "exec",
        "-T",
        "db",
        "sh",
        "-c",
        'exec psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
      ]),
      {
        input:
          "SELECT json_agg(tablename ORDER BY tablename) FROM pg_tables WHERE schemaname='public';",
      },
    ),
  );
  result.counts = {};
  for (const name of names) {
    ensure(/^[a-z_][a-z0-9_]*$/.test(name), "Unexpected relation");
    result.counts[name] = query(e, `SELECT to_json(count(*)) FROM "${name}";`);
  }
  return result;
}
async function key(e) {
  return Buffer.from((await readFile(e.BACKUP_KEY_FILE, "utf8")).trim(), "hex");
}
export async function backup(e, output) {
  localDocker();
  ensure(
    !docker(e, compose(e, ["ps", "--status", "running", "--services"]))
      .split("\n")
      .some((n) => ["api", "worker", "importer"].includes(n)),
    "Stop all application/import writers before consistent backup",
  );
  ensure(
    query(e, "SELECT to_json(rolname) FROM pg_roles WHERE oid=10;") ===
      e.DB_USER,
    "Reviewed bootstrap identity differs",
  );
  const roles = docker(
    e,
    compose(e, [
      "exec",
      "-T",
      "db",
      "sh",
      "-c",
      'exec pg_dumpall --roles-only -U "$POSTGRES_USER"',
    ]),
  );
  const header = Buffer.from(
    JSON.stringify({
      format: 1,
      commit: e.RELEASE_SHA,
      database: e.DB_NAME,
      bootstrapUser: e.DB_USER,
      createdAt: new Date().toISOString(),
      snapshot: snapshot(e),
      roles,
    }),
  );
  ensure(header.length < 2 * 1024 * 1024, "Backup metadata limit");
  const handle = await uniqueOutput(output),
    iv = randomBytes(12),
    aad = Buffer.concat([MAGIC, iv]),
    cipher = createCipheriv("aes-256-gcm", await key(e), iv);
  cipher.setAAD(aad);
  const source = processDocker(
    e,
    compose(e, [
      "exec",
      "-T",
      "db",
      "sh",
      "-c",
      'exec pg_dump --format=custom --create -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ]),
  );
  source.p.stdin.end();
  let total = 0,
    ok = false;
  try {
    await handle.writeFile(aad);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(header.length);
    await handle.writeFile(cipher.update(Buffer.concat([size, header])));
    for await (const chunk of source.p.stdout) {
      total += chunk.length;
      ensure(total <= LIMIT, "Backup quota exceeded");
      await handle.writeFile(cipher.update(chunk));
    }
    await source.done;
    await handle.writeFile(cipher.final());
    await handle.writeFile(cipher.getAuthTag());
    await handle.sync();
    ok = true;
  } finally {
    source.p.kill();
    await handle.close();
    if (!ok) await unlink(output).catch(() => {});
  }
  return { format: 1, commit: e.RELEASE_SHA, encrypted: true, bytes: total };
}
async function decrypt(e, file, consume) {
  await protectedFile(file, undefined, LIMIT + 3 * 1024 * 1024);
  const info = await stat(file);
  ensure(
    info.size > MAGIC.length + 32 && info.size <= LIMIT + 3 * 1024 * 1024,
    "Invalid backup size",
  );
  const { open } = await import("node:fs/promises");
  const h = await open(file, "r");
  const prefix = Buffer.alloc(MAGIC.length + 12),
    tag = Buffer.alloc(16);
  await h.read(prefix, 0, prefix.length, 0);
  await h.read(tag, 0, 16, info.size - 16);
  await h.close();
  ensure(
    prefix.subarray(0, MAGIC.length).equals(MAGIC),
    "Unknown backup format",
  );
  const d = createDecipheriv(
    "aes-256-gcm",
    await key(e),
    prefix.subarray(MAGIC.length),
  );
  d.setAAD(prefix);
  d.setAuthTag(tag);
  for await (const part of createReadStream(file, {
    start: prefix.length,
    end: info.size - 17,
  }))
    await consume(d.update(part));
  await consume(d.final());
}
export async function verifyBackup(e, file) {
  let prefix = Buffer.alloc(0),
    length,
    header;
  await decrypt(e, file, async (chunk) => {
    if (header) return;
    prefix = Buffer.concat([prefix, chunk]);
    if (length === undefined && prefix.length >= 4) {
      length = prefix.readUInt32BE();
      ensure(length > 0 && length < 2 * 1024 * 1024, "Backup metadata limit");
    }
    if (length !== undefined && prefix.length >= length + 4) {
      header = JSON.parse(prefix.subarray(4, length + 4).toString("utf8"));
      prefix = Buffer.alloc(0);
    }
  });
  ensure(
    header?.format === 1 &&
      header.database === e.DB_NAME &&
      header.bootstrapUser === e.DB_USER &&
      /^[0-9a-f]{40}$/.test(header.commit) &&
      typeof header.roles === "string" &&
      header.snapshot?.ledger?.length,
    "Invalid authenticated backup",
  );
  return { header, length };
}
// Always creates a new isolated cluster. It cannot restore into the running application DB.
export async function restoreDrill(e, file) {
  localDocker();
  const { header, length } = await verifyBackup(e, file);
  const id = "wirtschaft-restore-" + randomBytes(8).toString("hex"),
    volume = id + "-data",
    dir = await mkdtemp(join(e.BACKUP_DIR, "wirtschaft-restore-")),
    admin = e.DB_USER,
    control = "restore_control_" + randomBytes(8).toString("hex");
  // Preserve the source OID-10 bootstrap identity: PG17 membership GRANTED BY
  // depends on it. Skip only its exact CREATE ROLE; retain ALTER/password/grants.
  const createBootstrap = new RegExp(
    `^CREATE ROLE (?:"${admin}"|${admin});$`,
    "gm",
  );
  ensure(
    [...header.roles.matchAll(createBootstrap)].length === 1,
    "Expected bootstrap role declaration",
  );
  const roles = header.roles.replace(createBootstrap, "");
  let volumeCreated = false,
    containerCreated = false;
  try {
    const passwordFile = join(dir, "password");
    await writeFile(passwordFile, randomBytes(32).toString("hex"), {
      mode: 0o600,
    });
    docker(e, ["volume", "create", volume]);
    volumeCreated = true;
    docker(e, [
      "run",
      "-d",
      "--name",
      id,
      "--network",
      "none",
      "--security-opt",
      "no-new-privileges:true",
      "--mount",
      `type=volume,src=${volume},dst=/var/lib/postgresql/data`,
      "--mount",
      `type=bind,src=${passwordFile},dst=/run/secrets/password,readonly`,
      "-e",
      "POSTGRES_USER=" + admin,
      "-e",
      "POSTGRES_DB=" + control,
      "-e",
      "POSTGRES_PASSWORD_FILE=/run/secrets/password",
      e.POSTGRES_IMAGE,
    ]);
    containerCreated = true;
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try {
        docker(e, [
          "exec",
          id,
          "pg_isready",
          "-h",
          "127.0.0.1",
          "-U",
          admin,
          "-d",
          control,
        ]);
        ready = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    ensure(ready, "Restore cluster not ready");
    docker(
      e,
      [
        "exec",
        "-i",
        id,
        "psql",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        admin,
        "-d",
        control,
      ],
      { input: roles },
    );
    const dest = processDocker(e, [
      "exec",
      "-i",
      id,
      "pg_restore",
      "--exit-on-error",
      "--create",
      "-U",
      admin,
      "-d",
      control,
    ]);
    let skip = length + 4;
    try {
      await decrypt(e, file, async (chunk) => {
        const cut = Math.min(skip, chunk.length);
        skip -= cut;
        const data = chunk.subarray(cut);
        if (data.length && !dest.p.stdin.write(data))
          await once(dest.p.stdin, "drain");
      });
      dest.p.stdin.end();
      await dest.done;
    } finally {
      dest.p.kill();
    }
    // Compare exact definitions, owners, ACLs, RLS/policies, ledger and row counts.
    const after = JSON.parse(
      docker(
        e,
        [
          "exec",
          "-i",
          id,
          "psql",
          "-X",
          "-v",
          "ON_ERROR_STOP=1",
          "-At",
          "-U",
          admin,
          "-d",
          e.DB_NAME,
        ],
        { input: snapshotSQL },
      ),
    );
    after.counts = {};
    for (const name of Object.keys(header.snapshot.counts)) {
      ensure(/^[a-z_][a-z0-9_]*$/.test(name), "Unexpected relation");
      after.counts[name] = JSON.parse(
        docker(
          e,
          [
            "exec",
            "-i",
            id,
            "psql",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-At",
            "-U",
            admin,
            "-d",
            e.DB_NAME,
          ],
          { input: `SELECT to_json(count(*)) FROM "${name}";` },
        ),
      );
    }
    ensure(
      JSON.stringify(after) === JSON.stringify(header.snapshot),
      "Restored schema/ACL/owner/policy/ledger/counts differ",
    );
    return {
      restored: true,
      isolated: true,
      relations: Object.keys(after.counts).length,
      commit: header.commit,
    };
  } finally {
    if (containerCreated) docker(e, ["rm", "-f", id]);
    if (volumeCreated) docker(e, ["volume", "rm", volume]);
    await rm(dir, { recursive: true, force: true });
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [action, env, file, execute] = process.argv.slice(2);
    ensure(
      ["backup", "verify", "restore-drill"].includes(action),
      "Unknown backup action",
    );
    const e = await configuration(env);
    if (execute !== "--execute") {
      console.log(
        JSON.stringify({
          action,
          execute: false,
          notice:
            "Plan only; execute requires separate operator authorization. Restore only creates an isolated drill cluster.",
        }),
      );
    } else {
      const result =
        action === "backup"
          ? await backup(e, file)
          : action === "verify"
            ? {
                verified: true,
                commit: (await verifyBackup(e, file)).header.commit,
              }
            : await restoreDrill(e, file);
      console.log(JSON.stringify(result));
    }
  } catch {
    console.error(
      "Backup operation refused/failed; protected inputs, archive and isolated database require review",
    );
    process.exitCode = 1;
  }
}
