/**
 * Every platform package must be loaded as exactly one copy by the application.
 *
 *   node scripts/check-single-copy.mjs [package-lock.json]   (CI; exits non-zero on a violation)
 *
 * For each package, every package in the lockfile that depends on it is resolved the way Node resolves it (the
 * nearest node_modules walking up from the dependent), and all of them must reach the same copy. The root's own
 * dependencies count too. The one exception is `@authboundry/core`: `@authboundry/local` starts AuthBoundry as a
 * separate child process (spawn, node_modules/@authboundry/local/index.js), so what it resolves is never loaded by
 * the application. It is reported, not failed (docs/production-readiness/DEPENDENCY-DELTA.md §4).
 */
import { readFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(process.argv[2] ?? new URL("../package-lock.json", import.meta.url), "utf8")).packages;
const WANT = ["@feltdb/feltkit", "@appport/services", "@appport/resolver-client", "@appport/resolver-core"];
const OWN_PROCESS = new Set(["node_modules/@authboundry/core"]);

/** The lockfile key Node reaches for `name` required from the package at `from` ("" is the root). */
function resolve(from, name) {
  for (let dir = from; ; ) {
    const key = `${dir ? `${dir}/` : ""}node_modules/${name}`;
    if (lock[key]) return key;
    if (!dir) return null;
    const i = dir.lastIndexOf("/node_modules/");
    dir = i < 0 ? "" : dir.slice(0, i);
  }
}

let bad = 0;
for (const name of WANT) {
  const loaded = new Map(); // copy → dependents in the application's process
  const apart = [];
  for (const [key, pkg] of Object.entries(lock)) {
    if (!{ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies }[name]) continue;
    const copy = resolve(key, name);
    if (!copy) continue;
    if (OWN_PROCESS.has(key)) apart.push(`${copy}@${lock[copy].version}`);
    else loaded.set(copy, [...(loaded.get(copy) ?? []), key || "(app)"]);
  }
  const copies = [...loaded].map(([copy, by]) => `${copy}@${lock[copy].version} (for ${by.join(", ")})`);
  console.log(`${copies.length === 1 || copies.length === 0 ? "ok  " : "FAIL"} ${name}: ${copies.join("; ") || "not a dependency"}${apart.length ? ` | AuthBoundry's own process: ${apart.join(", ")}` : ""}`);
  if (copies.length > 1) bad++;
}
process.exit(bad);
