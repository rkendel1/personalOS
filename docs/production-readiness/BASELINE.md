# Production-readiness baseline

**Dated:** 2026-12-09. **Commit:** `main` at `112b1ba` (2026-11-20), the last publication (no tags or releases exist).
**Scope:** the whole repository: `feltkit/` (server), `src/` (web app), `extension/`, `ios/`, `agent/` (eve agent),
`tests/`, `e2e/`, `deploy/`, CI.

Every statement below is labelled:
- **Run**: executed in this session, with the command;
- **Read**: read from source at the line given;
- **Prior evidence**: recorded in an earlier document of this repository and not re-run here;
- **Unverified**: could not be checked from here, and why.

Findings with severity and remediation are in [FINDINGS.md](FINDINGS.md); package versions in
[DEPENDENCY-DELTA.md](DEPENDENCY-DELTA.md); the plan in [REMEDIATION-PLAN.md](REMEDIATION-PLAN.md).

## 1. Test evidence at the baseline

| Gate | Command | Node | Result |
|---|---|---|---|
| Typecheck | `npx tsc --noEmit` | 22.23.5 | **Pass** (Run) |
| App suite, as CI runs it | `npm ci --prefix tests/resolver && npm ci --prefix tests/authboundry && REQUIRE_REAL_AUTHBOUNDRY=1 npm test` | 22.23.5 | See §1.1 (Run) |
| App suite without the test servers installed | `npm test` | 22.23.5 | 185 tests: 96 pass, **79 fail**, 10 skipped. 74 failures are `MODULE_NOT_FOUND` for `tests/resolver/node_modules/@appport/resolver/dist/cli.js` (Run) |
| Agent suite | `cd agent && npm ci && npm test` | 26.14.0 | See §1.2 (Run) |
| Node 26 | — | — | Not installed in the environment; obtained from nodejs.org (v26.14.0, SHA-256 checked against `SHASUMS256.txt`) |

**Observation.** A fresh clone's `npm test` fails 79 of 185 tests unless two extra `npm ci --prefix` steps are
run first. Only CI knows this; the README's "Test" section does not say so (FINDINGS F-15).

### 1.1 App suite, as CI runs it (Node 22, FeltKit 0.3.34)

**181 tests: 180 pass, 1 fail, 0 skipped** (194 s; real Resolver 0.4.1 and real AuthBoundry 1.19.0 processes).

The one failure, "real model: the acceptance conversation", is environmental: a provider key was present in this
environment, and the gateway answered `HTTP 402` (no credit). The product handled it correctly: the reply said
"I couldn't finish that (UNAVAILABLE: …). Nothing was changed." (FINDINGS F-16).

### 1.2 Agent suite

**Full suite** (`npm test`, no model key): **157 tests: 156 pass, 1 fail.** The failure, "21, 22: execution and
delivery stay distinct…", was `SyntaxError: Unterminated string in JSON at position 146136`: the test harness
(`agent/test/personalos-host.mjs --report`) printed a ~150 KB report with `console.log` and then called
`process.exit(0)`; on a pipe Node writes asynchronously, so the report was truncated. A harness defect, not a product
defect; fixed in this branch (the write is awaited before exit).

**Real Anthropic model** (`APPPORT_AGENT_E2E_ANTHROPIC_API_KEY` set from the session's Anthropic key,
`node --test test/acceptance.test.mjs`, model `claude-sonnet-5`): **17 tests, 17 pass**, including "answers an
authorized question through AppPort and continues after a restart" and "reserves stock as a durable operation under
Alice's delegation". These had been skipped in every earlier run recorded here.

### 1.3 App real-model acceptance on Anthropic

`ANTHROPIC_API_KEY=… npx feltkit test tests/real-provider.test.ts` (FeltKit 0.3.34, Node 22; the test gained an
Anthropic option in this branch): **pass**. `anthropic/claude-sonnet-5-5`, **44 streamed deltas**; the reminder was
*proposed* and the reply said it "isn't set until you approve it"; the high-priority task was named; it said email and
calendar were not connected rather than guessing.

## 2. Architecture as built

```
 Surfaces                          Control plane + execution + state (ONE process)            Separate processes
 ─────────                         ──────────────────────────────────────────────            ──────────────────
 Web app (src/App.tsx)   ─┐        FeltKit server (feltkit start)                             AuthBoundry (local: spawned
 Chrome side panel        ├─HTTP─► ├─ app functions: feltkit/*.ts                              child process, loopback;
   (same App.tsx, bearer) │        ├─ FeltDB (local state dir, or FELTDB_URL)                  or hosted: AUTHBOUNDRY_URL)
 iOS app + share sheet   ─┤        ├─ jobs (reminders, research, invocations, outbox, X …)    Resolver (identity links,
   (native, intake only)  │        ├─ model calls (ctx.model → Studio model or                  model reference)
 Multiplayer bridge      ─┤        │   ref://prod/personalos/model via Resolver)              eve agent (agent/, optional,
 X adapter (polling)     ─┤        ├─ AppPort /appport + MCP (delegated agents)                 PERSONALOS_AGENT_URL)
 External agents (/appport, MCP) ┘ └─ integrations: Google mail/calendar, search, X, agent
```

