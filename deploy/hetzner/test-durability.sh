#!/usr/bin/env bash
# Deployment persistence and backup/restore acceptance test for PersonalOS's production deployment.
#
# Runs the real production image under the real compose file (deploy/hetzner/compose.yml), on throwaway
# directories in place of the host's /var/lib/boundry and /etc/boundry, and checks that what a person stores
# survives what production does to it: restart, redeploy (a new container), a refused redeploy, host replacement
# (the volume archived the way @appport/hetzner-deploy's remote.sh archives it, restored on a new directory),
# and FeltKit's logical backup restored into an empty volume. A negative control proves the checks detect loss.
#
# Readiness (F-20, docs/production-readiness/DATA-DURABILITY.md): a wrong or missing vault key, or an authority that does
# not start, must fail /_feltkit/health (the container's health check) while the process stays alive, and must make
# @appport/hetzner-deploy's own remote.sh roll a deployment back (steps 9-11 run that script, unmodified, against
# throwaway directories).
#
# It never touches a real host: every path is under a temporary directory, and the only network is local.
#
# Usage:  deploy/hetzner/test-durability.sh <image> [<baseline-image>]
#   <image>           the image hetzner-deploy builds (npm ci; npx feltkit deploy --target container --yes; docker build of
#                     .feltkit/deploy with deploy.json's afterFrom inserted after FROM).
#   <baseline-image>  optional: an image built before the readiness check; step 12 records how it behaved (the old
#                     behavior: a deployment with a wrong vault key passes verification).
# Needs: docker with compose, curl, Node 26 with this checkout's dependencies installed (FeltKit's backup CLI), and
# port 21012 free. Exits non-zero on the first failed check.
set -euo pipefail

image="${1:?usage: test-durability.sh <image> [<baseline-image>]}"
baseline="${2:-}"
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
docker_health() { docker inspect -f '{{.State.Health.Status}}' boundry-personalos 2>/dev/null || echo absent; }
wait_health() { # wait_health <healthy|unhealthy> [seconds]: until Docker's health check says so
  local want="$1" limit="${2:-150}" i
  for ((i = 0; i < limit; i++)); do [ "$(docker_health)" = "$want" ] && return 0; sleep 1; done; return 1
}
health_json() { curl -s "$base/_feltkit/health" || true; }
http_code() { curl -s -o /dev/null -w '%{http_code}' "$base$1" || true; }
readiness_state() { health_json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s);process.stdout.write(`${v.status}/${v.components?.readiness?.state??"none"}`)}catch{process.stdout.write("no-answer")}})'; }
remote_sh="$here/../../node_modules/@appport/hetzner-deploy/remote.sh"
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
[ "$(readiness_state)" = ready/ready ] && [ "$(http_code /_feltkit/health)" = 200 ] \
  && ok "correct vault key: ready (/_feltkit/health 200, readiness ready)" || die "not ready with the correct key: $(readiness_state)"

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

log "6. Host replacement with a wrong vault key: alive, not ready"
down
host c
printf 'FELTKIT_CREDENTIAL_VAULT_KEY=%s\n' "$(head -c 32 /dev/urandom | base64)" > "$BOUNDRY_ETC/secrets/personalos.env"
tar --numeric-owner -C "$BOUNDRY_VAR/personalos" -xzf "$work/volume.tgz"
compose up -d --force-recreate || die "compose up failed"
wait_health unhealthy || die "a wrong vault key did not make the container unhealthy (health: $(docker_health), $(readiness_state))"
ok "wrong vault key: Docker health check unhealthy"
[ "$(readiness_state)" = unhealthy/failed ] && [ "$(http_code /_feltkit/health)" = 503 ] \
  && ok "wrong vault key: /_feltkit/health 503, readiness failed" || die "wrong key: $(readiness_state)"
