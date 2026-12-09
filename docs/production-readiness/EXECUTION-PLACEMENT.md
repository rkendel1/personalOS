# Portable execution placement: design

Status: **design. Nothing in this document is built in PersonalOS, and nothing should be until the upstream items
in §5 exist.** Investigated against the released `@feltdb/feltkit` 0.6.0 package (its `dist/`, type definitions and
shipped docs), with one spike run against its public API. Dated 2026-12-09.

Labels:
- **Run**: executed.
- **Read**: read in the released package.
- **Proposed**: this document's design.

**Principle.** Placement is a portable platform capability:
- FeltKit owns the lifecycle and the decision;
- AppPort owns the contract shapes;
- AuthBoundry owns authority.

PersonalOS *states requirements* for its work and *consumes decisions*. It builds no placement system of its own.

## 1. What FeltKit 0.6.0 actually provides

### 1.1 Implemented, released, supported

| Capability | Status | Evidence |
|---|---|---|
| Control plane / execution plane split; `feltkit.execution/1` request (`invocation`, `execution`, `work`, `input` refs, `authority`, `requirements`, `placement`) | Implemented, released | Read: `dist/execution.d.ts`, `docs/EXECUTION.md` |
| Identities `inv_…` / `exe_…` / `att_…_<n>` | Implemented | Read |
| Deterministic resolver `resolvePlacement` (policy order, allow/deny/prefer, needs, deadline, memory, concurrency, availability; `UNPLACEABLE` with every reason) | **Public export, verified** | **Run**: `docs/production-readiness/evidence/placement-spike.mjs` (§1.2) |
| Durable placement decision `feltkit.placement/1` on the invocation (policy id, version and order; environments as described then; evaluations; selection; why) | Implemented | Read: EXECUTION.md "Durable placement evidence" |
| Authority decided at accept, **before** placement; resolver takes and returns no authority; per-attempt `decisions[]` (AuthBoundry `decisionId`, `delegationId`), `executor` proven/asserted | Implemented | Read |
| Leases, fencing (`CLAIM_LOST`), reclaim after lease expiry as a new attempt, `unknown` outcome, `previous` for reconciliation, `OUTCOME_UNKNOWN` | Implemented, tested upstream (9 + 4 tests) | Read: EXECUTION.md "Status" |
| `managed` adapter (services worker, 15 min deadline) | Implemented; the only adapter PersonalOS could use today | Read |
| Remote worker protocol (`feltkit.execution.claim/heartbeat/complete/fail` as AppPort capabilities), opt-in `feltkit({ execution: { remoteWorkers: true } })` | Implemented, released | Read: `dist/app.d.ts:493–498`, `dist/runtime/execution-capabilities.js` |
| `createRemoteWorker` (`@feltdb/feltkit/worker`): claim renewal, heartbeat, `OUTCOME_UNKNOWN` | **Public export, verified importable** | Run |
| `ctx.invocations.submit({ key, job, payload, placement })` for work the app submits itself | Implemented | Read: `dist/runtime/context.d.ts:243–271` |
| eve agents composed into the app (`feltkit({ eve: { … } })`), supervised as child processes, sessions in FeltDB through `@appport/eve-world-feltdb` (0.2.0 on npm), peer `eve >=2.0.0` | Implemented in `dist/server/eve.js`. **Its own design doc, EVE-COMPOSITION.md, still says "Phase 0, nothing implemented"**: the doc and the code disagree | Read |

### 1.2 Spike result

Run on Node 26 against the 0.6.0 public export. Policy order `acme-dc, managed, ada-iphone`. `acme-dc` is a
`customer` environment marked unavailable; `ada-iphone` is a `device` with a 60 s deadline limit.