- **Control plane, execution and state are one process** (Read: `feltkit/app.ts:128-147` declares every job handler
  in the app; Run: no `execution`, `RemoteEnvironment` or worker anywhere in `feltkit/`, `grep -rn RemoteEnvironment`
  is empty). Durable state is FeltDB.
- **Inference is already independently placeable for PersonalOS's own turn**: the model is whatever Studio, the
  CLI, or a Resolver reference names (`feltkit/app.ts:123`), including any OpenAI-compatible endpoint (the e2e
  `approve-binding` uses a loopback one). The process never holds the key (FeltKit custody).
- **The eve agent is a second execution host** with its own stores: eve's SQLite world (`.eve/.workflow-data`),
  a FeltDB `AgentTask` per work item, a submission record, and an idempotency store
  (`agent/README.md`; `agent/appport-host/idempotency-store.mjs`). Its model is a fixed provider
  (`anthropic("claude-sonnet-5")`, `ANTHROPIC_API_KEY`; `agent/README.md`).

## 3. Intake: how work enters (Read)

| # | Entry | Function | Who is the caller | Record of the work | Its states |
|---|---|---|---|---|---|
| 1 | Chat with a model | `turn.ts` (FeltKit agent task per message) | the person's session | `messages` + FeltKit agent task + proposals | FeltKit's |
| 2 | Chat without a model; Today/Projects "ask" | `assistant:send` | the person | `messages`, `actions` | `actions.status` |
| 3 | iOS share, Chrome summon | `invocations:submit` → job `invocation.process` | the person | `invocations` | `accepted, processing, needs_approval, completed, failed` |
| 4 | Multiplayer | `interactions:receive` (bridge, `actingFor`) | bridge service, acting for a linked person | `interactions` | free string |
| 5 | X mention | `xsurface:receive` / `poll` | X adapter service | `xPosts` → interaction | `ignored, refused, linking, invoked` |
| 6 | Chat → "Work on this" (eve) | `agentwork:start` → job `anywhere.follow` | the person; followed by the `anywhere` agent | `agentwork.agent` (`AgentWork`) | 10 states |
| 7 | Research | `researchstate:start` → job `research.step` | the person | `researchRuns` | `running, blocked, completed, partial, failed, cancelled` |
| 8 | External agent | delegated `/appport`, MCP | an agent, for a person, under AuthBoundry | `actions` (`via: "agent"`) | `actions.status` |

The same `AgentWork` object is embedded in three records (`agentwork`, `invocations.agent`, `interactions.agent`),
which is reuse, not duplication. But there are **six distinct user-facing work records with six state vocabularies**
for "a piece of work the person asked for" (FINDINGS F-04).

**Scheduling is not fragmented** in this repository: every deferred or recurring piece of work is a FeltKit job
(`ctx.afterCommit.jobs.enqueue`, nine handlers, `feltkit/app.ts:132`). Recurrence is a per-person job chain
(reminders, check-in, weekly review, X poll). The earlier audit's "multiple schedulers" now refers to FeltKit jobs
plus eve's own schedules in the agent process, which PersonalOS does not use.

**Approvals are in two systems** (Read): FeltKit agent proposals for model turns, approved with the input digest
(`src/chat.tsx:93-96`, `useOwnActions().approve`, e2e `approve-binding.mjs`); and PersonalOS's `actions`
proposals (`approval: "required"`), approved by id only (`feltkit/actions.ts:15-44`). See F-02.

## 4. Surfaces (Read)

| Surface | Code | What it is |
|---|---|---|
| Web (desktop and phone browsers) | `src/` | The full product. stack-ui `Shell`: sidebar on wide screens, menu on phones |
| Chrome side panel | `extension/src/sidepanel.tsx:9-41` | **The same `src/App.tsx`**, over a bearer session, plus a page bar and context menu that submit invocations |
| iOS app | `ios/App/ContentView.swift` | Sign in (password), list recent shares and their state, open one **in the browser** |
| iOS share extension | `ios/ShareExtension/` | Submit a `personalos.invocation/1` with the shared page, text or document |
| Multiplayer, X | `feltkit/interactions.ts`, `xsurface.ts` | Adapters: summon; results live in PersonalOS |

### 4.1 Surface parity matrix

Legend: **✔** same code as web · **◐** partial · **✖** absent · **→web** opens the web app to do it.