[ "$(http_code /readiness/)" = 503 ] && ok "wrong vault key: /readiness/ 503" || die "/readiness/ did not answer 503"
health_json | grep -q -i -E 'vault|decrypt|credential|/data' && die "the public health body names internal details" || ok "the public health body names no path, key or reason"
docker logs boundry-personalos 2>&1 | grep -q "credential vault /data/vault/credentials.vault could not be decrypted" \
  && ok "the operator's log says why (the vault could not be decrypted)" || die "expected the vault decryption failure in the log"
[ "$(docker inspect -f '{{.State.Status}}/{{.RestartCount}}' boundry-personalos)" = running/0 ] \
  && ok "liveness: the process runs and was never restarted (no restart loop)" || die "liveness: $(docker inspect -f '{{.State.Status}}/{{.RestartCount}}' boundry-personalos)"
reads=no; titles "$token" >/dev/null 2>&1 && reads=yes
log "  observed: task reads with the old session still answer=$reads (reads need no authority)"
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

log "9. Missing vault key: the process does not start, so it is not live and not ready"
host f
: > "$BOUNDRY_ETC/secrets/personalos.env"
tar --numeric-owner -C "$BOUNDRY_VAR/personalos" -xzf "$work/volume.tgz"
compose up -d --force-recreate || die "compose up failed"
sleep 10
docker logs boundry-personalos 2>&1 | grep -q "FELTKIT_CREDENTIAL_VAULT=1 needs FELTKIT_CREDENTIAL_VAULT_KEY" \
  && ok "missing vault key: refused at start (FELTKIT_CREDENTIAL_VAULT=1 needs FELTKIT_CREDENTIAL_VAULT_KEY)" || die "expected the missing-key refusal"
[ "$(docker_health)" != healthy ] && [ "$(http_code /_feltkit/health)" != 200 ] && ok "missing vault key: never healthy" || die "healthy without a vault key"
down

log "10. The authority fails to start for a reason other than the vault (its state unreadable): not ready"
host g
cp "$etc_b/secrets/personalos.env" "$BOUNDRY_ETC/secrets/personalos.env"
tar --numeric-owner -C "$BOUNDRY_VAR/personalos" -xzf "$work/volume.tgz"
chmod 000 "$BOUNDRY_VAR/personalos/state.authority"
compose up -d --force-recreate || die "compose up failed"
wait_health unhealthy || die "an authority that did not start left the container $(docker_health) ($(readiness_state))"
[ "$(readiness_state)" = unhealthy/failed ] && ok "authority start failure: unhealthy, readiness failed" || die "authority failure: $(readiness_state)"
docker logs boundry-personalos 2>&1 | grep -q "The local authority did not start" && ok "the operator's log says the local authority did not start" || die "no authority failure in the log"
[ "$(docker inspect -f '{{.State.Status}}/{{.RestartCount}}' boundry-personalos)" = running/0 ] && ok "liveness kept: running, no restart" || die "liveness lost"
down
chmod 700 "$BOUNDRY_VAR/personalos/state.authority"

# Steps 11-12 run @appport/hetzner-deploy's remote.sh, unmodified, as hetzner-deploy runs it on the host: in the service's
# compose directory, whose .env holds every setting (the image tag included). A clean environment, so nothing exported
# here overrides that .env.
deploy_dir="$work/deploy"; deploy_backups="$work/deploy-backups"
remote() { # remote <image> [compose.next.yml]: one deployment; prints remote.sh's exit code
  [ -n "${2:-}" ] && cp "$2" "$deploy_dir/compose.next.yml"
  env -i PATH="$PATH" HOME="$HOME" HETZNER_DEPLOY_BACKUPS="$deploy_backups" \
    bash "$remote_sh" personalos BOUNDRY_PERSONALOS_IMAGE "$1" "$deploy_dir" 120 > "$work/remote.log" 2>&1 && echo 0 || echo $?
}
next_with() { # next_with <yaml lines for the service's environment> → a compose.next.yml
  python3 - "$here/compose.yml" "$1" > "$work/compose.next.yml" <<'PY'
import sys
src, extra = open(sys.argv[1]).read(), sys.argv[2]
marker = "      FELTKIT_CREDENTIAL_VAULT_DIR: /data/vault\n"
assert marker in src
sys.stdout.write(src.replace(marker, marker + extra + "\n", 1))
PY
  echo "$work/compose.next.yml"
}
unset_compose_env() { unset BOUNDRY_VAR BOUNDRY_ETC BOUNDRY_PERSONALOS_IMAGE BOUNDRY_PERSONALOS_PUBLIC_URL BOUNDRY_PORT_PERSONALOS; }

