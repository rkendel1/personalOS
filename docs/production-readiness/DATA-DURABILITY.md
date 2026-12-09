# Data durability: where PersonalOS's data lives, and what survives

Status: **investigated, reproduced locally against the production image and compose file; the production host itself
was not inspected** (no access was used or requested). Dated 2026-12-09, FeltKit 0.6.0, Node 26.

Labels used below:
- **Run**: executed in this repository, with the command given.
- **Read**: read in source or configuration, not executed.
- **Unverified**: depends on the production host, which was not inspected.

## 1. Summary

- **Durable.** On the supported deployment (`deploy/hetzner/compose.yml` running the image built by
  `@appport/hetzner-deploy` from `feltkit deploy --target container`), every durable record lives on the host
  directory `/var/lib/boundry/personalos`, mounted at `/data`. This covers application records, accounts, sessions,
  file bytes, AuthBoundry state and the credential vault. The tmpfs at `/app/.feltkit/production` holds only
  `runtime.json`, the process record. **F-05 (state on tmpfs) is withdrawn** (Run, §4 test 1).
- **Survives:** restart, redeploy (a new container), a refused redeploy, and host replacement from an archive of the
  stopped volume (Run, §4 tests 2–5).
- **Logical backup.** FeltKit's logical backup (`feltkit backup create/verify/restore`) works for this deployment and
  restores into an empty volume. It carries FeltDB state only: not the vault, not AuthBoundry's state, not sessions.
  It cannot be run from the production image (Run, §4 test 7).
- **Why FELTKIT_STATE_DIR + FELTDB_URL fails.** It is a deliberate refusal, not a bug. The container target bakes
  `FELTKIT_STATE_DIR=/data/state FELTKIT_STORAGE=local` into the image, and FeltKit refuses to start when `FELTDB_URL`
  is also set, rather than store state somewhere else. The refusal writes nothing (Run, §4 test 4).
  - The supported configuration is: **set neither variable**. The image supplies `FELTKIT_STATE_DIR`, and
    `FELTDB_URL` must be absent from the host's env file.
  - This cloud session's own environment sets `FELTDB_URL` to a managed FeltDB (`api.feltdb.com`, environment
    `production`, a namespace named for another application, no key). Any `feltkit` command run here inherits it and
    is refused the same way (Run). It is not PersonalOS's production configuration and was never used. The test
    removes it explicitly.
- **Three new risks found by running it**, none a silent loss of records:
  - **D-1, stale owner lock.** After an unclean exit (SIGKILL, OOM-kill in a recreated container, a host crash
    followed by a recreate), a **new container refuses to start** until an operator removes `/data/state/owner.lock`.
    Outage, not data loss (Run, §5).
  - **D-2, vault key outside every backup.** The vault key lives only in the host's env file. A volume restored
    without that exact key used to start and report **healthy** while the local AuthBoundry was down and every stored
    connection credential unreadable. **The health half is fixed (F-20):** readiness now fails, and remote.sh rolls
    such a deployment back (Run, §4 tests 6, 9–12). Custody of the key is still open (§5).
  - **D-3, backups on the same disk.** The deploy-time backups are on the same host as the data, and only made on
    deploy. Losing the host loses the data and its backups together (Read, §5).

## 2. Every place state lives

The production column covers the supported deployment, but no production host was inspected.

