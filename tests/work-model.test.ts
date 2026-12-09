/**
 * Acceptance tests for the canonical work model (docs/production-readiness/WORK-MODEL.md): one person's work keeps one
 * identity across surfaces, a decision made on one surface reaches the record another surface reads, and accepted
 * work survives a restart and runs once.
 *
 * Real FeltKit runtime and the app's own functions throughout; AuthBoundry is the stand-in tests/invocations.test.ts
 * uses (tests/invocations-authboundry-real.test.ts runs the share flow against the real server). Surfaces are their
 * calls, not devices: the iOS share extension and the Chrome panel's summon send `invocations:submit` with the
 * person's session; the web app and the Chrome panel (the same App.tsx) send `assistant:send` and approve through
 * `actions:approve` with the digest from `actions:list`.
 *
 * Tests marked `todo` state what the canonical model requires and is not built yet (WORK-MODEL.md §7); they run, and
 * report instead of failing the suite.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp, type TestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { INVOCATION_CONTRACT } from "../feltkit/_invocation.js";
import { startAuthority, type TestAuthority } from "./fixtures/anywhere.js";
import { digestFor } from "./fixtures/approve.js";

let authority: TestAuthority;
before(async () => { authority = await startAuthority(); });
after(async () => { await authority.close(); });

let n = 0;
const share = (instruction: string, device = "Ada's iPhone", adapter = "ios-share") => ({
  contract: INVOCATION_CONTRACT, invocationId: `wm-${Date.now()}-${++n}`, surface: { adapter, device, version: "1.0" },
  instruction, context: [{ kind: "text" as const, text: "notes from the call" }], submittedAt: Date.now(), timeZone: "America/New_York",
});

/** Run queued invocation jobs the way the services worker does. */
async function settle(t: TestApp, max = 100) {
  const jobs = (t.runtime.services as any).jobs;
  for (let i = 0; i < max; i++) {
    await t.runtime.runServices();
    const due = (await jobs.listJobs("personalos")).filter((j: any) => ["queued", "scheduled", "pending"].includes(j.status) && j.type === "invocation.process");
    if (!due.length) return;
    for (const j of due) await jobs.executeJob("personalos", j.id, "test-worker");
  }
  throw new Error("jobs did not settle");
}
const invocation = async (t: TestApp, who: string, id: string) => (await t.as(who).query(api.invocationstate.get, { invocationId: id })).invocation;

test("identity: work submitted from the phone and from the web is one person's, in one conversation list, and nobody else's", async () => {
  authority.grant("ada");
  const t = await createTestApp();
  try {
    const web = await t.as("ada").mutation(api.assistant.send, { text: "add buy stamps" });
    const e = share("Remind me to call Grace tomorrow at 9am");
    const receipt = await t.as("ada").mutation(api.invocations.submit, { envelope: e });
    await settle(t);
    const mine = (await t.as("ada").query(api.conversations.list, {})).map((c) => c.id);
    assert.ok(mine.includes(web.conversationId), "the web conversation is Ada's");
    assert.ok(mine.includes(receipt.conversationId), "the phone's conversation is Ada's, in the same list the web shows");
    assert.equal((await invocation(t, "ada", e.invocationId)).state, "completed");
    // Another person sees none of it, by any id.
    assert.deepEqual(await t.as("grace").query(api.conversations.list, {}), []);
    await assert.rejects(t.as("grace").query(api.invocationstate.get, { invocationId: e.invocationId }), (x: any) => x.code === "NOT_FOUND");
    await assert.rejects(t.as("grace").query(api.conversations.messagesOf, { conversationId: receipt.conversationId }), (x: any) => ["NOT_FOUND", "FORBIDDEN"].includes(x.code));
  } finally { await t.close(); }
});

