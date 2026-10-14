#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
project="wirtschaft-smoke-${GITHUB_RUN_ID:-$$}"
env_file=".env.compose-test"
compose=(docker compose --env-file "$env_file" -p "$project" -f compose.yaml)
cleanup() { "${compose[@]}" down --remove-orphans >/dev/null; }
trap cleanup EXIT
"${compose[@]}" config --quiet
"${compose[@]}" build
"${compose[@]}" up -d --wait --wait-timeout 180
"${compose[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(async r=>{if(r.status!==200||(await r.json()).status!=='ok')process.exit(1)})"
"${compose[@]}" exec -T worker node -e "fetch('http://127.0.0.1:3002/health').then(async r=>{if(r.status!==200||(await r.json()).mode!=='idle')process.exit(1)})"
# Exercise the exposed web entrypoint, proxy, asset delivery, OpenAPI and denied resource paths.
web_port="$("${compose[@]}" port web 8080 | sed 's/.*://')"
SMOKE_BASE_URL="http://127.0.0.1:$web_port" node scripts/smoke-http.mjs
"${compose[@]}" run --rm --no-deps migrate
# Real migration integration tests run inside an ephemeral Node container on the isolated network.
"${compose[@]}" run --rm --no-deps -v "$PWD/db/test:/app/db/test:ro" -e TEST_DATABASE_URL="postgresql://wirtschaft:fixture-only-not-a-secret@db:5432/wirtschaft_test" migrate node --test db/test/*.test.mjs
# Confirm database loss propagates through readiness; restarting it restores service health.
"${compose[@]}" stop db
"${compose[@]}" exec -T api node -e "fetch('http://127.0.0.1:3000/api/v1/health').then(r=>{if(r.status!==503)process.exit(1)})"
"${compose[@]}" exec -T worker node -e "fetch('http://127.0.0.1:3002/health').then(r=>{if(r.status!==503)process.exit(1)})"
"${compose[@]}" start db
"${compose[@]}" up -d --wait --wait-timeout 180
SMOKE_BASE_URL="http://127.0.0.1:$web_port" node scripts/smoke-http.mjs
printf 'Compose smoke passed. Test volume retained under project %s.\n' "$project"
