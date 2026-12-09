# Remediation plan

**Dated:** 2026-12-09. Ordered by dependency, not by the initiative's phase numbers: the platform upgrade (F-01) is
a precondition for placement, approvals of exact calls, agent control and quotas, so it comes first.

Each slice is independently reviewable, leaves CI green, and states its acceptance test. "Owner" names who must act
when it is not this repository.

| Slice | Findings | What | Acceptance | Owner | Status |
|---|---|---|---|---|---|
| **0** | — | Baseline, findings, dependency delta, this plan | These documents, evidence-labelled | PersonalOS | Done in this branch |
| **1** | F-01, F-11, F-12, F-15 | FeltKit 0.3.34 → 0.6.0, stack-ui 0.11.0, resolver-client 0.3.2; CI and deploy on Node 26; test AuthBoundry 1.20.0; precise single-copy check; codegen, measure | Full suite with real AuthBoundry on Node 26; web and extension build | PersonalOS | **Done**: 181/181, agent 161/161, builds |
| **2** | F-02 | Digest-bound approval of PersonalOS's own proposals | Right digest runs once; another's or forged is refused and runs nothing; UI sends it | PersonalOS | **Done**: 182/182, browser e2e |
| 3 | F-08 | Agent job in CI on Node 26; then `@appport/eve` 1.0.2 → 2.0.0 as its own slice | Agent suite green in CI | PersonalOS | **CI job added**; eve 2.0.0 next |
| 4 | F-10 | Application-wide quota plus per-function quotas on turn, research, web reads | `RATE_LIMITED` test; `feltkit readiness --env production` has no quota warning | PersonalOS | Next |
| 5 | F-06 (EXECUTION-PLACEMENT X0–X7) | **Placement as a platform capability.** Design done (EXECUTION-PLACEMENT.md). Building is blocked: FeltKit 0.6.0 does not export `RemoteEnvironment` and offers no declarative or stored environment/policy registration (Run), so no deployed app can place remote work | Scenarios S1–S9 on two machines | Upstream U1–U3 first, then PersonalOS X2–X4 | **Design done; build blocked upstream (U1)** |
| 6 | F-03 (WORK-MODEL W4) | Summons on `ctx.invocations` (lifecycle, attempts, digest approval) with PersonalOS keeping the conversation and interpretation; no destructive migration: additive `platformInvocationId`, legacy records read as they are (WORK-MODEL.md §7); approval authority decision first (§7.1) | iOS/Chrome contract tests unchanged; no PersonalOS lifecycle enum for summons | PersonalOS | Planned; needs slice 1 |
| 5a | F-22 (WORK-MODEL W1, W2) | Decisions converge across surfaces; identity and recovery acceptance suite (`tests/work-model.test.ts`) | 5 pass, 2 `todo` stating W3/W4 | PersonalOS | **Done** |
| 7 | F-04 (WORK-MODEL W3) | One work view (a query) over the six records, one status vocabulary, used by web, extension and iOS | Contract test of the mapping; iOS lists all work | PersonalOS | Planned; after 6 |
| 8 | F-09 | iOS: work list with approve/answer through the same functions; push once the platform has a channel | From the app alone: see, approve with digest, see it complete | PersonalOS; push: FeltKit / AppPort Services | Planned |
| 9 | F-07 | Agent onto FeltKit-composed eve (`feltkit({ eve })`, sessions in FeltDB through `@appport/eve-world-feltdb` 0.2.0); dynamic model | Agent work is one FeltKit-held record | PersonalOS; needs the agent on eve ≥2.0.0 (FeltKit's peer range; the agent is on 1.0.2). The composition is implemented in 0.6.0 (`dist/server/eve.js`), although its doc still says Phase 0 (U8) | **Unblocked upstream; eve 2.x upgrade first** |
| 10 | F-05, F-19–F-21 | Durability: reproduced locally (DATA-DURABILITY.md, `deploy/hetzner/test-durability.sh`). **F-20 fixed:** readiness covers the authority and vault, and a wrong or missing key fails remote.sh's verification and rolls back (Run). Remaining: F-19 crash-safe lock recovery, F-21 off-host backup with the vault key, operator read-only host check | Host check recorded; off-host restore drill passes the script | Operator + upstream (FeltDB lock; hetzner-deploy first-deploy defect) | **F-20 done; F-19 next** |
| 11 | F-13, F-14 | Move the deploy tool to devDependencies at an exact version; remove committed build output | — | PersonalOS | Hygiene |

## What is deliberately not planned

- **No new scheduler, approval engine, invocation store or state machine.** Slices 5–7 move work onto FeltKit's
  existing ones and add only a read-side view.
- **No migration of running processes.** Mobility is: the durable record is visible and controllable from every
  surface (session mobility), and work placed on an environment is reclaimed elsewhere only after its lease expires,
  with the earlier attempt reported as `unknown` (FeltKit's contract). Arbitrary in-flight process migration is not a
  goal and is not claimed.
- **No compatibility layer** for two `@appport/services` copies: they are in different processes (DEPENDENCY-DELTA §4).
