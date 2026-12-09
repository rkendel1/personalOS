// Run from the repository root (so @feltdb/feltkit resolves), on Node 26:
//   cp docs/production-readiness/evidence/placement-spike.mjs .spike.mjs && node .spike.mjs; rm .spike.mjs
// Output recorded in EXECUTION-PLACEMENT.md §1.2.
// Spike: the released FeltKit 0.6.0 placement resolver, called through its public export only.
import { resolvePlacement, DEFAULT_PLACEMENT_POLICY } from "@feltdb/feltkit";
const env = (id, kind, extra = {}) => ({ id, kind, version: "1", provides: ["feltkit.function"], limits: { deadlineMs: 900_000 }, cancellation: "cooperative", available: true, ...extra });
const managed = env("managed", "managed");
const phone = env("ada-iphone", "device", { limits: { deadlineMs: 60_000 } });
const dc = env("acme-dc", "customer", { available: false, limits: { deadlineMs: 3_600_000, memoryMb: 4096 } });
const policy = { id: "spike", version: "1", order: ["acme-dc", "managed", "ada-iphone"] };
const req = (o = {}) => ({ needs: ["feltkit.function"], deadlineMs: 120_000, ...o });
const show = (label, input) => {
  const r = resolvePlacement({ at: 0, policy, environments: [managed, phone, dc], constraints: {}, requirements: req(), ...input });
  const d = r.decision ?? r;
  console.log(`\n## ${label}\n` + JSON.stringify({ ok: r.ok ?? !r.error, selected: d.selected ?? null, reason: d.reason ?? d.why ?? null, evaluations: (d.evaluations ?? []).map(e => [e.environment ?? e.id, e.eligible, (e.reasons ?? []).join("; ")]) }, null, 1));
};
console.log("DEFAULT_PLACEMENT_POLICY", JSON.stringify(DEFAULT_PLACEMENT_POLICY));
show("no constraints (customer DC first in policy, but unavailable)", {});
show("allow only the customer DC (unavailable) → expect UNPLACEABLE", { constraints: { allow: ["acme-dc"] } });
show("needs 2 GB memory → only an environment that promises memory", { requirements: req({ memoryMb: 2048 }) });
show("deny device, prefer the phone → preference explained, not obeyed", { constraints: { deny: ["device"], prefer: "ada-iphone" } });
show("a 2 h deadline → nothing promises it", { requirements: req({ deadlineMs: 7_200_000 }) });
show("order-independence: environments reversed", { environments: [dc, phone, managed] });
