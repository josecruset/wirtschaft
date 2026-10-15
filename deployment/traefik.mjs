// Render a file-provider fragment only. Never contact, install or reload a proxy.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ensure, uniqueOutput } from "./lib.mjs";

export function traefikConfiguration(input) {
  const keys = [
    "project",
    "httpEntryPoint",
    "httpsEntryPoint",
    "certificateResolver",
    "authFile",
  ];
  ensure(
    Object.keys(input).length === keys.length &&
      keys.every((key) => Object.hasOwn(input, key)),
    "Exact reviewed proxy inputs required",
  );
  ensure(
    /^wirtschaft-[a-z0-9-]+$/.test(input.project),
    "Reviewed unique project required",
  );
  const identifier = (value) =>
    typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(value);
  ensure(
    identifier(input.httpEntryPoint) &&
      identifier(input.httpsEntryPoint) &&
      input.httpEntryPoint !== input.httpsEntryPoint &&
      (input.certificateResolver === null ||
        identifier(input.certificateResolver)),
    "Reviewed distinct entrypoints and resolver (or explicit existing certificate) required",
  );
  ensure(
    typeof input.authFile === "string" &&
      /^\/[a-zA-Z0-9_./-]+$/.test(input.authFile) &&
      !input.authFile.split("/").includes(".."),
    "Safe absolute in-proxy usersFile path required",
  );
  const p = input.project,
    origin = "wirtschaft.cruset.com",
    name = (suffix) => p + "-" + suffix,
    observation = { accessLogs: false, metrics: false, tracing: false };
  return {
    http: {
      routers: {
        [name("http")]: {
          entryPoints: [input.httpEntryPoint],
          rule: "Host(`" + origin + "`)",
          middlewares: [name("redirect")],
          service: "noop@internal",
          observability: observation,
        },
        [name("https")]: {
          entryPoints: [input.httpsEntryPoint],
          rule: "Host(`" + origin + "`)",
          middlewares: [name("auth"), name("body"), name("headers")],
          service: name("web"),
          tls: {
            options: name("tls"),
            ...(input.certificateResolver === null
              ? {}
              : { certResolver: input.certificateResolver }),
          },
          observability: observation,
        },
      },
      middlewares: {
        [name("redirect")]: {
          redirectScheme: { scheme: "https", port: "443", permanent: true },
        },
        [name("body")]: { buffering: { maxRequestBodyBytes: 16384 } },
        [name("auth")]: {
          basicAuth: { usersFile: input.authFile, removeHeader: true },
        },
        [name("headers")]: {
          headers: {
            customRequestHeaders: {
              Host: origin,
              Forwarded: "",
              "X-Forwarded-For": "",
              "X-Forwarded-Host": "",
              "X-Forwarded-Port": "",
              "X-Forwarded-Proto": "https",
              "X-Real-IP": "",
              "X-User-Id": "",
              "X-Admin": "",
            },
            stsSeconds: 300,
            contentTypeNosniff: true,
            referrerPolicy: "no-referrer",
          },
        },
      },
      services: {
        [name("web")]: {
          loadBalancer: {
            servers: [{ url: "http://" + name("web") + ":8080" }],
            passHostHeader: true,
            serversTransport: name("transport"),
          },
        },
      },
      serversTransports: {
        [name("transport")]: {
          forwardingTimeouts: {
            dialTimeout: "3s",
            responseHeaderTimeout: "15s",
          },
        },
      },
    },
    tls: {
      options: {
        [name("tls")]: {
          minVersion: "VersionTLS12",
          maxVersion: "VersionTLS13",
          sniStrict: true,
        },
      },
    },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [input, output, ...extra] = process.argv.slice(2);
    ensure(!extra.length, "Input and unique external output only");
    const config = traefikConfiguration(
      JSON.parse(await readFile(input, "utf8")),
    );
    // JSON is YAML-compatible; .yaml extension enables Traefik's file provider.
    ensure(output.endsWith(".yaml"), "File-provider .yaml output required");
    const file = await uniqueOutput(output);
    await file.writeFile(JSON.stringify(config, null, 2) + "\n");
    await file.close();
    console.log("Traefik fragment rendered locally; not installed or reloaded");
  } catch {
    console.error(
      "Traefik preparation refused; review non-secret proxy inputs",
    );
    process.exitCode = 1;
  }
}