| Input | Decision |
|---|---|
| no constraints | `managed`: "first eligible in policy order"; the customer DC is skipped as unavailable |
| `allow: ["acme-dc"]` | **UNPLACEABLE**: "acme-dc (unavailable), managed (not among the environments the work allows), ada-iphone (… deadline 120000 ms exceeds its 60000 ms)" |
| needs 2 GB memory | **UNPLACEABLE**: managed "can't promise a memory limit" |
| `deny: ["device"], prefer: "ada-iphone"` | `managed`: "the preferred ada-iphone is not eligible (excluded by the work's constraints…)". The preference is explained, not obeyed |
| 2 h deadline | **UNPLACEABLE**, with every environment's reason |
| environments in reverse order | same decision (order-independent) |

### 1.3 Released but not usable by an application in production

| Gap | Evidence |
|---|---|
| **`RemoteEnvironment` is not exported.** `import("@feltdb/feltkit/dist/runtime/execution-host.js")` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`, and neither `.`, `./server` nor `./testing` exports it | **Run** |
| **No way to register environments or set the policy under `feltkit start`.** Registration is `runtime.execution.register(...)` / `runtime.execution.policy = …` on the runtime object. No app config, CLI or deploy target constructs a `RemoteEnvironment`: the class is referenced only in `execution-host.js`, `execution-capabilities.js` and `invocations.js` | **Run** (grep of `dist/`) |
| Policy, environments, worker bindings and availability are **per process, not stored** | Read: EXECUTION.md "Limits" |
| Remote workers have run **only in tests, on one machine** | Read: EXECUTION.md "Status" |
| Environment and worker attribution are `asserted`, not proven (M4) | Read |

### 1.4 Designed, not implemented (upstream says so)

- re-placement when an environment disappears (re-dispatch keeps the original placement);
- preemptive cancellation (cancellation is cooperative only);
- versioned operations;
- environment health beyond `available`;
- more than one execution per invocation;
- AppBoundry artifacts as the control plane.

### 1.5 Missing entirely: placement inputs the brief requires

`EnvironmentDescriptor` (Read, `dist/execution.d.ts:26–44`) has `id`, `kind` (`managed | customer | device |
external`), `version`, `provides`, `limits` (`deadlineMs`, `memoryMb?`, `concurrency?`), `cancellation` and
`available`. Work states `needs`, `deadlineMs`, `memoryMb?`, `concurrency?` and `allow`/`deny`/`prefer`.

| Required input | In 0.6.0? |
|---|---|
| Authorization | **Kept out of placement on purpose**, which is correct: decided before placement, and again by AuthBoundry at execution |
| Capabilities | yes (`provides` / `needs`, exact strings) |
| Resources | memory and concurrency only |
| Deadlines | yes |
| Reliability | `available` only, observed through heartbeats (`staleMs` 30 s); no history, SLO or durability class |
| **Residency** (where data may be processed) | **no** |
| **Sensitivity** (data class the environment is cleared for) | **no** |
| **Cost** | **no** |
| **Network** (egress the work needs; whether the environment can reach a host) | **no** |
| **Credential reachability** (does the environment hold or may it use the credential ref the work needs) | **no** |
| **Inference** (which model and where it runs) | **no**. Inference is selected separately: FeltKit model selection through a Resolver reference (`feltkit/app.ts:125`, `ref://prod/personalos/model`), called from the control-plane process |

## 2. The architecture, kept apart

