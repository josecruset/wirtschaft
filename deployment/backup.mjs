import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  readFile,
  stat,
  unlink,
  mkdtemp,
  writeFile,
  rm,
  link,
  open,
} from "node:fs/promises";
import { join, resolve, dirname, basename } from "node:path";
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
  outside,
} from "./lib.mjs";
import { openSnapshot } from "./snapshot-session.mjs";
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
 'database',(SELECT row_to_json(t) FROM (SELECT d.datname,r.rolname owner,d.encoding,d.datcollate,d.datctype,d.datlocprovider,d.datconnlimit,d.datallowconn,d.datacl::text FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=current_database()) t),
 'settings',(SELECT json_agg(t ORDER BY role_name) FROM (SELECT CASE WHEN s.setrole=0 THEN 'all' ELSE r.rolname END role_name,s.setconfig FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid=s.setrole WHERE s.setdatabase=(SELECT oid FROM pg_database WHERE datname=current_database())) t),
 'roles',(SELECT json_agg(t ORDER BY rolname) FROM (SELECT rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolconnlimit,rolvaliduntil,rolbypassrls,rolconfig FROM pg_roles WHERE rolname !~ '^pg_') t),
 'memberships',(SELECT json_agg(t ORDER BY role_name,member_name,grantor_name) FROM (SELECT r.rolname role_name,u.rolname member_name,g.rolname grantor_name,m.admin_option,m.inherit_option,m.set_option FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member JOIN pg_roles g ON g.oid=m.grantor) t),
 'schemas',(SELECT json_agg(t ORDER BY nspname) FROM (SELECT n.nspname,r.rolname owner,n.nspacl::text FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema') t),
 'extensions',(SELECT json_agg(t ORDER BY extname) FROM (SELECT e.extname,e.extversion,n.nspname,r.rolname owner FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace JOIN pg_roles r ON r.oid=e.extowner) t),
 'indexes',(SELECT json_agg(t ORDER BY indexname) FROM (SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public') t),
 'constraints',(SELECT json_agg(t ORDER BY relation,name) FROM (SELECT c.conrelid::regclass::text relation,c.conname name,c.convalidated,pg_get_constraintdef(c.oid) definition FROM pg_constraint c WHERE c.connamespace='public'::regnamespace) t),
 'triggers',(SELECT json_agg(t ORDER BY relation,name) FROM (SELECT c.relname relation,t.tgname name,t.tgenabled,pg_get_triggerdef(t.oid) definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal) t),
 'sequences',(SELECT json_agg(t ORDER BY sequencename) FROM (SELECT sequencename,sequenceowner,data_type::text,start_value,min_value,max_value,increment_by,cycle,cache_size FROM pg_sequences WHERE schemaname='public') t),
 'columns',(SELECT json_agg(t ORDER BY relation,attnum) FROM (SELECT c.relname relation,a.attnum,a.attname,a.attnotnull,a.attidentity,a.attgenerated,a.attacl::text,format_type(a.atttypid,a.atttypmod) data_type,pg_get_expr(d.adbin,d.adrelid) default_expression FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE c.relnamespace='public'::regnamespace AND a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','v','m','p','f')) t),
 'types',(SELECT json_agg(t ORDER BY typname) FROM (SELECT p.typname,p.typtype,r.rolname owner,p.typacl::text,ARRAY(SELECT enumlabel FROM pg_enum e WHERE e.enumtypid=p.oid ORDER BY enumsortorder) enum_labels FROM pg_type p JOIN pg_roles r ON r.oid=p.typowner WHERE p.typnamespace='public'::regnamespace AND p.typtype IN ('e','d')) t),
 'defaults',(SELECT json_agg(t ORDER BY owner,schema,defaclobjtype) FROM (SELECT r.rolname owner,coalesce(n.nspname,'all') schema,d.defaclobjtype,d.defaclacl::text FROM pg_default_acl d JOIN pg_roles r ON r.oid=d.defaclrole LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace WHERE d.defaclnamespace=0 OR n.nspname='public') t),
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
export function checksumSQL(name) {
  ensure(/^[a-z_][a-z0-9_]*$/.test(name), "Unexpected relation");
  // Constant-memory operational fingerprint, not a cryptographic authentication primitive.
  return `SELECT json_build_object('sum1',coalesce(sum(('x'||substr(h,1,16))::bit(64)::bigint),0)::text,'sum2',coalesce(sum(('x'||substr(h,17,16))::bit(64)::bigint),0)::text,'xor1',coalesce(bit_xor(('x'||substr(h,1,16))::bit(64)::bigint),0)::text,'xor2',coalesce(bit_xor(('x'||substr(h,17,16))::bit(64)::bigint),0)::text) FROM (SELECT md5(to_jsonb(t)::text) h FROM public."${name}" t) rows;`;
}
async function snapshotIn(query) {
  const result = await query(snapshotSQL);
  ensure(
    result.schemas.length === 1 && result.schemas[0].nspname === "public",
    "Backup supports the dedicated public application schema only",
  );
  result.counts = {};
  result.dataChecksums = {};
  for (const r of result.relations.filter((r) => r.relkind === "r")) {
    ensure(/^[a-z_][a-z0-9_]*$/.test(r.name), "Unexpected relation");
    result.counts[r.name] = await query(
      `SELECT to_json(count(*)) FROM public."${r.name}";`,
    );
    result.dataChecksums[r.name] = await query(checksumSQL(r.name));
  }
  return result;
}
const rolesDump = (e) =>
  docker(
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
const comparableRoles = (sql) =>
  sql
    .split("\n")
    .filter((s) => !/^\\(?:un)?restrict /.test(s))
    .join("\n");
// Publication is atomic and no-overwrite. Unauthenticated or unchecked partials never get the final name.
export async function encryptArchive(e, output, header, source, validate) {
  outside(output);
  ensure(!basename(output).includes(".partial-"), "Invalid publication name");
  const partial = output + ".partial-" + randomBytes(12).toString("hex");
  let handle,
    published = false,
    ownedPartial = false,
    total = 0;
  try {
    const iv = randomBytes(12),
      aad = Buffer.concat([MAGIC, iv]),
      cipher = createCipheriv("aes-256-gcm", await key(e), iv);
    cipher.setAAD(aad);
    handle = await uniqueOutput(partial);
    ownedPartial = true;
    const metadata = Buffer.from(JSON.stringify(header));
    ensure(metadata.length < 2 * 1024 * 1024, "Backup metadata limit");
    await handle.writeFile(aad);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(metadata.length);
    await handle.writeFile(cipher.update(Buffer.concat([size, metadata])));
    for await (const chunk of source) {
      total += chunk.length;
      ensure(total <= LIMIT, "Backup quota exceeded");
      await handle.writeFile(cipher.update(chunk));
    }
    await validate();
    await handle.writeFile(cipher.final());
    await handle.writeFile(cipher.getAuthTag());
    await handle.sync();
    await handle.close();
    handle = undefined;
    await link(partial, output);
    published = true;
    const directory = await open(dirname(output), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return { format: 1, commit: e.RELEASE_SHA, encrypted: true, bytes: total };
  } catch (error) {
    if (published) await unlink(output).catch(() => {});
    throw error;
  } finally {
    await handle?.close();
    if (ownedPartial) await unlink(partial).catch(() => {});
  }
}
export async function backup(e, output) {
  localDocker();
  ensure(
    !docker(e, compose(e, ["ps", "--status", "running", "--services"]))
      .split("\n")
      .some((n) => ["api", "worker", "importer"].includes(n)),
    "Stop application/import services before backup",
  );
  ensure(
    query(e, "SELECT to_json(rolname) FROM pg_roles WHERE oid=10;") ===
      e.DB_USER,
    "Reviewed bootstrap identity differs",
  );
  const roles = rolesDump(e),
    before = query(e, snapshotSQL),
    session = await openSnapshot(e);
  let source;
  try {
    const state = await snapshotIn(session.query);
    const metadata = { ...state };
    delete metadata.counts;
    delete metadata.dataChecksums;
    ensure(
      JSON.stringify(before) === JSON.stringify(metadata),
      "Metadata changed while exporting snapshot",
    );
    const header = {
      format: 1,
      commit: e.RELEASE_SHA,
      database: e.DB_NAME,
      bootstrapUser: e.DB_USER,
      createdAt: new Date().toISOString(),
      consistency: {
        data: "exported-repeatable-read",
        snapshot: session.id,
        globalObjects:
          "before-after-validated; administrative-DDL-free-window-required",
        sequenceValues: "dump-time-nontransactional",
      },
      snapshot: state,
      roles,
    };
    source = processDocker(
      e,
      compose(e, [
        "exec",
        "-T",
        "db",
        "sh",
        "-c",
        `export PGAPPNAME=wirtschaft-backup-dump; exec pg_dump --format=custom --create --lock-wait-timeout=1s --snapshot=${session.id} -U "$POSTGRES_USER" -d "$POSTGRES_DB"`,
      ]),
    );
    source.p.stdin.end();
    return await encryptArchive(
      e,
      output,
      header,
      source.p.stdout,
      async () => {
        await source.done.catch(() => {
          throw new Error("Database dump failed; archive was not published");
        });
        ensure(
          JSON.stringify(query(e, snapshotSQL)) === JSON.stringify(before),
          "Schema, permission or migration metadata changed during backup",
        );
        ensure(
          comparableRoles(rolesDump(e)) === comparableRoles(roles),
          "Global role definitions changed during backup",
        );
        await session.close();
      },
    );
  } finally {
    source?.p.kill();
    await session.close().catch(() => {});
  }
}
async function decrypt(e, file, consume) {
  ensure(!basename(file).includes(".partial-"), "Unpublished backup partial");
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
    after.dataChecksums = {};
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
    for (const name of Object.keys(header.snapshot.dataChecksums || {})) {
      after.dataChecksums[name] = JSON.parse(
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
          { input: checksumSQL(name) },
        ),
      );
    }
    if (!header.snapshot.dataChecksums) delete after.dataChecksums;
    ensure(
      JSON.stringify(
        Object.fromEntries(
          Object.keys(header.snapshot).map((k) => [k, after[k]]),
        ),
      ) === JSON.stringify(header.snapshot),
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
