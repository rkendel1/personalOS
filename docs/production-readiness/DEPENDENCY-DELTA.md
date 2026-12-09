# Dependency and platform delta since the last publication

**Dated:** 2026-12-09. **Baseline:** `main` at `112b1ba` (2026-11-20 10:54 -0500). The repository has no git tags or
GitHub releases; `main` is the last publication. Registry data is from `npm view` on 2026-12-09.

Evidence conventions: **Registry** = `npm view <pkg>`. **Read** = read from the published tarball
(`npm pack <pkg>@<version>`, docs and `.d.ts`). **Run** = executed in this repository.

## 1. Application (`package.json`)

| Package | Pinned at baseline | Latest published | Change | Notes |
|---|---|---|---|---|
| `@feltdb/feltkit` | 0.3.34 (2026-11-19) | **0.6.0** (2026-12-02) | 13 releases, 3 minors | `engines.node` moved from `>=20.11` to **`>=26`** in 0.5.0 (Registry). See §3 |
| `@stack-ui/core`, `/react`, `/tokens` | 0.9.0 | 0.11.0 | 2 minors | Typecheck passes on 0.11.0 (Run) |
| `@appport/resolver-client` | 0.3.0 | 0.3.2 | patch | FeltKit ≥0.5.7 requires 0.3.2 itself (Registry) |
| `@authboundry/local` | 0.1.1 | 0.1.1 | none | FeltKit 0.6.0's supported minimum is 0.1.1 (Read: `docs/LOCAL-AUTHORITY.md`) |
| `@appport/hetzner-deploy` | `^0.1.0` (a range, in `dependencies`) | 0.1.0 | none | A deploy tool declared as a runtime dependency, by range. Low |
| `react`, `react-dom` | 19.2.0 | not re-checked | — | Out of scope for the platform delta |

Test-only servers (installed apart from the app, `tests/*/package.json`):

| Package | Pinned | Latest | Note |
|---|---|---|---|
| `@authboundry/core` (tests/authboundry) | 1.19.0 | 1.20.0 | The app's own `@authboundry/local` 0.1.1 already resolves 1.20.0, so **tests run against an older AuthBoundry than the app ships** |
| `@appport/resolver` (tests/resolver) | 0.4.1 | 0.4.3 | |

## 2. Agent (`agent/package.json`)

| Package | Pinned | Latest | Note |
|---|---|---|---|
| `eve` = `npm:@appport/eve` | 1.0.2 (2026-11-18) | **2.0.0** (2026-12-01) | Major. `engines.node >=24` (Registry) |
| `@feltdb/core` | 0.22.0 | 0.26.0 | The agent keeps its own work record in FeltDB (see FINDINGS F-07) |
| `@appport/client` | 1.1.8 | 1.2.0 | |
| `@appport/protocol` | 1.5.0 | 1.8.0 | FeltKit 0.6.0 uses 1.8.0 |
| `@appport/transport-http` | 1.1.8 | 1.1.11 | |
| `@appport/sdk` (dev) | 1.9.0 | 1.13.0 | |
| `@appport/resolver` (dev) | 0.4.1 | 0.4.3 | |
| `@authboundry/core` (dev) | 1.20.0 | 1.20.0 | |

The agent is **not built or tested in CI** (`.github/workflows/ci.yml` has no agent job).

## 3. What FeltKit 0.4.0 – 0.6.0 adds that PersonalOS does not use

Read from the 0.6.0 tarball. "New file" means absent from 0.3.34.