test("identity: one request has one id across retries and surfaces; the same id with other content is refused", async () => {
  authority.grant("ada");
  const t = await createTestApp();
  try {
    const e = share("Remind me to send the contract on Friday");
    const first = await t.as("ada").mutation(api.invocations.submit, { envelope: e });
    // The same request delivered again (a lost answer, or the panel resending what the phone sent): a replay.
    const again = await t.as("ada").mutation(api.invocations.submit, { envelope: e });
    assert.equal(again.replayed, true);
    assert.equal(again.conversationId, first.conversationId);
    await assert.rejects(t.as("ada").mutation(api.invocations.submit, { envelope: { ...e, instruction: "Delete everything" } }), (x: any) => x.code === "CONFLICT");
    await settle(t);
    assert.equal((await t.as("ada").query(api.invocationstate.list, {})).length, 1, "one record");
    assert.equal((await t.as("ada").query(api.tasks.list, { status: "open" })).length, 1, "one piece of work");
  } finally { await t.close(); }
});

test("recovery: a share accepted just before a restart runs once after it; a resubmission after the restart is a replay", async () => {
  authority.grant("ada");
  const t = await createTestApp();
  try {
    const e = share("Remind me to renew the domain next Monday");
    await t.as("ada").mutation(api.invocations.submit, { envelope: e });
    assert.equal((await invocation(t, "ada", e.invocationId)).state, "accepted");
    await t.restart(); // the process stops with the work accepted and not started
    await settle(t);
    assert.equal((await invocation(t, "ada", e.invocationId)).state, "completed");
    const replay = await t.as("ada").mutation(api.invocations.submit, { envelope: e });
    assert.equal(replay.replayed, true);
    await settle(t);
    assert.equal((await t.as("ada").query(api.tasks.list, { status: "open" })).length, 1, "the work ran once");
  } finally { await t.close(); }
});

test("cross-surface approval: a deletion shared from the phone, approved on the web, is done, and the phone's record says so", async () => {
  authority.grant("ada");
  const t = await createTestApp();
  try {
    await t.as("ada").mutation(api.tasks.create, { title: "old draft" });
    const e = share("Delete the task old draft");
    await t.as("ada").mutation(api.invocations.submit, { envelope: e });
    await settle(t);
    const waiting = await invocation(t, "ada", e.invocationId);
    assert.equal(waiting.state, "needs_approval");
    const [actionId] = waiting.work.actionIds;
    // The web app (or the Chrome panel) shows the proposal and the person approves what they saw.
    await t.as("ada").mutation(api.actions.approve, { id: actionId, digest: await digestFor(t, actionId) });
    assert.equal((await t.as("ada").query(api.tasks.list, {})).some((x) => x.title === "old draft"), false, "the deletion was done");
    // What the phone's status screen reads (invocationstate:get / list) must say the same.
    const after = await invocation(t, "ada", e.invocationId);
    assert.equal(after.state, "completed", `the share's record converges on the decision (was: ${after.state}, last update: "${after.updates.at(-1)?.text}")`);
  } finally { await t.close(); }
});

test("cross-surface approval: declining on the web ends the phone's request too, with nothing changed", async () => {
  authority.grant("ada");
  const t = await createTestApp();
  try {
    await t.as("ada").mutation(api.tasks.create, { title: "stale notes" });
    const e = share("Delete the task stale notes");
    await t.as("ada").mutation(api.invocations.submit, { envelope: e });
    await settle(t);
    const waiting = await invocation(t, "ada", e.invocationId);
    assert.equal(waiting.state, "needs_approval", JSON.stringify(waiting.updates));
    const [actionId] = waiting.work.actionIds;
    await t.as("ada").mutation(api.actions.reject, { id: actionId });
    assert.ok((await t.as("ada").query(api.tasks.list, {})).some((x) => x.title === "stale notes"), "nothing changed");
    const after = await invocation(t, "ada", e.invocationId);
    assert.deepEqual([after.state, after.error?.code], ["failed", "DECLINED"], `the share's record ends with the decision (last update: "${after.updates.at(-1)?.text}")`);
    assert.match(after.updates.at(-1).text, /^Declined in Anywhere Aide: .*Nothing was changed\.$/);
  } finally { await t.close(); }
});

test("one work list: everything a person started, from every surface, in one place with one state vocabulary", { todo: "WORK-MODEL.md §7 slice W3: no single work view exists; six records keep six vocabularies (F-04)" }, () => {});
test("the platform lifecycle is authoritative: each intake is a FeltKit invocation (ctx.invocations), PersonalOS records reference it", { todo: "WORK-MODEL.md §7 slice W4: PersonalOS keeps its own invocation lifecycle (F-03)" }, () => {});
