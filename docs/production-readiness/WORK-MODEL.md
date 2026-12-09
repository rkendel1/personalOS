# The canonical work model

Status: **defined. One convergence defect was found by the new acceptance tests and fixed (F-22). The structural
convergence slices (W3, W4) are planned, not built.** Dated 2026-12-09, FeltKit 0.6.0.

What this document does:
- names each thing a "piece of work" is made of;
- gives each lifecycle exactly one authoritative owner and record;
- says which states are projections;
- fixes stable identities and relationships;
- describes how PersonalOS's eight intake paths converge on them without destroying a record.

It introduces **no new state machine**. Each target lifecycle is one that already exists, in PersonalOS or in the
platform. Labels: **Run** (executed), **Read** (read in source).

## 1. Ownership boundaries

| Owner | Owns | Does not own |
|---|---|---|
| **AnywhereAide (PersonalOS)** | What the person sees and means: conversations and messages, their to-dos (`tasks`), memory, projects, research as a product feature, proposals of domain changes (`actions`), and how a request is shown on each surface | How dispatch, leases and retries work; who is allowed |
| **FeltKit** | Invocation lifecycle (`ctx.invocations`): accept, dispatch, claims and attempts, transitions, recovery sweep, invocation-level approval; jobs and the outbox; durable storage; sessions | The application's domain records; authority decisions |
| **AppPort** | Capability contracts (names, inputs, effects) and connection contracts; how an agent or surface calls a capability | Lifecycle state; authority |
| **AuthBoundry** | Authority: delegations, decisions (`decisionId`, `delegationId`), grants, revocation | Work state |
| **EVE** | Agent execution and orchestration: sessions, turns, checkpoints of an agent run (`workId`) | The person-facing record of the request; authority |

## 2. The concepts, kept apart

PersonalOS's `tasks` collection holds the person's **to-dos**. It is domain data, not "a task of work". To avoid that
collision, the unit of work below is called a **request**.

