/**
 * The `readiness` runtime component (feltkit/app.ts `components.readiness`, required): the application is ready only
 * when its authority answers decisions (feltkit/readiness.ts). FeltKit joins this component's health into
 * `/_feltkit/health` (503 `partial`/`unhealthy` while it is not ready), which is the container's health check and so
 * what @appport/hetzner-deploy waits for before it keeps a deployment, or rolls it back.
 *
 * What a passing check proves, and why it covers the credential vault: PersonalOS runs a local AuthBoundry
 * (`authority.local`), which FeltKit starts by reading and writing its own credentials in the vault. With a missing
 * key the process refuses to start; with a wrong key the vault cannot be decrypted, the authority does not start, and
 * every decision is `unavailable`. So an answered decision means the vault opened with the configured key, for reading
 * and writing, in this process.
 *
 * Liveness stays separate: this never stops or restarts anything (Docker does not restart an unhealthy container; its
 * restart policy acts on exit). Health answers from the last probe; a probe runs at start and again at most every
 * PERSONALOS_READINESS_RECHECK_MS (default 10 minutes), because each probe is a recorded decision.
 * The public health body says only which check failed; the reason goes to the log.
 *
 * States: `ready` (the authority answered), `failed` (a vault or hosted authority is configured and the authority does
 * not answer), `unconfigured` (neither is configured: FeltKit's own deploy boot check, with isolated state). Every state
 * but `ready` makes /_feltkit/health answer 503.
 */
import { defineComponent } from "@feltdb/feltkit/server";

type State = "ready" | "starting" | "unconfigured" | "failed";

export default defineComponent(async (ctx) => {
  const recheckMs = Number(process.env.PERSONALOS_READINESS_RECHECK_MS) > 0 ? Number(process.env.PERSONALOS_READINESS_RECHECK_MS) : 10 * 60_000;
  let state: State = "starting";
  let detail = "checking that the authority answers";
  let checkedAt = 0;
  let running: Promise<void> | null = null;
  // Whether this environment is configured to have an authority at all (names only: never a value).
  const configured = () => Boolean(process.env.FELTKIT_CREDENTIAL_VAULT || process.env.AUTHBOUNDRY_URL);

  const probe = async () => {
    try {
      const r = await ctx.call<{ outcome: string; reason: string | null }>("readiness:authority", {});
      if (r.outcome === "deny" || r.outcome === "allow") {
        if (state !== "ready") ctx.log.info(`readiness: the authority answers (${r.outcome})`);
        state = "ready";
        detail = "the authority answers decisions";
      } else if (!configured()) {
        // FeltKit's deploy boot check runs the build with isolated state and no production configuration, where
        // "unconfigured" is the expected answer. Still 503 at /_feltkit/health: never ready.
        state = "unconfigured";
        detail = "no credential vault or hosted authority is configured for this environment";
        ctx.log.warn(`readiness: ${detail}; the authority is ${r.outcome}.`);
      } else {
        state = "failed";
        detail = "the authority does not answer decisions";
        ctx.log.warn(`readiness: the authority is ${r.outcome}${r.reason ? `: ${r.reason}` : ""}. Deployment verification fails until it answers.`);
      }
    } catch (error) {
      state = "failed";
      detail = "the readiness probe could not run";
      ctx.log.warn(`readiness: the probe failed: ${(error as Error).message}`);
    } finally {
      checkedAt = Date.now();
    }
  };
  const refresh = () => (running ??= probe().finally(() => { running = null; }));

  await refresh();
  const report = () => {
    if (Date.now() - checkedAt >= recheckMs) void refresh();
    return { state, detail, checks: { authority: { state, detail } } };
  };
  return {
    health: async () => report(),
    // GET /readiness/: the same, for an operator or a deploy script (FeltKit requires a component to serve a route;
    // its boot check reaches the first one). Only states, never a reason, a credential or a path.
    request: (_request, response) => {
      const r = report();
      response.writeHead(r.state === "ready" ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify({ ...r, checkedAt: new Date(checkedAt).toISOString() }));
    },
    close: async () => { await running; },
  };
});
