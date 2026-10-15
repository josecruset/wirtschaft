import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  configuration,
  compose,
  docker,
  ensure,
  protectedFile,
  uniqueOutput,
} from "./lib.mjs";
import { createHash } from "node:crypto";
export const hashLedger = (ledger) =>
  createHash("sha256").update(JSON.stringify(ledger)).digest("hex");
export function rollbackPlan(current, previous, compatibility) {
  ensure(
    /^[a-f0-9]{40}$/.test(current.commit) &&
      /^[a-f0-9]{40}$/.test(previous.commit) &&
      current.commit !== previous.commit,
    "Exact distinct releases required",
  );
  ensure(
    compatibility.from === current.commit &&
      compatibility.to === previous.commit &&
      compatibility.schemaChecksum === hashLedger(current.ledger) &&
      compatibility.ownerApprovalReference?.length > 3 &&
      compatibility.compatible === true,
    "Reviewed schema compatibility and owner approval reference required",
  );
  for (const value of Object.values(previous.images))
    ensure(
      /@sha256:[a-f0-9]{64}$/.test(value),
      "Pinned previous images required",
    );
  ensure(
    Object.keys(previous.images).sort().join(",") === "api,migrate,web,worker",
    "Exact previous application images required",
  );
  return {
    execute: false,
    from: current.commit,
    to: previous.commit,
    images: previous.images,
    retainedSchemaChecksum: hashLedger(current.ledger),
    steps: [
      "Obtain separate Phase C rollback approval and maintenance window",
      "Verify encrypted backup and isolated restore drill",
      "Keep current PostgreSQL volume and all applied migrations",
      "Stop api and idle worker; retain private proxy gate",
      "Select approved previous web/api/worker digests only; do NOT run previous migrate image",
      "Start previous application images with --no-deps and verify TLS/auth/health",
      "Retain failed release evidence; no schema down or automatic restore",
    ],
  };
}
export async function deploymentPlan(env) {
  const e = await configuration(env);
  docker(e, compose(e, ["config", "--quiet"]));
  return {
    execute: false,
    phase: "A",
    commit: e.RELEASE_SHA,
    project: e.COMPOSE_PROJECT_NAME,
    proxy: e.PROXY_MODE ?? "nginx",
    origin: "https://wirtschaft.cruset.com",
    gates: [
      "Phase B: separate owner authorization before even read-only ssh staging inventory",
      "Review actual proxy/ports/DNS A+AAAA/TLS/architecture/disk/secrets/backup destination",
      "Phase C: separate explicit owner deployment approval after PR review",
      "Keep all routes access-controlled and mail disabled until #20/#23 cleared",
    ],
    steps: [
      "Check approved image digests and architecture; authorize registry pull separately",
      "Verify current and rollback release records and schema compatibility",
      "Stop api/worker/importer writers; keep private proxy gate",
      "Start/check private db; encrypted backup and isolated restore drill (or record verified first empty DB)",
      "Run approved migration bootstrap ONCE with --no-deps and record ledger including 0010",
      "Start api/worker/web with --no-deps; never seed or import automatically",
      "Check valid public TLS certificate, HTTP redirect, all-route 401 without edge credentials, authenticated health, no direct API/DB ports",
      "Write protected release record with exact digests, commit, ledger, backup/drill and operator approval references",
    ],
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [mode, ...args] = process.argv.slice(2);
    ensure(
      !args.includes("--execute"),
      "Phase A planner never deploys or rolls back",
    );
    if (mode === "verify" || mode === "deploy") {
      const p = await deploymentPlan(args[0]);
      console.log(JSON.stringify(p, null, 2));
    } else if (mode === "rollback") {
      const docs = [];
      for (const p of args) {
        await protectedFile(p);
        docs.push(JSON.parse(await readFile(p, "utf8")));
      }
      ensure(
        docs.length === 3,
        "Current/previous/compatibility records required",
      );
      console.log(JSON.stringify(rollbackPlan(...docs), null, 2));
    } else if (mode === "record") {
      const [env, output] = args;
      await protectedFile(env);
      const e = await configuration(env);
      const { snapshot } = await import("./backup.mjs");
      const { localDocker } = await import("./lib.mjs");
      localDocker();
      const images = {};
      for (const n of ["api", "worker", "migrate", "web"]) {
        const expected = e[n.toUpperCase() + "_IMAGE"];
        const image = JSON.parse(docker(e, ["image", "inspect", expected]))[0];
        ensure(
          image.Config.Labels?.["org.opencontainers.image.revision"] ===
            e.RELEASE_SHA,
          "Image revision differs",
        );
        const id = docker(e, compose(e, ["ps", "-aq", n])).trim();
        ensure(id && !id.includes("\n"), "Exact service container required");
        const actual = JSON.parse(docker(e, ["inspect", id]))[0];
        ensure(
          actual.Image === image.Id,
          "Running image differs from approved digest",
        );
        images[n] = expected;
      }
      const ledger = snapshot(e).ledger;
      const handle = await uniqueOutput(output);
      await handle.writeFile(
        JSON.stringify(
          {
            commit: e.RELEASE_SHA,
            recordedAt: new Date().toISOString(),
            images,
            status:
              "technical-evidence-only; attach separate approval and backup/drill references",
            ledger,
          },
          null,
          2,
        ) + "\n",
      );
      await handle.close();
      console.log("Protected release record created locally");
    } else throw new Error("Unknown plan");
  } catch {
    console.error(
      "Staging preparation refused; inspect protected inputs and separate authorization gates",
    );
    process.exitCode = 1;
  }
}
