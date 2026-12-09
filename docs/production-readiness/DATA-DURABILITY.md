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
    without that exact key starts and reports **healthy**, but the local AuthBoundry does not start and every stored
    connection credential is unreadable (Run, §5).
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
`compose.yml`, on throwaway host directories. It touches no real host. The last run passed 21 of 21 checks:

```
TMPDIR=<scratch> deploy/hetzner/test-durability.sh boundry-personalos:durability-test   # exit 0, "PASS: 21 checks"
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
| 6. Host replacement, wrong vault key | Same archive, a different `FELTKIT_CREDENTIAL_VAULT_KEY` | Logged "credential vault … could not be decrypted … The local authority did not start". **Observed: health check healthy, task reads still work** (D-2) |
| 7. Logical backup and restore | Stopped volume: `feltkit backup create --env production`, `verify`, then `restore` into an empty volume on a new host directory; a second restore; start; sign in | 39 records in 9 collections; verifies; the `tasks` collection is present and `_feltkit_sessions` is excluded. Restore succeeds, a second restore is refused (non-empty target). The old token is invalid (sessions re-issued). Sign-in with the password works and the task is present |
| 8. Negative control | A fresh, empty volume | No account: the checks above would detect a loss |

Separately reproduced (Run, commands in §5): the stale owner lock (D-1), and the stable-hostname mitigation.

**Read, not run:** the hetzner-deploy rollback path. If the new container is unhealthy, remote.sh restores the
tarballs and the previous image tag.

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

### D-2 (High, recoverability): the vault key is outside every backup, and the health check does not notice

- The key exists only in `/etc/boundry/secrets/personalos.env`. remote.sh backs up mounts, not the env file. FeltKit's
  logical backup includes neither the vault nor the key.
- With the wrong key, the container **starts and reports healthy**. The local AuthBoundry did not start, and stored
  credentials are unreadable (Run, test 6).
  - Surfaces gated by AuthBoundry (`feltkit/_authority.ts`; `invocationstate.authorityUnavailable`) are designed to
    fail closed. That was Read, not measured end to end here.
  - The health check does not reflect this, so remote.sh would not roll back a deploy that lost its key.
- **Remediation:**
  - Store the vault key in the operator's secret manager, off-host, and treat it as part of every backup set.
  - Ask FeltKit for a readiness signal that covers the local authority and the vault, so `/_feltkit/health` or a
    readiness endpoint fails. That is upstream.
  - Until then, extend the deploy health check to probe an authority-dependent path.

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
5. D-2: an upstream request to FeltKit for authority and vault readiness in health.