| Plane | What | PersonalOS today | Target |
|---|---|---|---|
| **Control plane** | invocations, attempts, placement decisions, leases, outbox, recovery, approvals, evidence | FeltKit in the one container (`deploy/hetzner`) | Unchanged: FeltKit, durable on the volume (DATA-DURABILITY.md). It never moves to a worker |
| **Orchestration** | turning a request into steps: research steps, agent turns, follow-ups | PersonalOS jobs (`research.step`, `invocation.process`, `anywhere.follow`); EVE inside the separate agent process | In-app orchestration stays jobs on `ctx.invocations` (WORK-MODEL W4). Agent orchestration is EVE, composed through `feltkit({ eve })` with its run in FeltDB, after eve 2.x (F-07) |
| **Workers** | the computers that run a step | the same container (`managed`) | `managed` by default. `customer` / `device` / `external` remote workers per policy, through the FeltKit protocol only |
| **Inference** | model calls | from the control plane, through a Resolver model reference; the agent is hard-coded to `anthropic("claude-sonnet-5")` (F-07) | A placement *input*, not a side effect of where code runs (§3.2) |
| **State** | durable records | FeltDB on the volume; AuthBoundry state; the vault | Only in the control plane. A worker holds nothing authoritative: its output arrives as a result reference or through an app capability under its live claim |
| **External capabilities** | Google, X, e-mail, web reads | called from the control plane with vault credentials | Called through AppPort capabilities under the recorded authority. A worker that needs one calls it **through the application** (`ctx.call` with its claim), not with its own credentials, unless the work explicitly declares a credential the environment is cleared to hold (§3.1) |

```
            person / surface
                   │ request (intent + context as data)
                   ▼
   ┌─────────── control plane (FeltKit) ───────────┐        AuthBoundry
   │ accept → authority(at accept) → placement ────┼──────► decide (at accept, and per call)
   │ durable decision · outbox · leases · evidence │
   └───┬───────────────┬───────────────┬───────────┘
       │ managed       │ remote claim  │ (no push; pull only)
       ▼               ▼               ▼
   services worker   customer DC     device worker ── outbound HTTPS only
       │               │               │
       └───────┬───────┴───────┬───────┘
               ▼               ▼
     AppPort capabilities   inference (placed: local / Boundry / customer / external)
     (through the app, under the attempt's claim and the recorded authority)
```

## 3. Contracts

PersonalOS's side. All of these are proposals.

### 3.1 What PersonalOS states per job: requirements

Each PersonalOS job would declare its requirements once, with the operation, as data:

| Job | needs | deadline | data class | egress | credentials | inference | may run on |
|---|---|---|---|---|---|---|---|
| `invocation.process` | `feltkit.function` | 2 min | personal | none | none | model ref (optional) | managed |
| `research.step` | `feltkit.function`, `web.read` | 5 min | personal + public web | public web | search API key | model ref | managed; **candidate for a remote worker** (public web reads) |
| `anywhere.follow` | `feltkit.function` | 1 min | personal | agent URL | agent JWT | none | managed |
| `x.poll`, `x.reply` | `feltkit.function` | 1 min | public | api.x.com | X tokens (vault) | none | managed |
| `outbox.deliver` (e-mail) | `feltkit.function` | 1 min | personal | provider | Google tokens (vault) | none | managed |
| `reminder.fire`, `checkin.fire`, `review.fire` | `feltkit.function` | 1 min | personal | none | none | model ref (review) | managed |

**Today every job is `managed`, and correctly so.** Nothing in PersonalOS needs another environment yet. The first
candidate is `research.step`'s public-web reading (§6, scenario S1).

### 3.2 Requested upstream: placement inputs (`feltkit.placement/2`, proposed)

These are additive to `requirements` and `EnvironmentDescriptor`, and keep the resolver deterministic and free of
authority:

