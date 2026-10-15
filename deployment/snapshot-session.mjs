import { randomBytes } from "node:crypto";
import { compose, processDocker, ensure } from "./lib.mjs";
// One long-lived read-only transaction; stdout is bounded JSON RPC, never logged.
export async function openSnapshot(e) {
  const child = processDocker(
    e,
    compose(e, [
      "exec",
      "-T",
      "db",
      "sh",
      "-c",
      'export PGAPPNAME=wirtschaft-backup-snapshot; exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ]),
  );
  let buffer = "",
    pending,
    failed = false;
  const fail = () => {
    failed = true;
    pending?.reject(new Error("Backup snapshot session failed"));
    pending = undefined;
  };
  child.p.stdout.setEncoding("utf8");
  child.p.stdout.on("data", (data) => {
    buffer += data;
    if (buffer.length > 4 * 1024 * 1024) {
      fail();
      child.p.kill();
      return;
    }
    if (!pending) {
      fail();
      child.p.kill();
      return;
    }
    const boundary = "\n" + pending.marker + "\n";
    const end = buffer.indexOf(boundary);
    if (end < 0) return;
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + boundary.length);
    const job = pending;
    pending = undefined;
    try {
      job.resolve(JSON.parse(line));
    } catch {
      job.reject(new Error("Invalid snapshot response"));
    }
  });
  child.done.then(() => {
    if (pending) fail();
  }, fail);
  let closed = false;
  async function query(sql) {
    ensure(!pending && !failed, "Snapshot session unavailable");
    return new Promise((resolve, reject) => {
      const marker = "WIRTSCHAFT_SNAPSHOT_" + randomBytes(16).toString("hex");
      pending = { resolve, reject, marker };
      child.p.stdin.write(sql + "\n\\echo " + marker + "\n");
    });
  }
  try {
    const id = await query(
      "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='30s'; SET LOCAL lock_timeout='1s'; SET LOCAL idle_in_transaction_session_timeout='300s'; SELECT to_json(pg_export_snapshot());",
    );
    ensure(/^[0-9A-Fa-f-]+$/.test(id), "Invalid exported snapshot");
    await query(
      "SET LOCAL application_name='wirtschaft-backup-snapshot-exported'; SELECT to_json(true);",
    );
    return {
      id,
      query,
      close: async () => {
        if (closed) return;
        closed = true;
        child.p.stdin.end("ROLLBACK;\n");
        await child.done;
      },
    };
  } catch (error) {
    child.p.kill();
    throw error;
  }
}
