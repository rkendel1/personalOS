/**
 * Personal OS's navigation ("Anywhere Aide"), as it publishes it (AppPort/ui/1, GET /v1/ui, served by
 * components/ui.ts) and as it hands a person back to Workplace. Pure: the browser imports it, the component serves it,
 * tests validate it with @appport/protocol's own validateUiContribution.
 *
 * What is published: the screens every account opens (Chat, Today, Tasks), at the hash routes src/App.tsx reads.
 * Everything here is the person's own: no conversation, task or title is named, and a publication is the same for
 * everyone who asks. A conversation's address is /#/chat/<conversationId>; the server answers it only to its owner
 * (feltkit/_ops.ts own), and anyone else, or an unknown id, sees "This conversation isn't available".
 */
export const PRODUCT_ID = "personalos";
/** package.json "version" (tests/navigation.test.ts keeps them equal). */
export const PRODUCT_VERSION = "0.1.0";

export const UI_CONTRIBUTION = {
  protocol: "AppPort/ui/1",
  product: { id: PRODUCT_ID, version: PRODUCT_VERSION },
  surfaces: [
    { id: "chat", title: "Chat", route: "/#/chat", capabilities: [] as string[] },
    { id: "today", title: "Today", route: "/#/today", capabilities: [] as string[] },
    { id: "tasks", title: "Tasks", route: "/#/tasks", capabilities: [] as string[] },
  ],
  navigation: [
    { id: "chat", label: "Chat", group: "Personal", order: 0, surface: "chat" },
    { id: "today", label: "Today", group: "Personal", order: 1, surface: "today" },
    { id: "tasks", label: "Tasks", group: "Personal", order: 2, surface: "tasks" },
  ],
  composition: { requires: [] as string[] },
};

export type Here = { surface: "chat" | "today" | "tasks" } | { surface: "chat"; type: "conversation"; id: string };

/** The current screen (src/App.tsx readHash) as a Here; null for a screen this product does not publish. */
export function hereFor(tab: string, conversation: string | null): Here | null {
  if (tab === "chat" && conversation) return { surface: "chat", type: "conversation", id: conversation };
  return tab === "chat" || tab === "today" || tab === "tasks" ? { surface: tab } : null;
}

/**
 * The address of Workplace's return page for this product. `workplaceOrigin` comes from this deployment's
 * configuration (WORKPLACE_ORIGIN), never from a request. Ids and a path only: no title, no text, no credential.
 */
export function workplaceReturnUrl(workplaceOrigin: string, here: Here | null): string {
  const url = new URL(`/return/${PRODUCT_ID}`, workplaceOrigin);
  if (!here) return url.toString();
  url.searchParams.set("surface", here.surface);
  if ("type" in here) {
    url.searchParams.set("type", here.type);
    url.searchParams.set("id", here.id);
    url.searchParams.set("route", `/#/chat/${encodeURIComponent(here.id)}`);
  }
  return url.toString();
}

/** A configured Workplace origin: https, or http on a loopback name. Anything else is no Workplace at all. */
export function parseWorkplaceOrigin(value: string | undefined): string | null {
  if (!value || value.trim() === "" || value.trim() === "none") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return null;
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname.endsWith(".localhost");
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return url.origin;
  return null;
}
