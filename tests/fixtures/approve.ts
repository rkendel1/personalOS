import { api } from "../../feltkit/_generated/api.js";
import type { TestApp } from "@feltdb/feltkit/testing";

/**
 * The digest a person's client approves a proposal with: read from actions:list, as the web app and the Chrome panel
 * do. A record that is not (or no longer) a proposal of `owner`'s has none: a well-formed digest that names nothing
 * is returned, so the call is refused for the reason under test, not for a malformed argument.
 */
export async function digestFor(t: TestApp, id: string, owner = "ada"): Promise<string> {
  const row = (await t.as(owner).query(api.actions.list, { limit: 500 })).find((a) => a.id === id);
  return row?.digest ?? "0".repeat(64);
}
