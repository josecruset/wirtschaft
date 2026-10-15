import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ensure, uniqueOutput } from "./lib.mjs";
export async function renderProxy(input) {
  const expected = [
    "httpListen",
    "httpsListen",
    "certificate",
    "certificateKey",
    "authFile",
    "upstreamPort",
  ];
  ensure(
    Object.keys(input).length === expected.length &&
      expected.every((k) => Object.hasOwn(input, k)),
    "Exact reviewed proxy inputs required",
  );
  for (const name of ["httpListen", "httpsListen"])
    ensure(
      /^(?:127\.0\.0\.1:|0\.0\.0\.0:|\[::\]:)?[0-9]{1,5}$/.test(input[name]) &&
        Number(input[name].split(":").at(-1)) >= 1 &&
        Number(input[name].split(":").at(-1)) <= 65535,
      "Explicit verified listeners required",
    );
  for (const name of ["certificate", "certificateKey", "authFile"])
    ensure(
      /^\/[a-zA-Z0-9_./-]+$/.test(input[name]) &&
        !input[name].split("/").includes(".."),
      "Safe absolute host paths required",
    );
  ensure(
    Number.isInteger(input.upstreamPort) &&
      input.upstreamPort >= 1024 &&
      input.upstreamPort <= 65535,
    "Verified loopback port required",
  );
  let text = await readFile(
    new URL("./nginx.conf.template", import.meta.url),
    "utf8",
  );
  for (const [key, value] of Object.entries({
    HTTP_LISTEN: input.httpListen,
    HTTPS_LISTEN: input.httpsListen,
    CERTIFICATE: input.certificate,
    CERTIFICATE_KEY: input.certificateKey,
    AUTH_FILE: input.authFile,
    UPSTREAM_PORT: input.upstreamPort,
  }))
    text = text.replaceAll("@@" + key + "@@", String(value));
  return text;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [input, output] = process.argv.slice(2);
    const text = await renderProxy(JSON.parse(await readFile(input, "utf8")));
    const handle = await uniqueOutput(output);
    await handle.writeFile(text);
    await handle.close();
    console.log("Proxy template rendered locally; not installed or reloaded");
  } catch {
    console.error(
      "Proxy preparation failed; inspect reviewed listener/path inputs",
    );
    process.exitCode = 1;
  }
}
