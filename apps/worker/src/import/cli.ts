import { parseArgs } from "node:util";
import { Client } from "pg";
import { importHicp, importOfficial } from "./importer";
import { ImportError } from "./source";
export async function main() {
  const { values } = parseArgs({
    options: {
      family: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      "source-review": { type: "string" },
      history: { type: "string" },
      publish: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (
    !process.env.DATABASE_URL ||
    !values.from ||
    !values.to ||
    !values["source-review"] ||
    !values.history
  )
    throw new ImportError("configuration_required");
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    query_timeout: 35000,
    statement_timeout: 30000,
  });
  client.on("error", () =>
    console.error(JSON.stringify({ event: "import_connection_error" })),
  );
  try {
    await client.connect();
    const options = {
      from: values.from,
      to: values.to,
      sourceReview: values["source-review"],
      history: values.history,
      publish: values.publish,
    };
    if (values.family) await importOfficial(client, values.family, options);
    else await importHicp(client, options);
  } finally {
    await client.end();
  }
}
if (require.main === module)
  void main().catch((error) => {
    console.error(
      JSON.stringify({
        event: "import_cli_failed",
        code:
          error instanceof ImportError
            ? error.code
            : "configuration_or_database_failure",
      }),
    );
    process.exitCode = 1;
  });