| Concept | Definition | Authoritative record today | Target authority |
|---|---|---|---|
| **Intent** | What the person asked, in their words, plus what the system inferred and how. Kept separate from the context they supplied, which is data and never instruction | `invocations.instruction` and `.interpretation`; `interactions.envelope` and `.intent`; the message text | Unchanged: AnywhereAide. Inference is recorded, never authoritative over the words |
| **Request** (the person's "piece of work") | One ask, from one surface, with one stable id, followed to an outcome | Six records with six vocabularies (F-04): `invocations`, `interactions`, `agentwork`, `researchRuns`, `actions`, chat turns | The **platform invocation** (FeltKit `ctx.invocations`) for every intake that is a request (W4). PersonalOS records reference it |
| **Execution attempt** | One try at carrying a request out | FeltKit jobs (in-app work); `AgentWork.attempts` and the agent's own record (eve work) | FeltKit invocation attempts (claim and lease, `feltkit.execution/1` evidence) for in-app work; **EVE's `workId` record** for agent work. PersonalOS keeps only a projection (`AgentWork`), as it already does |
| **Invocation** | The platform's durable lifecycle of a request | PersonalOS's own `invocations` collection (`personalos.invocation/1`), which duplicates FeltKit's (F-03) | FeltKit `ctx.invocations` (`feltkit.invocation/1`) |
| **Approval** | A person's decision on exactly what they were shown | `actions` (digest-bound since slice 2) for domain changes. FeltKit invocation approval exists, but PersonalOS does not use it | **One** approval system per proposal. Until W4: `actions` is authoritative, and invocations and interactions follow it (F-22, fixed). At W4: FeltKit's invocation approval for requests that are invocations (§7.1) |
| **Authority** | Whether this executor may do this for this person | AuthBoundry decision, recorded by reference (`authority.decisionId`, `delegationId`) on interactions, invocations and actions | Unchanged: AuthBoundry. Records hold references, never copies of policy |
| **Evidence** | Proof that an effect happened, and why it was allowed | `actions.evidence` (`collection`, `id`, `version`, `verified`), FeltKit activity, `service_effect_evidence`, AuthBoundry decision ids, the agent's `APPPORT_PROVENANCE_FILE` | Unchanged. Each piece stays with its owner; the request links to it |
| **Conversation** | The thread the person and the assistant talk in | `conversations` and `messages` | Unchanged: AnywhereAide. A request *references* a conversation; a conversation is not a request |
| **Session** | An authenticated client (browser, panel, phone) | FeltKit `_feltkit_sessions` | Unchanged: FeltKit. Never part of work identity: a request outlives the session that sent it, and a logical restore re-issues sessions (DATA-DURABILITY.md) |

## 3. Lifecycle and ownership

```mermaid
flowchart LR
  subgraph Surfaces["Surfaces (AnywhereAide)"]
    W[Web / Chrome panel<br/>same App.tsx] --- I[iOS share] --- X[X / chat bridges]
  end
  subgraph AA["AnywhereAide domain"]
    C[(conversations<br/>messages)]
    A[(actions<br/>proposal + digest + evidence)]
    D[(tasks, memory,<br/>projects, research)]
  end
  subgraph FK["FeltKit"]
    INV[(invocation<br/>accept → dispatch → claim/attempt<br/>→ awaiting_approval → outcome)]
    J[jobs + outbox<br/>recovery sweep]
  end
  AB{{AuthBoundry<br/>decide / grants}}
  EVE[[EVE agent run<br/>workId, checkpoints]]
  AP[/AppPort capability contract/]

  Surfaces -- "intent (+ context as data)" --> INV
  INV -- dispatch --> J --> AA
  AA -- "decide(capability, on behalf of)" --> AB
  AA -- "hand over (anywhere.follow)" --> EVE
  EVE -- "invoke capability" --> AP --> AA
  AP -- authorize --> AB
  A -- "approved with digest" --> D
  A -. "decision followed by" .-> INV
  Surfaces -- "read state" --> INV
```

The request lifecycle **as the person sees it** is a projection, derived and never stored as its own state machine:

| Shown as | Derived from |
|---|---|
| **received** | invocation `accepted` / interaction recorded |
| **working** | invocation `processing`/`running`; research `running`; `AgentWork` `accepted`/`submitting` |
| **needs you** | a proposal with `status: proposed` linked to the request; `AgentWork` `waiting`; invocation `awaiting_approval` |
| **done** | the outcome record says so |
| **didn't happen** | failed, refused, declined, cancelled or expired, with the owning record's code and reason |

## 4. Stable identities and relationships

| Id | Chosen by | Scope and uniqueness | Lives on |
|---|---|---|---|
| `invocationId` | the surface, once per request; kept across retries | unique per (owner, invocationId); same id with other content is refused (digest) | `invocations` (and, at W4, the platform record id derived from (person, surface, invocationId)) |
| interaction `key` | the bridge, from the source event | unique | `interactions` |
| `xPosts.postId` → `invocationId` `x-<postId>` | X | unique | `xPosts`, `invocations` |
| `conversationId` | AnywhereAide | owner-scoped | conversations; referenced by every request |
| `messageId` / `replyId` | AnywhereAide | per conversation | messages; referenced by actions, interactions, agentwork |
| action `id` + `digest` | AnywhereAide | id unique; digest = SHA-256 of `{kind, input}` | `actions`; referenced by `invocations.work.actionIds`, `interactions.actionIds` |
| `workId` (`work_…`) + `AgentWork.key` | the agent (idempotency key from the surface event) | per agent | the agent's FeltDB work record (authoritative); `AgentWork` projection |
| `researchRunId` | AnywhereAide | owner-scoped | `researchRuns`; referenced by `invocations.work.researchRunId` |
| `decisionId`, `delegationId` | AuthBoundry | global | referenced from interactions, invocations, actions |

**Relationship invariant:**
- Every request reaches its conversation (`conversationId`), its proposals (action ids), its authority decision
  (`decisionId`) and its outcome record.
- Every proposal reaches back to its conversation and message.
- No record copies another record's *state*. It holds an id and reads the state from the owning record. Today's
  exceptions are listed as projections in §5.

## 5. Authoritative records and projections

| State | Authoritative | Projections that must follow it | Who updates the projection |
|---|---|---|---|
| Proposal decided | `actions.status` | `interactions.state` / `updates`; `invocations.state` / `updates`; the conversation message | `actions:approve` / `reject` → `interactions.settle`, **`invocationstate.followDecision` (new, F-22)**, `appendMessage`, all in the same transaction |
| Research progress | `researchRuns.status` | `invocations.state` for research shares | `followResearch` |
| Agent work | the agent's work record (`workId`) | `AgentWork` in `agentwork` / `interactions.agent` / `invocations.agent` | `anywhere.follow` job (polls the agent; reports once via `reported`) |
| Authority | AuthBoundry | `authority` on records (a reference and outcome at decision time) | the deciding call; never edited later |
| Invocation lifecycle | PersonalOS `invocations.state` today; FeltKit's record at W4 | the surface's receipt (`invocationstate:get`/`list`) | — |

## 6. Intake convergence matrix

The eight paths come from BASELINE §3.
- **"Request record today"** is what is authoritative now.
- **"Converges on"** is the target. Every target primitive already exists and is released in FeltKit 0.6.0 (Read:
  `feltkit docs invocations`, `dist/runtime/invocations.d.ts`).

| # | Path | Surface(s) | Request record today | Approval today | Converges on | Gap / slice |
|---|---|---|---|---|---|---|
| 1 | Chat with a model (`turn.ts`) | web, Chrome panel | messages + FeltKit agent task | `actions` | A request only when it creates proposals or hands over work; otherwise a conversation turn. Platform invocation for surface `app` | W4 (opt-in by path) |
| 2 | `assistant:send` | web, panel, Today/Projects | messages, `actions` | `actions` | same as 1 | W4 |
| 3 | `invocations:submit` | iOS share, Chrome summon | PersonalOS `invocations` | `actions` → invocation follows (**fixed, F-22**) | FeltKit `ctx.invocations.accept` for surface `share`; PersonalOS record references it | **W4 first** (public contract `personalos.invocation/1` kept; §7) |
| 4 | `interactions:receive` | chat bridges | `interactions` | `actions` → interaction follows (already) | FeltKit invocation with `delivery: "bridge"` | W4 |
| 5 | `xsurface:receive`/`poll` | X | `xPosts` → PersonalOS `invocations` | `actions` → invocation follows (**fixed, F-22**; no X post-back yet) | same as 3, surface `x` (bridge) | W4 |
| 6 | `agentwork:start` | web, panel | `agentwork` (`AgentWork` projection) | the agent's own waiting state; AuthBoundry grants | a platform invocation whose execution is the EVE run; `AgentWork` stays the projection | W4 + P3 placement |
| 7 | `researchstate:start` | web, panel, via 3 | `researchRuns` | none | research stays a domain record; started by a platform invocation | W4 |
| 8 | delegated `/appport`, MCP | external agents | `actions` (`via: agent`) | `actions` (agent can only propose) | unchanged: an AppPort capability call under AuthBoundry, recorded as an action | none |

**Surface parity of the same request** (the reason for the identity tests):
- A request shared from the phone shows on the phone's status screen through `invocationstate:list`.
- It shows in the web and the Chrome panel through the conversation.
- It can be approved on the web and the panel through `actions:approve` with the digest.
- Before F-22 was fixed, the phone kept showing "needs your approval" after the person had decided elsewhere.

## 7. Migration strategy (non-destructive)

Rules for every slice:
- **Additive only.** New optional fields and new records. No existing field is rewritten, renamed or dropped.
- **Historical records stay readable.** Each reader handles both the old and the new shape. A legacy record with no
  platform reference keeps its own `state` as truth, and is never back-filled by guessing.
- **One writer per state.** At the switch for a path, the PersonalOS state field stops being written for *new*
  records of that path, and becomes a derived read of the platform record. It is never written by both.
- **Public contracts stay.** `personalos.invocation/1` (iOS share and Chrome summon) and
  `personalos.interaction/1` keep being accepted and answered in the same shape. A version change is announced, not
  slipped in.
- **Reversible per path.** Each path converges in its own commit, behind its own test.

Slices, smallest first:

| Slice | What | Acceptance | Status |
|---|---|---|---|
| **W1** | Decisions converge across surfaces: a proposal decided anywhere moves every request waiting on it | `tests/work-model.test.ts` cross-surface approval tests; existing interaction tests | **Done** (this change, F-22) |
| **W2** | Identity and recovery acceptance suite across intake paths | `tests/work-model.test.ts`: identity (2), recovery (1), cross-surface (2) | **Done**: 5 pass, 2 `todo` |
| W3 | **Work view**: one derived query (`work:list`) over the existing records, mapped to the §3 display vocabulary; used by web, panel and the iOS status screen. Read-only, no new stored state | `todo` test "one work list…" passes; each surface renders it | Planned (REMEDIATION slice 7) |
| W4 | Adopt FeltKit `ctx.invocations` path by path, starting with path 3. Register `app.surface("share", …)`; `invocations:submit` translates `personalos.invocation/1` to `ctx.invocations.accept` in the same transaction; add optional `platformInvocationId` to the PersonalOS record; the job uses `start` / `transition` with the claim; the receipt reads the platform state for records that have it | `todo` test "the platform lifecycle is authoritative…" passes; replay, recovery and crash tests pass against the platform record; legacy records still answer `invocationstate:get` | Planned (REMEDIATION slice 6) |
| W5 | Retire PersonalOS's lifecycle code for converged paths (`moveInvocation` writes, its own recovery), keeping the readers for history | no writer of `invocations.state` remains for converged paths; history tests pass | After W4 |

### 7.1 Decision needed before W4: which approval is authoritative for an invocation's proposal

FeltKit's invocation approval and PersonalOS's `actions` are both digest-bound. Each requires the person's own
session, each refuses a mismatched digest, and FeltKit's adds expiry and a recovery sweep. Running both on one
proposal would be two approval systems.

- **Recommended:**
  - For a request that is a platform invocation, its proposal moves the invocation to `awaiting_approval` with
    `approval: { action: kind, input }`. The person approves through the platform
    (`POST /api/invocations/<id>/approve {digest}`).
  - The `actions` record becomes the domain record of the proposed change and its evidence, with its status
    following the platform decision.
  - Chat-only proposals (paths 1, 2 and 8) keep `actions` as their authority until they too are invocations.
- **Open, checked against the 0.6.0 type definitions:** the platform holds **one** pending approval per wait
  (`approval?: InvocationApproval`), while one assistant reply can propose several changes. Options:
  - an upstream request for multi-item approval;
  - an approval of the whole reply as one action;
  - approving the proposals one at a time.
- This needs a platform decision before W4 reaches approvals. **W4 can start with paths that do not propose** (save,
  answer, research).

## 8. Tests

`tests/work-model.test.ts` (Run, Node 26, FeltKit 0.6.0) uses the real runtime and the app's own functions, with the
AuthBoundry stand-in that `tests/invocations.test.ts` uses. The real-server variant of the share flow is
`tests/invocations-authboundry-real.test.ts`.

| Test | Result |
|---|---|
| identity: work from the phone and the web is one person's, in one conversation list, and nobody else's | pass |
| identity: one request has one id across retries and surfaces; the same id with other content is refused | pass |
| recovery: a share accepted just before a restart runs once after it; a resubmission after the restart is a replay | pass |
| cross-surface approval: shared from the phone, approved on the web → done, and the phone's record says `completed` | **failed before the fix** (phone stayed `needs_approval`); pass after |
| cross-surface approval: declined on the web → the phone's record ends `failed`/`DECLINED`, nothing changed | **failed before the fix**; pass after |
| one work list (W3) | `todo` |
| platform lifecycle authoritative (W4) | `todo` |

**Mutation check:** with `followDecision` removed from `actions:approve`, the approval test fails again (Run).

**Full suite after the change** (Run):
- `npm test`: 189 tests, 187 pass, 0 fail, 2 todo.
- The real-Anthropic test ran: `anthropic/claude-sonnet-5-5`, 41 deltas.
- `npm run typecheck` is clean.

**Not covered here:**
- Real devices: the iOS share extension and the Chrome panel are exercised by their calls, not on hardware.
- The X post-back of a decision: a decided X request updates its record, but nothing is posted back to X.