log "11. Deployment verification through hetzner-deploy's remote.sh"
host h
cp "$etc_b/secrets/personalos.env" "$BOUNDRY_ETC/secrets/personalos.env"
tar --numeric-owner -C "$BOUNDRY_VAR/personalos" -xzf "$work/volume.tgz"
mkdir -p "$deploy_dir"; cp "$here/compose.yml" "$deploy_dir/compose.yml"
printf 'BOUNDRY_VAR=%s\nBOUNDRY_ETC=%s\nBOUNDRY_PERSONALOS_PUBLIC_URL=%s\nBOUNDRY_PORT_PERSONALOS=%s\n' "$BOUNDRY_VAR" "$BOUNDRY_ETC" "$base" "$port" > "$deploy_dir/.env"
saved_var="$BOUNDRY_VAR" saved_etc="$BOUNDRY_ETC"; unset_compose_env
dcd() { (cd "$deploy_dir" && env -i PATH="$PATH" HOME="$HOME" docker compose "$@" >/dev/null 2>&1); }
# As on the production host: the service already runs, and .env already names its image. (remote.sh 0.1.0 cannot make
# a first deploy into an .env without the image variable when the compose file requires it: `docker compose ps` fails
# and `set -euo pipefail` ends the script with exit 1 before anything is deployed. That is upstream; see
# DATA-DURABILITY.md, D-2.)
echo "BOUNDRY_PERSONALOS_IMAGE=$image" >> "$deploy_dir/.env"
dcd up -d personalos
for _ in $(seq 1 90); do [ "$(readiness_state)" = ready/ready ] && break; sleep 1; done
[ "$(readiness_state)" = ready/ready ] && ok "the running service before deployment: ready" || die "the starting service is not ready: $(readiness_state)"
token="$(signin)"; [ -n "$token" ] || die "sign-in on the running service failed" # this volume is step 5's archive

rc="$(remote "$image")"
[ "$rc" = 0 ] && grep -q "personalos healthy on $image" "$work/remote.log" && ok "valid deployment: remote.sh keeps it (exit 0, healthy)" || { cat "$work/remote.log" >&2; die "valid deployment failed (exit $rc)"; }
[ "$(readiness_state)" = ready/ready ] && ok "valid deployment: ready" || die "valid deployment not ready: $(readiness_state)"
has_task "$token" "after the valid deployment"
good_compose="$(sha256sum < "$deploy_dir/compose.yml")"

rc="$(remote "$image" "$(next_with "      FELTKIT_CREDENTIAL_VAULT_KEY: $(head -c 32 /dev/urandom | base64)")")"
[ "$rc" = 1 ] && ok "deployment with a wrong vault key: verification fails (remote.sh exit 1)" || { cat "$work/remote.log" >&2; die "a wrong-key deployment was kept (exit $rc)"; }
grep -q "not healthy within" "$work/remote.log" && grep -q "rolled back: personalos healthy again" "$work/remote.log" \
  && ok "rollback ran: previous compose, image and data restored, healthy again" || { cat "$work/remote.log" >&2; die "no rollback"; }
grep -q -E '[A-Za-z0-9+/]{43}=' "$work/remote.log" && die "remote.sh's output contains key material" || ok "remote.sh's output shows no key material"
[ "$(sha256sum < "$deploy_dir/compose.yml")" = "$good_compose" ] && ok "the failed deployment is not left in place (compose.yml is the previous one)" || die "compose.yml was not restored"
[ "$(readiness_state)" = ready/ready ] && ok "after rollback: ready" || die "after rollback: $(readiness_state)"
has_task "$token" "after the rollback"