| # | Location (in container) | What it holds | Owner | Class | Survives redeploy | In remote.sh tar | In `feltkit backup` | Evidence |
|---|---|---|---|---|---|---|---|---|
| 1 | `/data/state/` (`state.json`, `state.N.journal`) | All FeltDB records: PersonalOS collections (tasks, actions + digests, agentwork, invocations, interactions, conversations, projects, memory, outbox…), FeltKit accounts, sessions, migrations, outbox, jobs, file bytes (`_feltkit_file_content`) | FeltKit / FeltDB | **Durable** | yes | yes | yes, except sessions | Run (tests 1, 7); file bytes Read (`feltkit/dist/runtime/services.js:1328`) |
| 2 | `/data/state/owner.lock` | Which process holds the state (pid, host) | FeltDB | Ephemeral, but persists across an unclean exit | — | yes (stale if unclean) | no | Run (§5) |
| 3 | `/data/state.authority/` | Local AuthBoundry's state: delegations, grants, its flow store | AuthBoundry (child process) | **Durable** | yes | yes | **no** | Run (test 1); Read (`runtime/local-authority.js:128`) |
| 4 | `/data/vault/credentials.vault` | Encrypted credentials: OAuth tokens (Google, X), provider keys saved in the app, AuthBoundry's own credential | FeltKit | **Durable, encrypted** | yes | yes | **no** | Run (tests 1, 6) |
| 5 | Host `/etc/boundry/secrets/personalos.env` | `FELTKIT_CREDENTIAL_VAULT_KEY` (required: the app refuses to start without it, Run) and other secrets | Operator | **Durable secret, host only** | yes | **no** (not a mount) | no | Run (start without it), contents Unverified |
| 6 | `/data/state.eve/` | Sessions of native agents run by the app (`app.agent`) | FeltKit / EVE | Durable if used | yes | yes | no | Read (`server/eve.js:1458`). PersonalOS declares no `app.agent`, so it is not created (Run: absent after tests) |
| 7 | `/app/.feltkit/production/runtime.json` (tmpfs 16m) | Process record: pid, URL | FeltKit | **Ephemeral by design** | no (correct) | no | no | Run (test 1) |
| 8 | `/tmp` (tmpfs 64m) | Scratch | — | Ephemeral | no | no | no | Read (compose) |
| 9 | Host `/var/backups/hetzner-deploy/personalos/<stamp>/` | Tarballs of #1–#4, taken at each deploy, last 10 kept | hetzner-deploy | Durable, **same host** | — | — | — | Read (`remote.sh:10,40–49`) |
| 10 | The eve agent (`agent/`): `.eve/.workflow-data` (SQLite), `APPPORT_AGENT_WORK_DIR` (FeltDB), idempotency store, `APPPORT_PROVENANCE_FILE` | Agent sessions, work records, evidence of each capability call | the agent process | Durable on its own host | — | — | no | Read (`agent/README.md`). **Not in `deploy/hetzner`.** Whether production runs it (`PERSONALOS_AGENT_URL`) is Unverified |
| 11 | Extension `chrome.storage`; iOS Keychain (app group) | The person's session token and server URL | the client | Re-issuable credential | — | — | — | Read (`ios/Shared/PersonalOSClient.swift`) |

**Classification of the categories the brief names:**
- **User data, task state, invocation and execution state, evidence** (activity, audit, `service_effect_evidence`,
  action digests): #1. Durable.
- **Authority**: #3. Durable.
- **Credentials**: #4 (encrypted, durable) together with #5 (the key). Sessions are in #1 and can be re-issued.
- **Agent execution state**: #10, outside this deployment.
- **Ephemeral by design**: #2, #7, #8.

## 3. The supported production persistence configuration

This is what the code and image define (Read, then Run locally):

1. Image: built by `@appport/hetzner-deploy` from `.feltkit/deploy`, generated by
   `npx feltkit deploy --target container`. Its `ENV` includes
   `NODE_ENV=production PORT=3000 FELTKIT_STATE_DIR=/data/state FELTKIT_STORAGE=local`, with `VOLUME ["/data"]`.
2. Compose (`deploy/hetzner/compose.yml`):
   - host directory `${BOUNDRY_VAR:-/var/lib/boundry}/personalos` → `/data`, owned by uid 21006;
   - `FELTKIT_CREDENTIAL_VAULT=1`, `FELTKIT_CREDENTIAL_VAULT_DIR=/data/vault`;
   - `read_only: true`, so nothing else is writable except the two tmpfs mounts.
3. Host env file `/etc/boundry/secrets/personalos.env` must:
   - **contain** `FELTKIT_CREDENTIAL_VAULT_KEY` (32 random bytes, base64). It must never change.
   - **not contain** `FELTDB_URL`, which is refused.
   - **not need** `FELTKIT_STATE_DIR`, which the image sets.
4. One container per volume. `container_name` is fixed, and FeltDB's owner lock enforces it.

**Verifying it without exposing secrets.** The repository change that would let an operator check this safely is the
read-only check in §7.1. It prints variable *names*, and checks the mount, ownership and lock. It never prints a
value. It was not run against production.

## 4. Tests run

`deploy/hetzner/test-durability.sh <image>`: one script, run locally against the real image and the real
`compose.yml`, on throwaway host directories. It touches no real host. The last run (2026-12-09, after F-20) passed
51 of 51 checks, including the original 21:

```
TMPDIR=<scratch> deploy/hetzner/test-durability.sh boundry-personalos:f20-readiness boundry-personalos:baseline-30322ab
# exit 0, "PASS: 51 checks". The second argument is optional: an image from before F-20, to record the old behavior.
```

