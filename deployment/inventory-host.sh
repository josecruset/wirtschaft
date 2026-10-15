#!/usr/bin/env bash
# Non-mutating inventory to be reviewed/run ONLY after separate Phase B authorization.
set -eu
[[ "${1:-}" == "--authorized-read-only" ]] || { echo 'Separate owner authorization for read-only host inventory is required.' >&2; exit 2; }
# No sudo, package installation, credentials, container environments, file crawling or writes.
uname -srm
id -un
command -v free >/dev/null && free -m
(df -h /; df -i /) 2>/dev/null
for tool in docker nginx caddy traefik ss ufw nft dig openssl timeout; do command -v "$tool" || true; done
local_docker=false
if command -v docker >/dev/null; then
 endpoint="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)}"
 case "$endpoint" in unix://*) local_docker=true;; *) echo 'Remote/unknown Docker endpoint skipped';; esac
fi
if "$local_docker"; then
 docker version --format '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}' || true
 docker compose version || true
 docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' || true
 docker network ls --format '{{.Name}}\t{{.Driver}}\t{{.Scope}}' || true
 docker volume ls --format '{{.Name}}\t{{.Driver}}' || true
 docker system df || true
fi
command -v ss >/dev/null && ss -lnt || true
# Permission denied is evidence of an unverified firewall, never a reason to escalate.
command -v ufw >/dev/null && ufw status || true
command -v nft >/dev/null && nft list ruleset || true
if command -v dig >/dev/null; then
 dig +time=3 +tries=1 +short wirtschaft.cruset.com A
 dig +time=3 +tries=1 +short wirtschaft.cruset.com AAAA
fi
if command -v timeout >/dev/null && command -v openssl >/dev/null; then
 timeout 10 openssl s_client -connect wirtschaft.cruset.com:443 -servername wirtschaft.cruset.com -verify_return_error </dev/null 2>/dev/null | openssl x509 -noout -issuer -subject -dates -ext subjectAltName || true
fi
# Backup destination/ownership, proxy config and SSH user are reviewed separately with the owner;
# never read unrelated configuration files or recursively list backup contents.
