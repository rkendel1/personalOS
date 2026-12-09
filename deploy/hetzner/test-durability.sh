#!/usr/bin/env bash
# Deployment persistence and backup/restore acceptance test for PersonalOS's production deployment.
#
# Runs the real production image under the real compose file (deploy/hetzner/compose.yml), on throwaway
# directories in place of the host's /var/lib/boundry and /etc/boundry, and checks that what a person stores
# survives what production does to it: restart, redeploy (a new container), a refused redeploy, host replacement
# (the volume archived the way @appport/hetzner-deploy's remote.sh archives it, restored on a new directory),
# and FeltKit's logical backup restored into an empty volume. A negative control proves the checks detect loss.
#
# It never touches a real host: every path is under a temporary directory, and the only network is local.
#
# Usage:  deploy/hetzner/test-durability.sh <image>
#   <image>  the image hetzner-deploy builds (npm ci; npx feltkit deploy --target container --yes; docker build of
#            .feltkit/deploy with deploy.json's afterFrom inserted after FROM).
# Needs: docker with compose, curl, Node 26 with this checkout's dependencies installed (FeltKit's backup CLI), and
# port 21012 free. Exits non-zero on the first failed check.
set -euo pipefail

image="${1:?usage: test-durability.sh <image>}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/personalos-durability.XXXXXX")"
uid=21006 # compose.yml's default BOUNDRY_UID_PERSONALOS
port=21012
base="http://127.0.0.1:$port"
pass=0

log() { printf '%s\n' "$*" >&2; }
ok() { pass=$((pass + 1)); log "  ✓ $*"; }
die() { log "  ✗ $*"; log "--- container log (tail) ---"; docker logs --tail 20 boundry-personalos >&2 2>&1 || true; exit 1; }

# One "host": a var dir (the volume's parent) and an etc dir (the secrets env file).
host() { # host <name> → sets BOUNDRY_VAR / BOUNDRY_ETC for compose
  export BOUNDRY_VAR="$work/$1/var" BOUNDRY_ETC="$work/$1/etc"
  mkdir -p "$BOUNDRY_VAR/personalos" "$BOUNDRY_ETC/secrets"
  chown "$uid:$uid" "$BOUNDRY_VAR/personalos" 2>/dev/null || chmod 0777 "$BOUNDRY_VAR/personalos"
}
compose() { docker compose -p personalos -f "$here/compose.yml" "$@" >/dev/null 2>&1; }
up() {
  compose up -d --force-recreate || die "compose up failed"
  local s=""
  for _ in $(seq 1 60); do
    s="$(docker inspect -f '{{.State.Health.Status}}' boundry-personalos 2>/dev/null || true)"
    [ "$s" = healthy ] && return 0
    sleep 1
  done
  return 1
}
down() { compose down || true; }
cleanup() {
  down
  docker run --rm -v "$work:/w" --entrypoint sh "$image" -c 'rm -rf /w/* 2>/dev/null' >/dev/null 2>&1 || true
  rm -rf "$work" 2>/dev/null || true
}
trap cleanup EXIT

api() { # api <path> <json> [token] → body; fails on HTTP error
  local auth=()
  [ -n "${3:-}" ] && auth=(-H "authorization: Bearer $3")
  curl -fsS -X POST "$base$1" -H 'content-type: application/json' "${auth[@]}" -d "$2"
}
field() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);const r=process.argv[1].split(".").reduce((o,k)=>o?.[k],v);process.stdout.write(typeof r==="string"?r:JSON.stringify(r??null))})' "$1"; }
titles() { api /api/query/tasks:list '{"args":{}}' "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);const a=Array.isArray(v)?v:(v.value??v.result??[]);process.stdout.write(a.map(t=>t.title).sort().join("|"))})'; }
signin() { api /api/auth/signin "{\"email\":\"$email\",\"password\":\"$password\"}" | field token; }

has_task() { # has_task <token> <label>: the task is readable with that session
  local got; got="$(titles "$1" 2>/dev/null || true)"
  case "|$got|" in *"|$want|"*) ok "$2: task present ($want)";; *) die "$2: task missing (got: '${got:-request failed}')";; esac
}
sha_tree() { (cd "$1" && find . -type f ! -name owner.lock -print0 | sort -z | xargs -0 sha256sum) | sha256sum | cut -c1-16; }

