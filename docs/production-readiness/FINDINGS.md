# Findings

**Dated:** 2026-12-09, against `main` at `112b1ba`. Evidence labels as in [BASELINE.md](BASELINE.md):
Run, Read, Prior evidence, Unverified.

Severity: **Blocker** (production blocker) · **High** · **Medium** · **Low** · **Accepted** (accepted limitation).
Status of each finding is kept current at the end of the file.

---

## F-01 · Blocker · Platform pinned three minor releases behind; Node baseline below the platform's

- **Where:** `package.json` (`@feltdb/feltkit` 0.3.34), `.github/workflows/ci.yml` (`node-version: 22`),
  `deploy/hetzner/deploy.json` (`expectFrom: node:22-slim`).
- **Verify:** `npm view @feltdb/feltkit version engines` → 0.6.0, `node >=26`. `npx feltkit codegen` on 0.6.0 prints
  "Node 22.23.5 is older than FeltKit supports (Node 26+)".
- **Expected:** the released platform, on the Node it supports.
- **Observed:** 0.3.34 on Node 22. Every platform capability this initiative depends on (remote workers and placement,
  digest-bound invocation approval, work grants and delegated approvals, agent control, quotas) arrived in 0.4.0–0.6.0
  ([DEPENDENCY-DELTA.md](DEPENDENCY-DELTA.md) §3).
- **Impact:** compute independence, human takeover and abuse limits cannot be adopted; security fixes since 0.3.34
  are not deployed.
- **Remediation:** upgrade FeltKit, stack-ui and resolver-client together; move CI, the container base image and the
  deploy check to Node 26.
- **Acceptance:** CI green on Node 26 with FeltKit 0.6.0; `feltkit` prints no Node warning; the deployed image is
  `node:26-slim`.

## F-02 · High · PersonalOS's own approvals bind to a record id, not to what the person saw

- **Where:** `feltkit/actions.ts:15-44` (`approve({ id })`); callers `src/chat.tsx:266`, `src/screens.tsx:465`.
- **Verify (Read):** the mutation reads the proposal by id and executes its stored `input`. No digest is passed or
  checked. Contrast model proposals, approved through FeltKit with `inputDigest` (`src/chat.tsx:93-96`, e2e
  `approve-binding.mjs`).
- **Expected:** "approval is bound to the exact action and its inputs" (initiative §2C): the approval names the input
  the person reviewed, and a different input is refused.
- **Observed:** the stored input is never changed after creation (Run: `grep -n "patch(actions" feltkit/*.ts` patches
  only `status`, `decidedAt`, `evidence`, `error`), so today an id does identify one input. The binding is an
  invariant of the current code, not a checked contract: a future change that edits a proposal, or a client showing a
  stale summary, approves something the person did not see.
- **Impact:** weaker approval integrity than the platform path for the same product; two approval semantics.
- **Remediation:** compute a canonical digest of `{kind, input}` at proposal time, store it, return it to clients, and
  require it in `approve`; refuse a mismatch with `DIGEST_MISMATCH`, changing nothing.
- **Acceptance:** tests: approving with the right digest runs once; with another proposal's digest or a forged one
  is refused and runs nothing; both UI call sites send the digest they display.

## F-03 · High · PersonalOS duplicates the platform invocation lifecycle

- **Where:** `feltkit/invocations.ts`, `invocationstate.ts`, `_invocation.ts`; collection `invocations`
  (`feltkit/app.ts:832-888`).
- **Verify (Read):** its own states (`accepted … failed`), attempts counter, digest idempotency and processing job,
  instead of FeltKit's `ctx.invocations` (present since 0.3.x, with approval and placement since 0.4–0.6).
- **Expected (initiative §5):** "FeltKit owns platform-level invocation lifecycle, dispatch, durability, and recovery.
  AnywhereAide owns user-facing task and conversation semantics."
