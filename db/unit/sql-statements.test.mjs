import { test } from "node:test";
import assert from "node:assert/strict";
import { assertNoTransactionControl } from "../sql-statements.mjs";
for (const sql of [
  "-- BEGIN; COMMIT\nSELECT 1;",
  "/* ROLLBACK /* COMMIT; */ BEGIN */ SELECT 1;",
  "SELECT 'COMMIT; it''s safe', E'ROLLBACK; \\'BEGIN', \"BEGIN\";",
  "CREATE FUNCTION example() RETURNS void LANGUAGE plpgsql AS $body$ BEGIN RAISE NOTICE 'COMMIT'; END; $body$;",
  "CREATE FUNCTION text_value() RETURNS text LANGUAGE sql AS $$SELECT 'BEGIN; END'$$;",
  "PREPARE read_fixture AS SELECT 1; EXECUTE read_fixture;",
])
  test(
    "allows transaction words in SQL literals/bodies/comments: " +
      sql.slice(0, 35),
    () => assert.doesNotThrow(() => assertNoTransactionControl(sql)),
  );
for (const sql of [
  "BEGIN;",
  "START /* comment */ TRANSACTION;",
  "SELECT 1; COMMIT;",
  "-- ok\n ROLLBACK WORK;",
  "END;",
  "ABORT;",
  "SAVEPOINT a;",
  "RELEASE SAVEPOINT a;",
  "PREPARE TRANSACTION 'x';",
  "COMMIT PREPARED 'x';",
  "SET TRANSACTION READ ONLY;",
  "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;",
])
  test("rejects actual transaction statement: " + sql, () =>
    assert.throws(() => assertNoTransactionControl(sql), /transaction control/),
  );
for (const sql of [
  "SELECT 'unterminated",
  "/* unmatched",
  "SELECT $x$unmatched",
])
  test("rejects malformed SQL quoting", () =>
    assert.throws(() => assertNoTransactionControl(sql), /Unterminated/));
test("refuses changes to lexical string parsing", () =>
  assert.throws(
    () => assertNoTransactionControl("SET standard_conforming_strings=off;"),
    /string parsing/,
  ));
