// A lexical guard for trusted migration SQL, not an evaluator or SQL authorization boundary.
// PostgreSQL dollar-quoted bodies, nested comments, identifiers and strings are opaque.
export function statementKeywords(sql) {
  const statements = [];
  let words = [];
  let index = 0;
  while (index < sql.length) {
    if (/\s/.test(sql[index])) {
      index++;
      continue;
    }
    if (sql.startsWith("--", index)) {
      const end = sql.indexOf("\n", index + 2);
      index = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith("/*", index)) {
      let depth = 1;
      index += 2;
      while (depth && index < sql.length) {
        if (sql.startsWith("/*", index)) {
          depth++;
          index += 2;
        } else if (sql.startsWith("*/", index)) {
          depth--;
          index += 2;
        } else index++;
      }
      if (depth) throw new Error("Unterminated SQL comment");
      continue;
    }
    const dollar = sql
      .slice(index)
      .match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0];
    if (dollar) {
      const end = sql.indexOf(dollar, index + dollar.length);
      if (end < 0) throw new Error("Unterminated SQL dollar quote");
      index = end + dollar.length;
      continue;
    }
    if (sql[index] === "'" || sql[index] === '"') {
      const quote = sql[index];
      const escape =
        quote === "'" && /(?:^|[^A-Za-z0-9_$])[eE]$/.test(sql.slice(0, index));
      let closed = false;
      index++;
      while (index < sql.length) {
        if (escape && sql[index] === "\\") {
          index += 2;
          continue;
        }
        if (sql[index] === quote) {
          index++;
          if (sql[index] === quote) {
            index++;
            continue;
          }
          closed = true;
          break;
        }
        index++;
      }
      if (!closed) throw new Error("Unterminated SQL quote");
      continue;
    }
    if (sql[index] === ";") {
      if (words.length) statements.push(words);
      words = [];
      index++;
      continue;
    }
    const word = sql.slice(index).match(/^[A-Za-z_][A-Za-z0-9_$]*/)?.[0];
    if (word) {
      words.push(word.toUpperCase());
      index += word.length;
    } else index++;
  }
  if (words.length) statements.push(words);
  return statements;
}
export function assertNoTransactionControl(sql) {
  for (const words of statementKeywords(sql)) {
    if (
      [
        "BEGIN",
        "COMMIT",
        "END",
        "ROLLBACK",
        "ABORT",
        "SAVEPOINT",
        "RELEASE",
      ].includes(words[0]) ||
      (words[0] === "START" && words[1] === "TRANSACTION") ||
      (words[0] === "PREPARE" && words[1] === "TRANSACTION") ||
      (words[0] === "SET" &&
        (words[1] === "TRANSACTION" ||
          words.slice(1, 5).join(" ") ===
            "SESSION CHARACTERISTICS AS TRANSACTION"))
    )
      throw new Error("Migration contains transaction control");
    if (words[0] === "SET" && words.includes("STANDARD_CONFORMING_STRINGS"))
      throw new Error("Migration cannot change SQL string parsing");
  }
}