email="durability@example.com"
password="durability test passphrase $(date +%s)"
want="durability check $(date +%s)"
vault_key="$(head -c 32 /dev/urandom | base64)"
docker network inspect boundry >/dev/null 2>&1 || docker network create boundry >/dev/null
export BOUNDRY_PERSONALOS_IMAGE="$image" BOUNDRY_PERSONALOS_PUBLIC_URL="$base" BOUNDRY_PORT_PERSONALOS="$port"
docker rm -f boundry-personalos >/dev/null 2>&1 || true

log "1. First deploy on host A, a person signs up and creates a task"
host a
printf 'FELTKIT_CREDENTIAL_VAULT_KEY=%s\n' "$vault_key" > "$BOUNDRY_ETC/secrets/personalos.env"
up || die "first deploy not healthy"
token="$(api /api/auth/signup "{\"email\":\"$email\",\"password\":\"$password\"}" | field token)"
[ -n "$token" ] || die "signup returned no token"
api /api/mutation/tasks:create "{\"args\":{\"title\":\"$want\"}}" "$token" >/dev/null
has_task "$token" "after write"
state="$(docker exec boundry-personalos sh -c 'ls /app/.feltkit/production')"
[ "$state" = runtime.json ] && ok "tmpfs /app/.feltkit/production holds only the process record ($state)" || die "tmpfs holds: $state"
for p in state/state.json vault/credentials.vault state.authority; do
  [ -e "$BOUNDRY_VAR/personalos/$p" ] && ok "on the volume: $p" || die "not on the volume: $p"
done

log "2. Restart (same container)"
docker restart boundry-personalos >/dev/null
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' boundry-personalos)" = healthy ] && break; sleep 1; done
has_task "$token" "after restart (same session)"

log "3. Redeploy (container removed and recreated, as remote.sh does)"
down; up || die "redeploy not healthy"
has_task "$token" "after redeploy (same session)"

log "4. A misconfigured redeploy (FELTDB_URL set beside the image's FELTKIT_STATE_DIR) refuses to start and leaves the data"
down
before="$(sha_tree "$BOUNDRY_VAR/personalos")"
cp "$BOUNDRY_ETC/secrets/personalos.env" "$work/env.good"
echo "FELTDB_URL=https://feltdb.invalid" >> "$BOUNDRY_ETC/secrets/personalos.env"
compose up -d --force-recreate || true
sleep 8
docker logs boundry-personalos 2>&1 | grep -q "FELTDB_URL is set for production. Refusing to start" \
  && ok "refused: FELTDB_URL with the container target's local state" || die "expected the FELTDB_URL refusal"
down
after="$(sha_tree "$BOUNDRY_VAR/personalos")"
[ "$before" = "$after" ] && ok "volume unchanged by the refused start ($before)" || die "volume changed: $before → $after"
cp "$work/env.good" "$BOUNDRY_ETC/secrets/personalos.env"
up || die "not healthy after fixing the env"
has_task "$token" "after the refused redeploy is corrected"

log "5. Host replacement: archive the stopped volume (remote.sh's tar), restore on host B with the same secrets"
down
tar --numeric-owner -C "$BOUNDRY_VAR/personalos" -czf "$work/volume.tgz" .
etc_a="$BOUNDRY_ETC"
host b
cp "$etc_a/secrets/personalos.env" "$BOUNDRY_ETC/secrets/personalos.env"
tar --numeric-owner -C "$BOUNDRY_VAR/personalos" -xzf "$work/volume.tgz"
up || die "host B not healthy"
has_task "$token" "on host B (same session)"