rc="$(remote "$image" "$(next_with '      FELTKIT_CREDENTIAL_VAULT_KEY: ""')")"
[ "$rc" = 1 ] && grep -q "rolled back: personalos healthy again" "$work/remote.log" \
  && ok "deployment with a missing (empty) vault key: fails and rolls back" || { cat "$work/remote.log" >&2; die "missing-key deployment: exit $rc"; }
[ "$(readiness_state)" = ready/ready ] && ok "after that rollback: ready" || die "not ready: $(readiness_state)"

rc="$(remote "$image" "$here/compose.yml")"
[ "$rc" = 0 ] && [ "$(readiness_state)" = ready/ready ] && ok "a valid deployment after failed ones succeeds" || { cat "$work/remote.log" >&2; die "recovery deployment: exit $rc"; }
has_task "$token" "after the recovering deployment"

# The limit: rollback restores the image, the compose file and the data, not the host's secrets file.
cp "$saved_etc/secrets/personalos.env" "$work/env.saved"
printf 'FELTKIT_CREDENTIAL_VAULT_KEY=%s\n' "$(head -c 32 /dev/urandom | base64)" > "$saved_etc/secrets/personalos.env"
rc="$(remote "$image")"
[ "$rc" = 1 ] && grep -q "STILL unhealthy after rollback" "$work/remote.log" \
  && ok "secrets file changed on the host: deployment fails; rollback cannot fix a secret it does not hold (STILL unhealthy, exit 1)" || { cat "$work/remote.log" >&2; die "secrets-file case: exit $rc"; }
cp "$work/env.saved" "$saved_etc/secrets/personalos.env"
dcd up -d --force-recreate personalos
for _ in $(seq 1 90); do [ "$(readiness_state)" = ready/ready ] && break; sleep 1; done
[ "$(readiness_state)" = ready/ready ] && ok "the key restored on the host: ready again" || die "not ready after restoring the key"
has_task "$token" "after restoring the host's key (data intact)"

if [ -n "$baseline" ]; then
  log "12. The old behavior, recorded: the baseline image ($baseline) with the same wrong-key deployment"
  rc="$(remote "$baseline" "$here/compose.yml")"
  [ "$rc" = 0 ] || { cat "$work/remote.log" >&2; die "the baseline image did not deploy (exit $rc)"; }
  rc="$(remote "$baseline" "$(next_with "      FELTKIT_CREDENTIAL_VAULT_KEY: $(head -c 32 /dev/urandom | base64)")")"
  if [ "$rc" = 0 ]; then ok "baseline (before F-20): the wrong-key deployment PASSED verification and was kept (exit 0) — the defect"
  else die "baseline: expected the old, unsafe pass; got exit $rc"; fi
  rc="$(remote "$image" "$here/compose.yml")"
  [ "$rc" = 0 ] && [ "$(readiness_state)" = ready/ready ] && ok "redeployed the fixed image with the correct key: ready" || die "could not return to the fixed image (exit $rc)"
fi
dcd down
export BOUNDRY_VAR="$saved_var" BOUNDRY_ETC="$saved_etc" BOUNDRY_PERSONALOS_IMAGE="$image" BOUNDRY_PERSONALOS_PUBLIC_URL="$base" BOUNDRY_PORT_PERSONALOS="$port"

log "13. Negative control: a fresh, empty volume has no task (the checks above detect loss)"
down
host e
cp "$etc_b/secrets/personalos.env" "$BOUNDRY_ETC/secrets/personalos.env"
up || die "fresh host not healthy"
api /api/auth/signin "{\"email\":\"$email\",\"password\":\"$password\"}" >/dev/null 2>&1 \
  && die "negative control: the account exists on an empty volume" || ok "negative control: no account on an empty volume"

log "PASS: $pass checks"
