/**
 * Personal OS's published navigation (AppPort/ui/1; src/navigation.ts, docs/NAVIGATION.md) and its conversation
 * address (#/chat/<conversationId>).
 *  - The document is valid under @appport/protocol's own validator, at this package's version, naming nothing.
 *  - The return link carries ids and a hash route the app reads; nothing for screens it does not publish.
 *  - A conversation address resolves only for its owner: another account, an unknown id and a deleted conversation
 *    all get NOT_FOUND, and none of them is answered with another conversation.
 *  - navigation:workplace answers from configuration.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTestApp } from "@feltdb/feltkit/testing";
import { validateUiContribution } from "@appport/protocol";
import { api } from "../feltkit/_generated/api.js";
import { hereFor, parseWorkplaceOrigin, PRODUCT_VERSION, UI_CONTRIBUTION, workplaceReturnUrl } from "../src/navigation.js";

const say = (t: any, text: string, who = "ada") => t.as(who).mutation(api.assistant.send, { text, today: "2026-11-11", tzOffset: 300 });

test("navigation: a valid AppPort/ui/1 document at this package's version", () => {
  const doc = validateUiContribution(UI_CONTRIBUTION);
  assert.equal(doc.product.id, "personalos");
  assert.equal(PRODUCT_VERSION, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  assert.deepEqual(doc.surfaces.map((s) => s.route), ["/#/chat", "/#/today", "/#/tasks"]);
  for (const s of doc.surfaces) assert.deepEqual(s.capabilities, []);
});

test("navigation: the return link carries ids and the app's own hash route", () => {
  const u = new URL(workplaceReturnUrl("https://workplace.example", hereFor("chat", "c_1")));
  assert.equal(u.origin + u.pathname, "https://workplace.example/return/personalos");
  assert.deepEqual(Object.fromEntries(u.searchParams), { surface: "chat", type: "conversation", id: "c_1", route: "/#/chat/c_1" });
  assert.deepEqual(Object.fromEntries(new URL(workplaceReturnUrl("https://workplace.example", hereFor("today", null))).searchParams), { surface: "today" });
  assert.equal(new URL(workplaceReturnUrl("https://workplace.example", hereFor("settings", null))).search, "");
  assert.equal(parseWorkplaceOrigin("http://evil.example"), null);
  assert.equal(parseWorkplaceOrigin("https://workplace.example/"), "https://workplace.example");
});

test("navigation: a conversation address resolves only for its owner; unknown, others' and deleted are NOT_FOUND", async () => {
  const t = await createTestApp();
  try {
    const { conversationId } = await say(t, "hello");
    const { conversationId: graces } = await say(t, "hi there", "grace");
    assert.ok((await t.as("ada").query(api.conversations.messagesOf, { conversationId })).length > 0);
    for (const [who, id] of [["grace", conversationId], ["ada", graces], ["ada", "doesnotexist"]] as const) {
      await assert.rejects(() => t.as(who).query(api.conversations.messagesOf, { conversationId: id }), (e: any) => e.code === "NOT_FOUND" && e.message === `No conversation ${id}.`);
    }
    await t.as("ada").mutation(api.conversations.remove, { id: conversationId });
    await assert.rejects(() => t.as("ada").query(api.conversations.messagesOf, { conversationId }), (e: any) => e.code === "NOT_FOUND");
    await assert.rejects(() => t.query(api.conversations.messagesOf, { conversationId: graces }));
  } finally {
    await t.close();
  }
});

test("navigation:workplace answers from configuration", async () => {
  const saved = process.env.WORKPLACE_ORIGIN;
  const t = await createTestApp();
  try {
    delete process.env.WORKPLACE_ORIGIN;
    assert.deepEqual(await t.as("ada").query(api.navigation.workplace, {}), { origin: null });
    process.env.WORKPLACE_ORIGIN = "https://workplace.example";
    assert.deepEqual(await t.as("ada").query(api.navigation.workplace, {}), { origin: "https://workplace.example" });
    await assert.rejects(() => t.query(api.navigation.workplace, {}));
  } finally {
    if (saved === undefined) delete process.env.WORKPLACE_ORIGIN; else process.env.WORKPLACE_ORIGIN = saved;
    await t.close();
  }
});