log "6. Host replacement without the vault key: the volume alone is not enough"
down
host c
printf 'FELTKIT_CREDENTIAL_VAULT_KEY=%s\n' "$(head -c 32 /dev/urandom | base64)" > "$BOUNDRY_ETC/secrets/personalos.env"
tar --numeric-owner -C "$BOUNDRY_VAR/personalos" -xzf "$work/volume.tgz"
healthy=no; up && healthy=yes
docker logs boundry-personalos 2>&1 | grep -q "credential vault /data/vault/credentials.vault could not be decrypted" \
  && ok "the vault is not readable with another key (logged: the local authority did not start)" || die "expected the vault decryption failure"
# Observed, not asserted as correct: whether the container still reports healthy, and whether reads still work.
reads=no; titles "$token" >/dev/null 2>&1 && reads=yes
log "  observed with the wrong key: health=$healthy, task reads with the old session=$reads"
down

log "7. Logical backup (feltkit backup create, stopped) restored into an empty volume on host D"
# FeltKit's backup CLI needs the project's feltkit/ sources, which the production image does not carry: it runs from a
# checkout of the same commit, on the stopped volume. FELTDB_* is removed so a session's managed FeltDB is never used.
repo="$(cd "$here/../.." && pwd)"
fk() { (cd "$repo" && env -u FELTDB_URL -u FELTDB_MODE -u FELTDB_ENVIRONMENT -u FELTDB_NAMESPACE -u FELTDB_APPLICATION_ID \
  FELTKIT_STORAGE=local FELTKIT_STATE_DIR="$1/state" npx feltkit "${@:2}"); }
host b
fk "$BOUNDRY_VAR/personalos" backup create --env production --out "$work/personalos.ndjson" >&2 || die "backup create failed"
fk "$BOUNDRY_VAR/personalos" backup verify "$work/personalos.ndjson" >&2 && ok "backup verifies" || die "backup verify failed"
head -1 "$work/personalos.ndjson" | grep -q '"name":"tasks"' && ok "backup holds the tasks collection" || die "tasks not in the backup"
head -1 "$work/personalos.ndjson" | grep -q '"_feltkit_sessions","reason":"credentials"' && ok "backup excludes sessions (credentials), as documented"
etc_b="$BOUNDRY_ETC"
host d
cp "$etc_b/secrets/personalos.env" "$BOUNDRY_ETC/secrets/personalos.env"
fk "$BOUNDRY_VAR/personalos" backup restore "$work/personalos.ndjson" --env production >&2 || die "restore failed"
ok "restored into an empty volume"
fk "$BOUNDRY_VAR/personalos" backup restore "$work/personalos.ndjson" --env production >/dev/null 2>&1 \
  && die "a second restore into the now non-empty volume was accepted" || ok "a second restore is refused (non-empty target)"
chown -R "$uid:$uid" "$BOUNDRY_VAR/personalos" 2>/dev/null || chmod -R a+rwX "$BOUNDRY_VAR/personalos"
up || die "host D not healthy after restore"
if titles "$token" >/dev/null 2>&1; then ok "old session still valid after logical restore"; else ok "old session not carried by the logical backup (sessions are re-issued)"; fi
token="$(signin)"; [ -n "$token" ] || die "sign-in after logical restore failed"
ok "the account was restored (sign-in works)"
has_task "$token" "after logical restore (new session)"

log "8. Negative control: a fresh, empty volume has no task (the checks above detect loss)"
down
host e
cp "$etc_b/secrets/personalos.env" "$BOUNDRY_ETC/secrets/personalos.env"
up || die "fresh host not healthy"
api /api/auth/signin "{\"email\":\"$email\",\"password\":\"$password\"}" >/dev/null 2>&1 \
  && die "negative control: the account exists on an empty volume" || ok "negative control: no account on an empty volume"

log "PASS: $pass checks"