| Capability | Where (0.6.0) | Bears on | PersonalOS today |
|---|---|---|---|
| **Remote execution environments and workers.** A `RemoteEnvironment` (kind `customer`, …) bound to registered workers; work is placed by policy, claimed with a lease and fencing, heartbeat, complete/fail with `OUTCOME_UNKNOWN`; workers need only outbound HTTPS; `@feltdb/feltkit/worker` `createRemoteWorker` | `docs/EXECUTION.md` §"Remote workers"; `dist/worker/`, `dist/runtime/execution-capabilities.d.ts` (new) | Compute independence; placement as a first-class capability | Every job runs in the one FeltKit process. No environment, no placement |
| **Application-submitted invocations** (`ctx.invocations.submit` with `placement: { allow: [...] }`) | `docs/EXECUTION.md` | Placement of PersonalOS's own work | Not used |
| **Invocation approval bound to a digest** (`awaiting_approval`, `POST /api/invocations/<id>/approve {digest}`, `DIGEST_MISMATCH`, `APPROVAL_EXPIRED`, only the person it is for) | `docs/INVOCATIONS.md` | Exact-action approval | PersonalOS has its own `invocations` collection and lifecycle (F-03) |
| **Workers, work grants, approvals of exact calls** (`ctx.grants.registerWorker`, `x-appport-grant`, `ctx.grants.approve` with `actionDigest`; a non-person may run an `approval: "required"` function only with such an approval) | `docs/SECURITY.md` §"Workers, work grants, approvals and visibility (0.4.0)" | Delegated proposals: the roadmap's P0 gap "delegated /appport refuses approval-required capabilities" (`docs/AGENT-CAPABILITY-ROADMAP.md` §5F) | Not used; the gap is still listed as open in PersonalOS's docs |
| **Agent control** (signal / submit / withdraw / pause / resume / interrupt / stop, checkpoint, acknowledge; SSE; AppPort `appport.agent.*`; React `useAgentControl`, `<AgentControlBar>`, `<PendingApprovals>`) | `docs/AGENT-CONTROL.md` (new) | Human takeover; steering from any surface | Not used. Agent work has its own answer/cancel plumbing (`feltkit/agentwork.ts`) |
| **Project agents** (`app.agent(name, { project })`, eve with `feltkitControl()` and `@appport/eve-world-feltdb`, evidence endpoint) | `docs/AGENT-CONTROL.md` §"Project agents", `docs/EVE-COMPOSITION.md` (new; **Phase 0, proposals, "nothing here is implemented yet"** for the World-in-FeltDB part) | Removing the agent's second work store | The agent is a separate eve process with its own stores |
| **Quotas** (`quota` per function, `feltkit({ quotas })`; `feltkit readiness` warns in production without an application-wide quota) | `docs/SECURITY.md` §"Quotas" | Abuse and cost caps (launch bar 4) | None declared |
| **Guests, agent grants per record, visibility** (`internal`/`worker`/`service`) | `docs/SECURITY.md` | | Not used |
| **Cron, clock, presence, boards, native** | `dist/cron.d.ts`, `dist/clock.d.ts`, `dist/presence.d.ts`, `dist/boards/`, `docs/NATIVE*.md` (new) | Native mobile surface (`docs/NATIVE.md`) | Not evaluated in this slice |

## 4. Version conflicts found while upgrading

1. **Node.** FeltKit ≥0.5.0 requires Node ≥26 (`engines`), and `feltkit` prints "Node 22.23.5 is older than FeltKit
   supports" (Run). CI runs Node 22; the Hetzner deploy asserts the image is `FROM node:22-slim`
   (`deploy/hetzner/deploy.json` `expectFrom`). All three must move together.
2. **Two copies of `@appport/services`.** FeltKit ≥0.4.0 requires `@appport/services >=0.21`; the newest
   `@authboundry/core` (1.20.0) pins exactly `0.20.0` (Registry). Any modern FeltKit therefore installs two copies,
   and CI's old step "Every platform package is installed exactly once" fails. npm hoists AuthBoundry's 0.20.0 to
   `node_modules/@appport/services` and nests FeltKit's 0.23.0 under `node_modules/@feltdb/feltkit/node_modules/`
   (Run: the lockfile after the upgrade).
   **Why this is safe:** the only two dependents are `@feltdb/feltkit` and `@authboundry/core`; PersonalOS's own code
   never imports `@appport/services` (Run: grep of `feltkit/`, `src/`, `extension/src/`, `tests/`); and
   `@authboundry/local` starts AuthBoundry as a separate child process (`spawn(executable, …)`,
   `node_modules/@authboundry/local/index.js:159`). So the application's process loads exactly one copy (FeltKit's),
   and AuthBoundry's process the other.
   **What CI now checks** (`scripts/check-single-copy.mjs`): for each platform package, every dependent in the
   lockfile is resolved the way Node resolves it, and all dependents other than `@authboundry/core` must reach the
   same copy. It passes on the baseline and upgraded lockfiles, and fails on a lockfile with a second
   `@appport/resolver-client` under FeltKit (Run).
   The upstream fix is an `@authboundry/core` release on `@appport/services` ≥0.23 (owner: AuthBoundry).
