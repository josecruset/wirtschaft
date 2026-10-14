import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createApp, createDocument } from "./app";
async function generate() {
  const app = await createApp({ ready: async () => {} });
  try {
    await writeFile(
      resolve(__dirname, "../../../openapi/generated.json"),
      JSON.stringify(createDocument(app), null, 2) + "\n",
    );
  } finally {
    await app.close();
  }
}
void generate();