The image was built the way hetzner-deploy builds it: `.feltkit/deploy` from `feltkit deploy --target container`,
with `deploy.json`'s `afterFrom` (libssl3) inserted after `FROM node:26-slim`.
- One deviation, for this sandbox only and not part of the repository: build-time `ARG`s and a CA file, so `apt` and
  `npm` could reach their registries through this session's proxy.
- `docker inspect` confirms the runtime `ENV`, `VOLUME` and `USER` are those of the generated Dockerfile, and no
  proxy or CA variable reaches the runtime.
- deploy.json's check (`ls /usr/lib/x86_64-linux-gnu/libssl.so.3`) passes in the image.

| Test | What it does | Result |
|---|---|---|
| 1. First deploy | Sign up through `/api/auth/signup`, create a task through `/api/mutation/tasks:create`, list it; list the tmpfs; check the volume | Task present. Tmpfs holds only `runtime.json`. `state/state.json`, `vault/credentials.vault` and `state.authority` are on the volume |
| 2. Restart | `docker restart` | Task present, same session token valid |
| 3. Redeploy | `compose down` then `up --force-recreate` (a new container, as remote.sh does) | Task present, same session |
| 4. Misconfigured redeploy | Add `FELTDB_URL` to the env file and start | Refused with "FELTDB_URL is set for production. Refusing to start rather than store state anywhere else". The volume's content hash is unchanged. After the fix, the task is present |
| 5. Host replacement | Stop. `tar --numeric-owner -czf` the volume (remote.sh's command), restore onto a new host directory with the same env file, start | Task present, same session |
| 6. Host replacement, wrong vault key | Same archive, a different `FELTKIT_CREDENTIAL_VAULT_KEY` | Docker `unhealthy`; `/_feltkit/health` 503 (`unhealthy`, readiness `failed`); `/readiness/` 503; the public body names no path, key or reason; the log says the vault could not be decrypted; the process keeps running with 0 restarts. Observed, not asserted: task reads with the old session still work (reads need no authority). **Before F-20 this was healthy** (D-2) |
| 7. Logical backup and restore | Stopped volume: `feltkit backup create --env production`, `verify`, then `restore` into an empty volume on a new host directory; a second restore; start; sign in | 39 records in 9 collections; verifies; the `tasks` collection is present and `_feltkit_sessions` is excluded. Restore succeeds, a second restore is refused (non-empty target). The old token is invalid (sessions re-issued). Sign-in with the password works and the task is present |
| 9. Missing vault key | An empty env file | Refused at start ("FELTKIT_CREDENTIAL_VAULT=1 needs FELTKIT_CREDENTIAL_VAULT_KEY"); never healthy |
| 10. Authority start failure, not the vault | `chmod 000 state.authority` | Unhealthy, readiness `failed`; the log says "The local authority did not start"; running, 0 restarts |
| 11. Deployment verification and rollback | The installed `remote.sh`, unmodified, under `env -i`, over a running service: a valid deployment; a wrong key in `compose.next.yml`; an empty key; a valid one again; then a wrong key written into the host's secrets file | Valid: exit 0, ready, task present. Wrong key: exit 1, "not healthy within 120s", "rolled back: personalos healthy again", no key material in the output, the previous `compose.yml` back, ready, task present. Empty key: exit 1, rolled back, ready. Valid again: exit 0, ready. Host secrets file wrong: exit 1, "STILL unhealthy after rollback"; once the key is restored, ready with the task present |
| 12. The old behavior | Baseline image `30322ab` (no readiness component), the same wrong-key `compose.next.yml` | **remote.sh exit 0: the wrong-key deployment was kept** (the F-20 defect). Then the fixed image redeploys: ready |
| 13. Negative control | A fresh, empty volume | No account: the checks above would detect a loss |

Separately reproduced (Run, commands in §5): the stale owner lock (D-1), and the stable-hostname mitigation.

**Run (test 11):** the hetzner-deploy rollback path, on this machine. If the new container does not become healthy,
remote.sh restores the tarballs, the previous `.env` and the previous compose file. It was not run on the production
host. (Test 8 was the old negative control, now test 13.)

## 5. Risks found

### D-1 (High, outage): a stale owner lock blocks every new container after an unclean exit

**Reproduced.** Start, `docker kill -s KILL`, then:
- **Same container restarted** (`docker start`, which is what the `unless-stopped` policy does after an OOM kill or
  a host reboot): starts. FeltDB recognizes its own hostname and the pid is gone or its own.
- **New container** (`compose up --force-recreate`, which is what every deploy and every host replacement does):
  **refuses to start, in a restart loop**:

  ```
  ✗ The production environment's state is already open in another process (pid 7 on 97357c0cf9e0); FeltDB holds /data/state/owner.lock.
  ```

**Cause** (Read, `@feltdb/core/dist/local-state-lock.js`): a lock recorded by another hostname is "never judged
stale". In Docker the hostname is the container id, so every new container counts as another host.

**When this hits production:**
- A deploy where the old container takes longer than `stop_grace_period: 30s` to stop. Docker then SIGKILLs it, and
  the new container meets the lock.
- remote.sh's rollback restores a tarball taken *after* that stop, so the tarball includes the stale lock, and the
  rollback fails too ("STILL unhealthy").
- A host restored from a crash-consistent disk snapshot.

**Data:** not lost. Removing the lock "never changes what the store contains" (FeltDB's own comment), but only once no
process holds it.

**Mitigation, reproduced locally:** a stable `hostname:` for the service in compose. Three SIGKILL and recreate
cycles each recovered automatically (`kill 1: lock left = 8@boundry-personalos`, then healthy).

The tradeoff, which is why it is not applied in this change:
- Two containers with the same hostname over one volume, at the same time, could each judge the other's lock stale,
  because they are separate PID namespaces.
- compose's fixed `container_name` prevents that for this service.
- An ad-hoc `docker run` on the volume would not be protected.

**The right fix is upstream (FeltDB):** a lock the kernel releases when its holder dies (`flock`/`fcntl` on the
volume), or a lock that records the container identity together with a liveness lease. In the meantime, the
remediation is an operator runbook step:
1. Confirm no container holds `/var/lib/boundry/personalos`.
2. Remove `state/owner.lock`.
3. Start.

### D-2 (High, recoverability): the vault key is outside every backup; the health check did not notice it was wrong

D-2 had two parts. The deploy-verification part is **fixed** (F-20, below). Keeping the key safe is not: it moves to
D-3 and F-21, as part of the off-host backup set.

**Before (Run, baseline image `30322ab`; harness step 12):**
- With a wrong key, the container started and reported **healthy**. The local AuthBoundry did not start, and stored
  credentials were unreadable.
- Why, from the code:
  - The compose health check fetches `/_feltkit/health` (`deploy/hetzner/compose.yml`).
  - With no components, FeltKit answers that endpoint 200 whenever `runtime.state === "ready"`
    (`@feltdb/feltkit/dist/server/index.js`, `/_feltkit/health`).
  - A failed local authority only sets its own `#status` to `failed`, logs "The local authority did not start", and
    fails closed (`dist/runtime/local-authority.js`). It does not change `runtime.state`.
  - The vault decrypts lazily (`dist/runtime/credentials.js`, `CredentialVault.read()`). A wrong key surfaces only as
    `CUSTODY_UNAVAILABLE` when something reads it, and the local authority's start is the first reader.
- So remote.sh's `wait_healthy` accepted the deployment, the deploy exited 0, and nothing rolled back.
- **The baseline image with a wrong-key `compose.next.yml` through the real remote.sh: exit 0, kept.**

**After:** a required runtime component, `readiness`, joins `/_feltkit/health`. It uses FeltKit's existing components
contract (`feltkit({ components })`, `defineComponent`); there is no new API, service or sidecar. The pieces:
- `feltkit/readiness.ts`, the action `readiness:authority`: one `ctx.authority.decide` for the capability
  `personalos.tasks.read` on behalf of `user:readiness-probe`, a principal that can never be an account (account ids
  are `acct_…`).
  - `deny` or `allow` means the authority answered.
  - `unavailable` means the local authority did not start, or the hosted one is unreachable.
  - The probe grants nothing and touches no credential.
- `readiness/component.ts` does the following:
  - probes once at start, and again at most every `PERSONALOS_READINESS_RECHECK_MS` (default 10 minutes), because
    every decision is recorded;
  - reports `ready`, `failed`, `starting` or `unconfigured`;
  - logs the reason on failure.
- `feltkit/app.ts`: the component, declared `required: true` and `network: "none"`, runs as the principal
  `component:readiness`. That principal holds only the role `readiness` (`readiness.probe`).
- It is not a second authority. The decision is made by the one AuthBoundry the app already uses. The component
  holds only the last answer and when it was checked.

### Readiness contract

| Signal | Endpoint | Meaning | Who uses it |
|---|---|---|---|
| **Liveness** | the process is running (Docker `State.Status`) | The process exists. Nothing remote is checked, so a failing authority or vault never causes a restart loop: `restart: unless-stopped` acts only on process exit, and Docker never restarts a container for being unhealthy | Docker restart policy |
| **Readiness** | `GET /_feltkit/health` (200 only when ready; 503 otherwise). `GET /readiness/` is the component's own view | The runtime is ready, **and** the authority answers decisions. With the local authority, that also means it started, so the vault decrypted with the configured key and its state is readable. A wrong key, a missing key, or an authority start failure all give 503 | Docker health check, then remote.sh |
| **Deployment verification** | remote.sh `wait_healthy` (Docker health = `healthy` within the wait) | The new container became ready. If it did not, remote.sh restores the previous `.env`, `compose.yml` and the mounted data, then starts them again | `@appport/hetzner-deploy` |

The public bodies name no reason, path, key or credential. They hold only states and short fixed details; the
harness asserts the absence of vault, decrypt, credential and `/data` text. Operators get the reason in the log.

**What it proves:**
- With the local authority (`FELTKIT_CREDENTIAL_VAULT=1`, production):
  - the vault decrypted with the configured key;
  - the authority's state was readable;
  - the authority started, which reads and writes its own credentials in the vault;
  - it answers a decision.
- No credential is created, changed or deleted by the probe.

**What it does not prove:**
- That every stored connection credential is valid at its provider.
- With a hosted authority (`AUTHBOUNDRY_URL`), anything about a local vault. It proves only that the hosted
  authority answers.
- That it stays ready between probes. A failure after start shows within one recheck interval.
- There is no independent public vault-status API; the vault is proved through the authority's start. That would
  be upstream (EXECUTION-PLACEMENT U10).
- With neither a vault nor a hosted authority configured (isolated test or boot-check environments), the component
  is `unconfigured`. That is 503 too, so it is never reported ready.
- The public-URL check that `hetzner-deploy` runs after remote.sh exits 0 only fails the command. It does not roll
  back.

### Rollback: exercised, and its limits

The installed `node_modules/@appport/hetzner-deploy/remote.sh` was run unmodified, under `env -i`, on throwaway
directories (harness step 11). The results:
- A valid deployment: exit 0, ready.
- A wrong key in `compose.next.yml`:
  - "not healthy within 120s" then "rolled back: personalos healthy again";
  - exit 1;
  - `compose.yml` is the previous one, and the service is ready with the data intact;
  - no key material in the output.
- An empty key: exit 1, rolled back, ready.
- A valid deployment after those: exit 0, ready.

Limits:
- **Rollback does not restore the host's secrets file.** If the key is changed in
  `/etc/boundry/secrets/personalos.env` itself, the deployment fails ("STILL unhealthy after rollback", exit 1).
  The data is restored, and the service stays not ready until the operator restores the key (harness step 11, last
  case). It is never marked successful.
- remote.sh 0.1.0 cannot make a **first** deploy into an `.env` that lacks the image variable when the compose file
  requires it (`${BOUNDRY_PERSONALOS_IMAGE:?…}`). In that case `docker compose ps` fails, and `set -euo pipefail` ends
  the script with exit 1 before anything is backed up or deployed. Nothing breaks, and production is not in this
  state, because its `.env` names the image. Upstream: hetzner-deploy.
- Rollback ran only on this machine, not on the production host.

### Operator runbook: a deployment failed readiness

1. remote.sh exits 1 with "not healthy within …" and the redacted last log lines.
2. Look for the cause in the log:
   - "credential vault … could not be decrypted": the wrong key;
   - "FELTKIT_CREDENTIAL_VAULT=1 needs FELTKIT_CREDENTIAL_VAULT_KEY": the key is missing;
   - "The local authority did not start: …": another start failure, such as an unreadable `state.authority`;
   The component's own warning (`ctx.log.warn`) does **not** reach `docker logs` under `feltkit start` in FeltKit 0.6.0
   (Run): FeltKit's line above is the one to read. `GET /_feltkit/health` names which check failed
   (`components.readiness.checks.authority`), never why.
3. If it says "rolled back: … healthy again", the previous release is serving and nothing else is needed. Fix the
   key in the deployment and redeploy.
4. If it says "STILL unhealthy after rollback", the host's secrets file is wrong. Restore the vault key into it from
   its off-host copy, then run `docker compose up -d --force-recreate personalos` in the compose directory. Then
   check:
   ```bash
   curl -s http://127.0.0.1:${BOUNDRY_PORT_PERSONALOS:-21012}/_feltkit/health   # 200, components.readiness.state "ready"
   ```
5. Never "fix" it by removing the component. A 503 here means stored credentials are unusable.

**Still open (custody):**
- The key exists only in the host's env file. Keep it in the operator's secret manager, off-host, as part of every
  backup set. That is D-3 / F-21.

### D-3 (High if the host is lost): backups are local, only made at deploy time, and incomplete

- hetzner-deploy's tarballs are written to `/var/backups/hetzner-deploy/personalos` **on the same host**, only when a
  deploy runs, and the last 10 are kept (Read). No scheduled backup is configured in this repository.
- Whether the host has its own (Hetzner snapshots, cron) is Unverified.
- **Remediation:** a scheduled, off-host backup of the stopped or paused volume, together with the vault key. Use the
  volume tar for a full restore, since it includes the vault and authority, or `feltkit backup` for records only.
  Restore drills use `test-durability.sh`'s steps.

### D-4 (Medium): the logical backup cannot run from the production image

`feltkit backup` needs the project's `feltkit/` sources, which the image does not carry ("No feltkit/ directory in
/app", Run). It has to run from a checkout of the same commit, against a stopped volume. The volume tar is the
practical production backup. Upstream: let the built artifact (`dist/`) carry what `backup` needs.

### D-5 (Low): the logical backup restores records, not authority or credentials

The logical backup is records only. A restore from it leaves people needing to reconnect Google and X and to
re-delegate to Anywhere Aide. That is by FeltKit's design ("Not covered"), and it is why the volume tar is the
recovery unit for this deployment.

## 6. Is existing production data at risk now?

**Verified:**
- The public health endpoint answers
  `{"status":"ready","application":"personalos","environment":"production"}` (Run, `curl https://anywhereaide.com/_feltkit/health`).
- If production was deployed with this repository's `deploy.json` (hetzner-deploy, container target) and the compose
  file in this repository, its data is on `/var/lib/boundry/personalos`. It survives restart, redeploy and host
  replacement from a stopped archive, and is **not** on tmpfs.

**Unverified** (needs read-only access to the host, which was not used):
- (a) that the running image was built by this path and from this compose file, and not an older Fly or other image;
- (b) the env file's variable names: the vault key present, `FELTDB_URL` absent. The latter must hold, because the
  app is up, and the image refuses to start otherwise;
- (c) the mount, its ownership, and its size;
- (d) whether any off-host backup exists;
- (e) whether the vault key is stored anywhere else;
- (f) whether the agent process runs in production, and where its state lives.

**Assessment:**
- No evidence of present data loss.
- Records are not at risk from restart or redeploy.
- **Real exposures:**
  - host or disk loss, if there is no off-host backup (D-3);
  - loss of the vault key, which loses all stored connections (D-2);
  - a deploy or recovery outage from a stale lock (D-1). This loses no data, and remote.sh's rollback does not
    clear it.

No production setting was changed. No production data was read, written, migrated or deleted.

## 7. Next steps (smallest first)

1. **Operator read-only check, to run on the host when authorized.** It prints names and facts, never values:
   ```bash
   sed 's/=.*//' /etc/boundry/secrets/personalos.env            # names only: expect FELTKIT_CREDENTIAL_VAULT_KEY, no FELTDB_URL
   docker inspect boundry-personalos --format '{{.Config.Image}} {{json .Mounts}}'
   docker exec boundry-personalos ls /app/.feltkit/production /data /data/state
   ls -1 /var/backups/hetzner-deploy/personalos | tail -3
   ```
2. Store the vault key off-host (secret manager) and record where it is kept.
3. Set up a scheduled off-host backup of the volume, plus a restore drill using `test-durability.sh` against the
   backup.
4. D-1: an upstream request to FeltDB for a crash-safe lock. Until it ships, either add the runbook step, or adopt
   the stable `hostname:` after review of its tradeoff.
5. D-2: **done in this repository** (F-20), through FeltKit's components contract. Upstream, still worth asking:
   - FeltKit: a vault and authority readiness check, so every app gets it without a component; and surfacing
     component `ctx.log` output under `feltkit start`.
   - hetzner-deploy: fix the first deploy into an `.env` without the image variable; optionally restore the env file
     on rollback.