- **Observed:** PersonalOS owns both for summons. It is tested and works (prior evidence: "recovery: processing
  interrupted after it began … finishes on the job's next run, once").
- **Impact:** placement, digest-bound approval and worker execution from FeltKit cannot apply to summoned work without
  a migration. Two lifecycles to secure.
- **Remediation:** migrate summons to `ctx.invocations` with PersonalOS keeping only the user-facing record
  (conversation, interpretation, result). Needs a data migration for existing `invocations` records and the iOS
  contract (`personalos.invocation/1`) kept stable at the HTTP boundary.
- **Acceptance:** the iOS and Chrome contract tests pass unchanged; the invocation's lifecycle, attempts and approval
  are FeltKit's records; no PersonalOS state enum duplicates them.

## F-04 · Medium · Six user-facing work records with six state vocabularies

- **Where:** BASELINE §3: `messages`/agent task, `actions`, `invocations`, `interactions` (free-string `state`),
  `xPosts`, `agentwork`, `researchRuns`.
- **Impact:** "what is happening with my request" has a different answer per surface; the iOS app only understands
  `invocations`. Cross-surface continuity works by conversation id, not by one work identity.
- **Remediation:** after F-03, one user-facing **work view** (a query, not a new store) that projects these records
  into one status vocabulary for every surface. No new state machine: each record stays authoritative.
- **Acceptance:** every surface lists the person's work from one query; a contract test pins the status mapping.

## F-05 · Withdrawn · Production state may live on a tmpfs

- **Where:** `deploy/hetzner/compose.yml` mounts a tmpfs at `/app/.feltkit/production`, and the repository sets
  neither `FELTKIT_STATE_DIR` nor `FELTDB_URL`.
- **Verified (Run):** the image hetzner-deploy builds (`feltkit deploy --target container`) bakes in
  `FELTKIT_STATE_DIR=/data/state FELTKIT_STORAGE=local` and `VOLUME ["/data"]`.
  - Under the real compose file, every durable record is on `/data`; the tmpfs holds only `runtime.json`.
  - Restart, redeploy, host replacement from an archive, and logical backup/restore all keep a created task:
    `deploy/hetzner/test-durability.sh`, 21/21 checks at the time (51/51 since F-20, the 21 included).
  - The original concern came from FeltKit's *default* state path. The container target overrides that default.
- **Still unverified:** that production runs an image built this way (DATA-DURABILITY.md §6).
- **Replaced by** F-19, F-20 and F-21: the real durability risks running it found. Detail in
  [DATA-DURABILITY.md](DATA-DURABILITY.md).

## F-06 · High · No execution placement: control plane, execution and state are one process

- **Where:** BASELINE §2 and §5.
- **Impact:** no customer-owned or user-owned compute; work stops when the one process stops (it resumes on restart,
  as jobs are durable).
- **Remediation:**
  - **Corrected 2026-12-09.** The original plan was to declare a `RemoteEnvironment` in the app. That is not possible
    on 0.6.0, and building it now would rest on unreleased API:
    - the class is not exported (`ERR_PACKAGE_PATH_NOT_EXPORTED`, Run);
    - environments and the policy can be set only on the runtime object, per process;
    - nothing under `feltkit start` registers them.
  - Design and upstream requests are in [EXECUTION-PLACEMENT.md](EXECUTION-PLACEMENT.md) (U1–U3). After U1:
    research steps on a remote worker (scenario S1), with S3/S4 drills.
- **Acceptance:** scenarios S1, S3, S4 and S8 (EXECUTION-PLACEMENT.md §6), on two machines.

## F-07 · Medium · The eve agent keeps a second record of work and fixes its own model

- **Where:** `agent/README.md` (FeltDB `AgentTask`, eve SQLite world, idempotency store; `anthropic(...)` model).
- **Impact:** agent work has a record PersonalOS does not own; inference for the agent is not placeable.
- **Remediation:**
  - **Corrected 2026-12-09.** FeltKit 0.6.0 implements composed eve agents (`feltkit({ eve })`, `dist/server/eve.js`;
    sessions in FeltDB through `@appport/eve-world-feltdb`, 0.2.0 on npm). Its EVE-COMPOSITION.md still says
    "Phase 0" (EXECUTION-PLACEMENT.md U8).
  - It requires `eve >=2.0.0`, and the agent is on 1.0.2. First upgrade the agent to eve 2.x, then compose it.
  - Until then, move the model to eve's dynamic model or a Resolver reference.
- **Acceptance:** agent work is a FeltKit agent task with control and evidence; one store.

## F-08 · High · The agent is not in CI

- **Where:** `.github/workflows/ci.yml`.
- **Verify (Run):** the agent suite runs locally on Node 26 (BASELINE §1.2).
- **Impact:** regressions in delegated execution are invisible.
- **Remediation:** a CI job on Node 26 running `agent` tests (model-dependent tests already skip without a key).
- **Acceptance:** the job exists and is green.

## F-09 · Medium · Native iOS is intake-only

- **Where:** BASELINE §4.1.
- **Impact:** on a phone, approving and continuing work means leaving the app for the browser; there is no push, so
  "the work is done" or "a decision is needed" never reaches a phone.
- **Remediation:** push delivery (FeltKit/AppPort Services notification channels; owner: platform) and, in the app, a
  work list with approve/answer using the same functions as the web. Evaluate FeltKit's `docs/NATIVE.md` before
  building anything Swift-specific.
- **Acceptance:** from the iOS app alone, a person sees a needs-approval item, approves it with its digest, and sees it
  complete.

## F-10 · Medium · No rate limits or cost caps

- **Where:** no `quota` in `feltkit/` (Run). FeltKit 0.6.0 `feltkit readiness` warns in production without an
  application-wide quota.
- **Remediation:** an application-wide `quotas` declaration and tighter quotas on model turns, research and web reads.
- **Acceptance:** a test that the N+1th call in the window is `RATE_LIMITED` and changes nothing.

## F-11 · Medium · Test servers pinned older than what the app ships

- **Where:** `tests/authboundry/package.json` `@authboundry/core` 1.19.0, while the app's `@authboundry/local` 0.1.1
  resolves 1.20.0.
- **Remediation:** pin 1.20.0.
- **Acceptance:** CI prints `@authboundry/core 1.20.0`.

## F-12 · Medium · Duplicate `@appport/services` after any FeltKit ≥0.4

- See [DEPENDENCY-DELTA.md](DEPENDENCY-DELTA.md) §4.2. **Blocked by external dependency** for a single copy
  (AuthBoundry release). The second copy is private to the AuthBoundry child process.
- **Remediation now:** make CI's invariant precise: exactly one copy in the application's runtime tree; a copy
  nested under `@authboundry/core` is reported, not failed.

## F-13 · Low · Deploy tool is a runtime dependency, by range

- `@appport/hetzner-deploy` `^0.1.0` in `dependencies` (used only by `npm run deploy:hetzner` through `npx`).

## F-14 · Low · Committed build output and OS files

- `extension/personalos-extension-0.1.0 2/`, `.DS_Store`.

## F-15 · Low · A fresh clone's `npm test` fails 79 tests without undocumented setup

- **Verify (Run):** BASELINE §1. **Remediation:** a `pretest` that installs `tests/resolver` and `tests/authboundry`
  when missing, or the README says so.

## F-16 · Accepted · Real-model tests depend on a funded provider account

- **Verify (Run):** with the gateway key, "real model: the acceptance conversation" failed with the gateway's
  HTTP 402 (no credit); the app told the person "I couldn't finish that … Nothing was changed" (correct behavior).
  With an Anthropic key (option added to `tests/real-provider.test.ts` in this branch) the same test **passes**
  (BASELINE §1.3), and the agent's real-model suite passes 17/17 (BASELINE §1.2).
- **Remediation:** a funded key as a CI secret (`ANTHROPIC_API_KEY`, `APPPORT_AGENT_E2E_ANTHROPIC_API_KEY`) so these
  run on every change instead of only by hand. Owner: repository admin (secrets).

## F-18 · Low · The committed measure report was stale at the baseline, and CI did not notice

- **Verify (Run):** `measure.json` at `112b1ba` recorded FeltKit 0.3.33 and 108 authored files; the code had 118.
  `feltkit measure --check` on 0.3.34 passed anyway; on 0.6.0 it fails "measure.json is out of date".
- **Remediation:** regenerated with the upgrade (`feltkit measure --write`, `npm run measure:doc`); 0.6.0's stricter
  check keeps it current from now on.

## F-17 · Accepted (documented) · Streamed replies are not resumed after a reconnect; Chrome only; sessions not refreshed

- `docs/LIMITATIONS.md`. Kept.

---

## F-19 · High · After an unclean exit, a new container refuses to start until the owner lock is removed

- **Where:** `@feltdb/core/dist/local-state-lock.js`: a lock recorded by another hostname is never judged stale.
  The container hostname is the container id.
- **Verify (Run):** start, `docker kill -s KILL`, then `compose up --force-recreate`.
- **Expected:** recovery, because nothing holds the state.
- **Observed:** a restart loop, "state is already open in another process (pid 7 on 97357c0cf9e0)". Restarting the
  *same* container recovers.
- **Impact:** an outage on a deploy whose stop exceeds 30 s, on host replacement from a crash-consistent snapshot, and
  in hetzner-deploy's rollback, which restores the stale lock with the tarball. No data loss.
- **Remediation:**
  - Upstream FeltDB: a crash-safe lock, kernel-held or leased.
  - Here: an operator runbook step. Alternatively a stable compose `hostname:`, which was reproduced to recover
    automatically but has a concurrency tradeoff (DATA-DURABILITY.md D-1).
- **Acceptance:** the kill-and-recreate sequence starts without manual steps, and two concurrent containers on one
  volume are still refused.

## F-20 · High · A deployment with a wrong or missing vault key passed verification — **Fixed** (deploy verification)

- **Was (Run, baseline image, harness step 12):**
  - Restoring with a different `FELTKIT_CREDENTIAL_VAULT_KEY` logged "credential vault … could not be decrypted …
    The local authority did not start".
  - Yet `/_feltkit/health` answered 200, and remote.sh kept a wrong-key deployment (exit 0, no rollback).
  - Root cause: FeltKit's health reflects `runtime.state` only. The local authority fails closed without changing
    it. DATA-DURABILITY.md D-2 has the code references.
- **Fix:** a required runtime component (`readiness/component.ts`, FeltKit's existing components contract) asks the
  one existing authority for a decision (`feltkit/readiness.ts`). `/_feltkit/health` is 503 until it answers.
  - No new API, sidecar, state machine or authority.
  - Liveness stays process-only, so there is no restart loop.
- **Acceptance (Run):** `deploy/hetzner/test-durability.sh` shows:
  - correct key → ready; wrong, missing or authority failure → not ready, alive, no restart;
  - through the real remote.sh, a wrong-key and an empty-key deployment fail and roll back, and a later valid one
    succeeds.
  - Results: DATA-DURABILITY.md §4.
- **Not part of this fix:**
  - *Custody* of the key. It is still only in the host's env file, and rollback does not restore that file. This is
    tracked with F-21 (an off-host backup set that includes the key).
  - The upstream remote.sh first-deploy defect (D-2).

## F-21 · High (if the host is lost) · Backups are same-host, only made at deploy, and the logical backup needs a checkout

- **Read:** hetzner-deploy keeps tarballs in `/var/backups/hetzner-deploy/personalos` on the same host, only at
  deploy time.
- **Run:** `feltkit backup` cannot run from the production image ("No feltkit/ directory in /app").
- **Remediation:** a scheduled off-host volume backup together with the vault key, plus a restore drill
  (DATA-DURABILITY.md §7).
- **Acceptance:** a restored host, from the off-host copy, passes `test-durability.sh`'s checks.

## F-22 · High · A shared request stayed "needs your approval" after the person decided on another surface

- **Where:**
  - `feltkit/actions.ts`: `approve` and `reject` moved the linked *interaction* (`interactions.settle`), but not a
    linked *invocation*.
  - An iOS share, a Chrome summon or an X mention that proposed a change waited in `invocations` with
    `work.actionIds`.
- **Verify (Run):** `tests/work-model.test.ts`, "cross-surface approval": share "Delete the task old draft" from the
  phone, then approve on the web with the digest.
- **Expected:** the phone's record (`invocationstate:get`) says done.
- **Observed before the fix:** the task was deleted, but the invocation stayed `needs_approval`, saying "It needs your
  approval in Anywhere Aide". The same happened after a decline.
- **Impact:** the phone and the X surface showed work as waiting on the person after it was done or declined. This is
  the cross-surface identity failure WORK-MODEL.md is about.
- **Remediation (done):** `invocationstate.followDecision`, called by `approve` and `reject` in the same transaction,
  moves each invocation waiting on that proposal:
  - `completed` once nothing else waits;
  - `failed` with `DECLINED` on a decline;
  - `failed` with `NOT_FOUND` when the target vanished.
  `actions` stays the authority; the invocation is its projection (WORK-MODEL.md §5).
- **Acceptance:** both cross-surface tests pass, and they fail with the call removed (mutation check). Full suite
  187/187 + 2 todo.
- **Not done:** posting the decision back to X.

## Status

| Finding | Status | Evidence |
|---|---|---|
| F-01 | **Fixed** (commit "Platform currency…") | 181/181 app tests on Node 26 / FeltKit 0.6.0 with real AuthBoundry and a real model; agent 161/161 |
| F-02 | **Fixed** (commit "Approvals bind…") | New test "approval binds to the proposal shown…" (fails when the server check is removed); real-browser `e2e/ui.mjs` approval executed through the UI |
| F-08 | **Fixed** (CI agent job) | Agent suite green locally on Node 26 against this branch |
| F-11, F-12, F-15, F-18 | **Fixed** | see slice 1 commit |
| F-16 | Accepted; Anthropic path passes | needs a CI secret to run on every change |
| F-03 – F-07, F-09, F-10 | Open | [REMEDIATION-PLAN.md](REMEDIATION-PLAN.md) slices 4–10 |
| F-05 | **Withdrawn** (state is on the volume) | `deploy/hetzner/test-durability.sh` (51/51 since F-20); production host itself unverified |
| F-22 | **Fixed** (W1) | `tests/work-model.test.ts`; WORK-MODEL.md |
| F-20 | **Fixed** (deploy verification) | `deploy/hetzner/test-durability.sh` steps 1, 6, 9–12; key custody carried by F-21 |
| F-19, F-21 | Open | [DATA-DURABILITY.md](DATA-DURABILITY.md) §5, §7 |
| F-13, F-14 | Open | hygiene |
| F-17 | Accepted | — |