| Capability | Web | Chrome panel | iOS native app | iOS share sheet | Phone browser |
|---|---|---|---|---|---|
| Chat, streamed reply | ✔ | ✔ | ✖ →web | ✖ | ✔ |
| Start work with context (page, selection) | ✖ (paste) | ✔ summon | ✖ | ✔ | ✖ |
| See work status | ✔ | ✔ | ◐ shares only (`invocationstate:list`) | ✖ | ✔ |
| Approve / reject | ✔ | ✔ | ✖ →web | ✖ | ✔ |
| Answer the agent's question, cancel agent work | ✔ (`agentwork`) | ✔ | ✖ →web | ✖ | ✔ |
| Tasks, reminders, memory, projects, files | ✔ | ✔ | ✖ →web | ✖ | ✔ |
| Activity (evidence) | ✔ | ✔ | ✖ →web | ✖ | ✔ |
| Settings, connections, delegation | ✔ | ✔ | ✖ →web | ✖ | ✔ |
| Notifications | in-app | in-app (panel open) | ✖ no push | ✖ | in-app |
| Sign-in | all FeltKit methods | password or operator session (`docs/LIMITATIONS.md`) | password | uses app's Keychain session | all |

**Conclusion (Read):** the Chrome panel and the web app cannot diverge in behavior: they are one React app over one
API. The real divergence is **native iOS**, which is an intake-and-status surface; everything else on a phone is
the web app in a browser, reached by a link. There is no push notification on any surface.

## 5. Placement matrix (compute and inference)

Status from code (Read) and tests (Prior evidence / Run). **Demonstrated** means an automated test executes it.

| Execution | Inference | Status | Evidence |
|---|---|---|---|
| Local device (the FeltKit server on the person's own machine) | Local model (OpenAI-compatible endpoint) | **Demonstrated for the chat turn** | e2e `approve-binding.mjs` runs a loopback model against `feltkit dev` (CI step) |
| Local device | External model | **Demonstrated (Run, 2026-12-09)** on Anthropic direct (§1.3); OpenAI-compatible gateway path reached the provider but was refused for credit (HTTP 402). Same turn code, two provider protocols | `tests/real-provider.test.ts` |
| Boundry-managed (Hetzner / Fly deploy) | Boundry-managed (Resolver reference) | **Deployed, not tested here** | `deploy/hetzner/*`, `FELTKIT-CHANGES.md` "Where things stand" |
| Boundry-managed | Customer model | **Configuration only** | A Resolver reference may name any endpoint; no test |
| Customer-owned execution | any | **Missing** | Only "deploy the whole app on the customer's host". No worker, no environment, no placement. FeltKit 0.6.0 provides the mechanism (`RemoteEnvironment`, workers); PersonalOS does not use it |
| Shared execution, multiple inference providers | — | **Partial** | The turn uses one model reference; research uses the same; the eve agent its own fixed provider |
| Hybrid execution | Mixed inference | **Missing** | Same as customer-owned |
| eve agent (separate process, anywhere reachable) | Fixed Anthropic | **Demonstrated for execution (Run, §1.2, 17/17 with a real model); inference is not placeable** (one provider in code) | `agent/README.md` "Model", `agent/test/acceptance.test.mjs` |

**Placement is not a concept in PersonalOS today.** Nothing records where work may run, who controls that compute,
or what happens if it disappears; FeltKit's single process is the only place. The mobility a person has is **session
mobility** (any surface sees the same durable record), not **execution mobility**.

## 6. Capability status (Read unless noted)

| Capability | Status | Evidence |
|---|---|---|
| Tasks, reminders (job-fired), recurrence | Implemented, tested | `feltkit/tasks.ts`, `reminders.ts`; prior evidence |
| Memory with provenance (confirmed vs inferred) | Implemented, tested | `feltkit/memory.ts` |
| Research with verified quotes, cancel, retry | Implemented, tested | `feltkit/research*.ts` |
| Email read and approved send; calendar read and approved create | Implemented, tested with a stand-in Google | `tests/connections.test.ts`, `tests/fixtures/google-api.ts`. Not exercised against Google here |
| Web search and page read | Implemented, tested | `tests/web-read.test.ts`, `tests/pages.test.ts` |
| Delegated execution through eve | Implemented; tested in `agent/` only | Agent suite (§1.2) |
| Cross-surface continuity (same conversation from Multiplayer, Chrome, iOS) | Implemented, tested in-process | `tests/continuity*.test.ts`; screenshots `docs/evidence/continuity/` (2026-11-13) |
| Execution placement / customer compute | Missing | §5 |
| Push notifications | Missing | `notifications.types` are in-app only |
| Native mobile beyond share | Missing | §4 |
| Rate limits / cost caps | Missing | No `quota` in `feltkit/` (Run: `grep -rn quota feltkit/` empty) |
| Backup / restore drill | Unverified | `feltkit backup` exists (FeltKit `docs/BACKUP.md`); no drill recorded |
| Metrics, tracing, alerting | Missing in repo | Only the container health check (`deploy/hetzner/compose.yml:44-52`) |

## 7. Repository hygiene (Read)

- A built extension is committed at `extension/personalos-extension-0.1.0 2/` (commit `94ecd3f`), a stale copy
  beside the source.
- `.DS_Store` is committed at the root; `public/581366D2-….png` is an unreferenced-looking upload (not checked).
