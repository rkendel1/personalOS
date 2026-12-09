/**
 * Deployment readiness (docs/production-readiness/DATA-DURABILITY.md, F-20): does the authority answer?
 *
 * Called only by the `readiness` runtime component (readiness/component.ts), whose health joins FeltKit's
 * `/_feltkit/health`, which the container's health check and @appport/hetzner-deploy's rollback read.
 *
 * It asks AuthBoundry, through the application's own `ctx.authority` (the same contract every decision uses), for a
 * capability on behalf of a principal that can hold no delegation (`user:readiness-probe` is no account: account ids
 * are `acct_…`). An authority that runs answers `deny`; a local authority that did not start (a vault it cannot open
 * with FELTKIT_CREDENTIAL_VAULT_KEY, its state unreadable, its package missing) or a hosted one that is unreachable
 * answers `unavailable`. Nothing is granted, stored or changed: the decision is recorded as every decision is.
 */
import { app } from "./app.js";

/** An existing, read-only capability in the contract: what is asked does not matter, only that it is answered. */
export const PROBE_CAPABILITY = "personalos.tasks.read";
export const PROBE_PRINCIPAL = "user:readiness-probe";

export const authority = app.action({
  access: "readiness.probe",
  args: {},
  handler: async (ctx) => {
    const d = await ctx.authority.decide({ capability: PROBE_CAPABILITY, onBehalfOf: { principal: PROBE_PRINCIPAL }, context: { purpose: "readiness" } });
    return { outcome: d.outcome, decisionId: d.decisionId, reason: d.reason ? d.reason.slice(0, 300) : null };
  },
});
