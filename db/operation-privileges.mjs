import { createHash } from "node:crypto";
// Reviewed invoker-only PUBLIC baseline from migrations 0001-0011. Changes require review.
// Hash covers body, argument/result types, language and execution/security attributes.
const publicRoutines = {
  append_observation:
    "fd138f74159d772426f82bfa4154012c6b301abf9fae24de4c654ef843b5a7b4",
  check_dashboard_formula_visibility:
    "b03b0ebce06b359f8244a775edef846f5b92f8ff581bb2b8ab3852b557c9cb96",
  current_owner_id:
    "47f6d38c1bd87bb65aa129bd8029317c1843c472acc96d3cf3787ff8be342fb3",
  frequency_name:
    "7d1a832f4ce2445399fc7c8278c48bd3294e394080a0ceb3fbe3de09f9c4d9fd",
  is_import_operator:
    "2d943332a2fc730843346429ad39c7afde4a4c977c64a3b4537c4b952ef80713",
  lock_resource_owner:
    "d8a619bc046a01c4fd5cc3bee185b7192f6286eb8bee007ae3dd094d164c1093",
  observations_as_of:
    "7b05d03c3ab95c5c23613aca780d208bafd0396a1abd4f68dfd2236c86cf85b0",
  preserve_aggregate_kind:
    "69ae9470bc913d16e44b012a4b204d5b7cf1630c6396556f684e2aa0b6dfc401",
  protect_import_job:
    "491013c011ee14ba081a056abce0fcb586e71d6057ac453b95db8c2d82064788",
  protect_official_publication:
    "cfa6665a0d75b07f4d017e165fdae0bfbe31713b3efec41e6e0d1d35269fd5bf",
  reject_observation_mutation:
    "813028f99a0d6fcf999b5cfe7a2f76d267149ad9b962c122d69738caacdf2165",
  touch_updated_at:
    "166e780093eecd51756475fc83a08c724e82415a349ce492de42574c25eb3f8e",
  validate_membership:
    "9556404150ec008457d7d994caccfdac5eedea3061eecd11c166c11f79f75f2e",
  validate_series_metadata:
    "d14c532baaba1ce694b6fc23581259e7a14c4ad32a87957a08b7afaca502041b",
};
const fingerprintFields = [
  "prosrc",
  "provolatile",
  "proconfig",
  "proretset",
  "proisstrict",
  "proleakproof",
  "proparallel",
  "result",
  "language",
  "args",
];
const insertTables = [
  "data_source",
  "dataset",
  "indicator",
  "region",
  "series",
  "observation",
  "import_job",
  "import_payload",
  "observation_lineage",
];
export const importPrivileges = Object.freeze({
  tables: Object.fromEntries([
    ...insertTables.map((n) => [
      n,
      [
        "SELECT",
        "INSERT",
        ...(["dataset", "series", "import_job"].includes(n) ? ["UPDATE"] : []),
      ],
    ]),
    ["observation_latest", ["SELECT"]],
  ]),
  sequences: { observation_id_seq: ["USAGE"] },
});
const reject = () => {
  throw new Error("Unexpected operation privilege, ownership or PUBLIC grant");
};
const userSchema = "n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'";
export async function validateOperationPrivileges(c, principals) {
  const {
    rows: [context],
  } = await c.query("SELECT current_schema() schema,current_user admin");
  for (const [name, ingest] of principals) {
    const { rows: relations } = await c.query(
      `SELECT n.nspname schema,c.relname name,c.relkind,r.rolname owner,
      ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p WHERE c.relkind<>'S' AND (has_table_privilege($1,c.oid,p) OR (p IN ('SELECT','INSERT','UPDATE','REFERENCES') AND has_any_column_privilege($1,c.oid,p)))) privileges,
      ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p WHERE c.relkind<>'S' AND (has_table_privilege($1,c.oid,p||' WITH GRANT OPTION') OR (p IN ('SELECT','INSERT','UPDATE','REFERENCES') AND has_any_column_privilege($1,c.oid,p||' WITH GRANT OPTION')))) grant_options,
      CASE WHEN c.relkind='S' THEN ARRAY(SELECT p FROM unnest(ARRAY['SELECT','USAGE','UPDATE']) p WHERE has_sequence_privilege($1,c.oid,p)) ELSE ARRAY[]::text[] END sequence_privileges,
      CASE WHEN c.relkind='S' THEN has_sequence_privilege($1,c.oid,'SELECT WITH GRANT OPTION,USAGE WITH GRANT OPTION,UPDATE WITH GRANT OPTION') ELSE false END sequence_grants
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.oid=c.relowner
      WHERE ${userSchema} AND c.relkind IN ('r','p','v','m','f','S')`,
      [name],
    );
    for (const r of relations) {
      if (principals.some(([p]) => r.owner === p)) reject();
      const allowed =
        ingest && r.schema === context.schema
          ? (r.relkind === "S"
              ? importPrivileges.sequences
              : importPrivileges.tables)[r.name] || []
          : [];
      if (
        r.grant_options.length ||
        r.sequence_grants ||
        [...r.privileges, ...r.sequence_privileges].some(
          (p) => !allowed.includes(p),
        )
      )
        reject();
    }
    const { rows: schemas } = await c.query(
      `SELECT n.nspname,r.rolname owner,has_schema_privilege($1,n.oid,'USAGE') usage,has_schema_privilege($1,n.oid,'CREATE') create_privilege,has_schema_privilege($1,n.oid,'USAGE WITH GRANT OPTION,CREATE WITH GRANT OPTION') grant_option FROM pg_namespace n JOIN pg_roles r ON r.oid=n.nspowner WHERE ${userSchema}`,
      [name],
    );
    for (const s of schemas)
      if (
        principals.some(([p]) => s.owner === p) ||
        s.create_privilege ||
        s.grant_option ||
        (s.usage &&
          s.nspname !== "public" &&
          !(ingest && s.nspname === context.schema))
      )
        reject();
    const { rows: routines } = await c.query(
      `SELECT p.proname,p.prosrc,p.provolatile,p.proconfig,p.proretset,p.proisstrict,p.proleakproof,p.proparallel,p.prosecdef,p.prokind,r.rolname owner,t.typname result,l.lanname language,
      ARRAY(SELECT typname FROM unnest(p.proargtypes) WITH ORDINALITY a(id,i) JOIN pg_type z ON z.oid=a.id ORDER BY a.i) args,
      has_function_privilege($1,p.oid,'EXECUTE') executable,has_function_privilege($1,p.oid,'EXECUTE WITH GRANT OPTION') grant_option,
      EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a JOIN pg_roles u ON u.oid=a.grantee WHERE u.rolname=$1) direct_grant,
      e.extname,e.extversion,p.proacl IS NULL default_acl
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles r ON r.oid=p.proowner JOIN pg_type t ON t.oid=p.prorettype JOIN pg_language l ON l.oid=p.prolang
      LEFT JOIN pg_depend d ON d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e' LEFT JOIN pg_extension e ON e.oid=d.refobjid
      WHERE ${userSchema}`,
      [name],
    );
    for (const f of routines) {
      if (
        principals.some(([p]) => f.owner === p) ||
        f.grant_option ||
        f.direct_grant
      )
        reject();
      if (!f.executable) continue;
      const baseline =
        !f.prosecdef &&
        f.prokind === "f" &&
        f.owner === context.admin &&
        ((f.extname === "btree_gist" &&
          f.extversion === "1.7" &&
          f.language === "c" &&
          f.default_acl) ||
          (!f.extname &&
            publicRoutines[f.proname] ===
              createHash("sha256")
                .update(JSON.stringify(fingerprintFields.map((n) => f[n])))
                .digest("hex")));
      if (!baseline) reject();
    }
    const { rowCount: defaults } = await c.query(
      `SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a LEFT JOIN pg_roles u ON u.oid=a.grantee WHERE u.rolname=$1 OR (a.grantee=0 AND (d.defaclobjtype<>'f' OR a.privilege_type<>'EXECUTE' OR a.is_grantable)) LIMIT 1`,
      [name],
    );
    if (defaults) reject();
    // Database CONNECT/TEMP are the PG17 PUBLIC baseline; CREATE/ownership/grant options are not.
    const {
      rows: [db],
    } = await c.query(
      `SELECT r.rolname owner,has_database_privilege($1,d.oid,'CREATE') create_privilege,has_database_privilege($1,d.oid,'CREATE WITH GRANT OPTION,CONNECT WITH GRANT OPTION,TEMP WITH GRANT OPTION') grant_option FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba WHERE d.datname=current_database()`,
      [name],
    );
    if (
      principals.some(([p]) => db.owner === p) ||
      db.create_privilege ||
      db.grant_option
    )
      reject();
  }
}