```ts
requirements: {
  needs, deadlineMs, memoryMb?, concurrency?,                        // as today
  data?: { classes: ("public" | "personal" | "confidential")[], residency?: string[] },  // e.g. ["eu"]
  egress?: string[],                                                 // exact hosts the work will reach
  credentials?: string[],                                            // credential refs it must use
  inference?: { ref?: `ref://${string}`, locality?: ("local" | "boundry" | "customer" | "external")[] },
  cost?: { ceiling: number, unit: "usd-cents" },
}
EnvironmentDescriptor: {
  …as today,
  cleared?: { classes, residency },                                  // operator-asserted, later attested (M4)
  egress?: string[] | "any",
  credentials?: string[],                                            // refs it is allowed to receive from custody
  inference?: { locality, refs? },
  cost?: { perMinute: number, unit },
}
```

**Rules:**
- A missing environment attribute means "can't promise", exactly as with memory today. An environment that doesn't
  declare residency can't take work that requires it.
- **Credentials are never placement-granting.** An environment that lists a credential ref still gets it only
  through custody, at execution, under the attempt's recorded authority.

### 3.3 The authority invariant

**A placement change must never silently change the authority under which work runs.** FeltKit 0.6.0 already does
most of this. The remaining points are proposals:

1. **Done in 0.6.0.** `requestedBy`, `runAs` and `onBehalfOf` are fixed at accept, before placement, and stored on
   the execution. A new attempt in any environment inherits them, and a worker cannot supply them.
2. **Done.** Delegated decisions are made at execution by AuthBoundry and recorded per attempt. A move to another
   environment re-decides each call; it never reuses a decision.
3. **Proposed.** A *re-placement* (a second execution, designed upstream, not built) must copy the first execution's
   `authority` verbatim. A change to `runAs` or `onBehalfOf` is a new invocation, never a re-placement. Tested by
   scenario S8.
4. **Proposed.** A worker's own credentials never stand in for the person's. External effects go through the
   application's capabilities under the claim, or through custody-issued credentials named in `requirements.credentials`.
5. **Proposed.** Environment attribution moves from `asserted` to `proven` (M4) before any environment is cleared for
   `confidential` data.

## 4. Support matrix

### 4.1 Execution environments

Statuses are for the released 0.6.0 package, then for PersonalOS today.

| Environment | FeltKit 0.6.0 | PersonalOS today | Blocking |
|---|---|---|---|
| **Boundry-managed** (`managed`: the app's own services worker) | Implemented, the default | **In use** (one container) | — |
| **Boundry-managed remote pool** (`external`/`managed` workers on other Boundry hosts) | Protocol implemented; registration not exposed | No | §1.3: export and registration of environments, stored policy |
| **Customer-managed** (`customer`) | Protocol implemented and tested on one machine; registration not exposed | No | §1.3; residency and sensitivity inputs (§1.5); M4 attribution |
| **User device** (`device`: phone, laptop) | Kind exists; nothing device-specific (no background-execution model, no battery or network awareness) | No. iOS is intake-only (F-09) | Device worker runtime; mobile parity first (sequencing step 5) |
| **Hybrid** (policy over several) | The resolver handles ordered policies | No | the above |

### 4.2 Inference locality

| Locality | Today | Needed |
|---|---|---|
| Local (on the worker or device) | no | `requirements.inference.locality`; a device model runtime |
| Boundry-managed | the model ref resolves to a provider; the call goes out from the control plane | as is |
| Customer | possible only by pointing the Resolver ref at a customer endpoint, with no placement link | inference as a placement input |
| External provider | **in use**: Anthropic in tests; production follows `ref://prod/personalos/model` | as is |
| Mixed (by data class) | no | data class plus inference locality rules |

## 5. Missing platform capabilities (upstream)

| # | Owner | Missing capability | Why PersonalOS needs it |
|---|---|---|---|
| U1 | FeltKit | Export `RemoteEnvironment`, and register environments and the policy **declaratively and durably** (app or operator config, stored, versioned; not per process) | Without it, no deployed app can place work remotely (§1.3) |
| U2 | FeltKit / AppPort | Placement inputs: residency, data class, egress, credential refs, inference locality, cost (§3.2) | The brief's placement criteria |
| U3 | FeltKit | Re-placement with authority copied verbatim, plus scenario S8 as a platform test | Worker loss and environment loss without moving authority |
| U4 | FeltKit | Preemptive cancellation and revocation reaching running attempts | Revocation must stop a remote worker mid-handler |
| U5 | FeltKit + AuthBoundry | M4: worker and environment attestation (proven, not asserted) | Clearing environments for confidential data |
| U6 | FeltKit | Multi-machine and partition testing of the remote protocol (today: one machine) | Production evidence |
| U7 | FeltKit | Invocation approval with several items per wait, or a recommended pattern | WORK-MODEL §7.1 |
| U8 | FeltKit docs | EVE-COMPOSITION.md says "Phase 0" while `feltkit({ eve })` is implemented | Planning slice 9 against the truth |
| U9 | FeltDB | Crash-safe owner lock (DATA-DURABILITY D-1) | Host replacement and worker restarts recover without an operator |
| U10 | FeltKit | Readiness that includes the local authority and vault (D-2) | A worker or deploy must not look healthy without authority |

