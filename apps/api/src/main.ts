import { createApp, createDocument } from "./app";
async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid PORT");
  const app = await createApp();
  app
    .getHttpAdapter()
    .get(
      "/api/v1/openapi.json",
      (_req: unknown, res: { json: (value: unknown) => void }) =>
        res.json(createDocument(app)),
    );
  await app.listen(port, "0.0.0.0");
}
main().catch(() => {
  console.error("API startup failed; check configuration");
  process.exitCode = 1;
});
