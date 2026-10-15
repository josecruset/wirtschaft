#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
project="wirtschaft-smoke-${GITHUB_RUN_ID:-$$}"
env_file=".env.compose-test"
compose=(docker compose --env-file "$env_file" -p "$project" -f compose.yaml)
cleanup() { "${compose[@]}" down --remove-orphans >/dev/null; }
trap cleanup EXIT
"${compose[@]}" config --quiet
"${compose[@]}" --profile test build
"${compose[@]}" up -d --wait --wait-timeout 180
"${compose[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(async r=>{if(r.status!==200||(await r.json()).status!=='ok')process.exit(1)})"
"${compose[@]}" exec -T worker node -e "fetch('http://127.0.0.1:3002/health').then(async r=>{if(r.status!==200||(await r.json()).mode!=='idle')process.exit(1)})"
# Exercise the exposed web entrypoint, proxy, asset delivery, OpenAPI and denied resource paths.
web_port="$("${compose[@]}" port web 8080 | sed 's/.*://')"
SMOKE_BASE_URL="http://127.0.0.1:$web_port" node scripts/smoke-http.mjs
"${compose[@]}" run --rm --no-deps migrate
# Real migration integration tests run inside an ephemeral Node container on the isolated network.
"${compose[@]}" run --rm --no-deps db-test
# Dashboard capacity through the real proxy stays independent of auth/public requests.
"${compose[@]}" restart api
"${compose[@]}" up -d --wait --wait-timeout 180
"${compose[@]}" exec -T worker node --input-type=module - < scripts/smoke-dashboard-limits.mjs
"${compose[@]}" exec -T worker node --input-type=module - < scripts/smoke-formula-limits.mjs
# Reset capacity, then exercise the real Nginx path from distinct API/worker network clients.
# No forwarded identity is required: the documented policy is global, not per-client.
"${compose[@]}" restart api
"${compose[@]}" up -d --wait --wait-timeout 180
api_client_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$("${compose[@]}" ps -q api)")"
worker_client_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$("${compose[@]}" ps -q worker)")"
[[ -n "$api_client_ip" && -n "$worker_client_ip" && "$api_client_ip" != "$worker_client_ip" ]]
"${compose[@]}" exec -T api node --input-type=module - client < scripts/smoke-rate-limit.mjs
"${compose[@]}" exec -T worker node --input-type=module - client < scripts/smoke-rate-limit.mjs
"${compose[@]}" exec -T worker node --input-type=module - exhaust < scripts/smoke-rate-limit.mjs
# Capacity exhaustion above must not interfere with the independent outage/recovery checks.
"${compose[@]}" restart api
"${compose[@]}" up -d --wait --wait-timeout 180
# Confirm database loss propagates through readiness; restarting it restores service health.
"${compose[@]}" stop db
"${compose[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>{if(r.status!==503)process.exit(1)})"
"${compose[@]}" exec -T worker node -e "fetch('http://127.0.0.1:3002/health').then(r=>{if(r.status!==503)process.exit(1)})"
"${compose[@]}" start db
"${compose[@]}" up -d --wait --wait-timeout 180
SMOKE_BASE_URL="http://127.0.0.1:$web_port" node scripts/smoke-http.mjs
# Opt-in synthetic publication in the isolated test database only; never startup data.
"${compose[@]}" run --rm --no-deps -e SEED_FIXTURES=1 db-test node db/fixtures/comparison.mjs
"${compose[@]}" run --rm --no-deps -e SEED_FIXTURES=1 db-test node db/fixtures/auth.mjs
"${compose[@]}" run --rm --no-deps -e SEED_FIXTURES=1 db-test node db/fixtures/cross-analysis.mjs
# Retained actual official snapshots are separate from synthetic fixtures; test database only.
"${compose[@]}" run --rm --no-deps -e SEED_FIXTURES=1 db-test node db/fixtures/official.mjs
SMOKE_PROJECT="$project" SMOKE_BASE_URL="http://127.0.0.1:$web_port" pnpm test:e2e
printf 'Compose smoke passed. Test volume retained under project %s.\n' "$project"