PersonalOS-side work, which only becomes meaningful after U1:
- declare requirements on jobs (§3.1), once WORK-MODEL W4 puts them on `ctx.invocations`;
- one pilot remote job;
- the scenario tests in §6.

## 6. End-to-end scenarios: acceptance for the build phase

Each runs on two machines, or at least two network namespaces, with real processes. None is satisfied by a mock.

| # | Scenario | Pass when |
|---|---|---|
| S1 | **Public-web research step on a remote worker.** Policy `[remote-web, managed]`; `research.step` reads pages on a worker with egress, under a work grant | The attempt records `environment: remote-web`, the worker, and `runAs`/`onBehalfOf` equal to the accept's. The result arrives through an app capability under the claim. No vault credential leaves the control plane |
| S2 | **Residency.** Work needing `residency: ["eu"]`, with a non-EU worker available | Refused at accept (`UNPLACEABLE`, reason names residency), or placed only on an EU environment |
| S3 | **Worker killed mid-step.** | After the lease, the attempt is `unknown`. The replacement receives `previous`, reconciles, and does not repeat an external effect. The dead worker's late report gets `CLAIM_LOST` |
| S4 | **Network partition** between worker and control plane, longer than the lease | The control plane reclaims; the isolated worker's results are refused when it reconnects; the person's record shows one outcome |
| S5 | **Worker revocation** (grant revoked mid-run) | The next protocol call is refused. Once U4 exists, the running handler is cancelled. The invocation records why |
| S6 | **Credential expiry** (worker token or the person's delegation expires mid-run) | Worker token: claims refused, work reclaimable elsewhere. Delegation: the next `decide` is `delegation_expired`, the attempt fails with that decision recorded, nothing runs unauthorized |
| S7 | **Inference locality with personal data.** Work marked `personal` with `inference.locality: ["boundry","customer"]` | Never reaches an external provider. The decision explains it |
| S8 | **Placement change does not change authority.** The environment disappears and the work is re-placed (U3) | The second execution's `authority` deep-equals the first's. Any attempt to change `runAs`/`onBehalfOf` is refused as a re-placement |
| S9 | **Device worker** (phone) runs a short, interruptible step | Battery or network loss is S3. The person can see and take over the work on another surface (sequencing step 6) |

## 7. Slices

| Slice | What | Where | Depends on |
|---|---|---|---|
| **X0** | This investigation, the spike, the contracts and scenarios | PersonalOS docs | **Done** |
| X1 | Upstream requests U1–U3, U8 filed with this document's evidence | FeltKit | — |
| X2 | WORK-MODEL W4: PersonalOS jobs on `ctx.invocations` (prerequisite: placement applies only to platform invocations) | PersonalOS | §7.1 decision for approvals |
| X3 | Requirements declared per job (§3.1), all still `managed`. A test asserts each decision is `managed` with the stated reasons | PersonalOS | X2 |
| X4 | Remote worker pilot: S1 with a Boundry-managed second host, S3 and S4 drills | PersonalOS + operator | U1, X3 |
| X5 | Residency, data class and inference inputs: S2, S7 | upstream, then PersonalOS | U2 |
| X6 | Customer-managed environment: S5, S6, S8 | upstream, then PersonalOS | U3–U5 |
| X7 | Device worker: S9 | PersonalOS mobile + upstream | mobile parity, notifications and takeover |

**The next smallest independently executable slice for placement is X1**: filing U1 with §1.3's evidence. Until U1
exists, no PersonalOS placement code can run in production, so writing any would be building on an unreleased API.
