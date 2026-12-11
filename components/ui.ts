/**
 * GET /v1/ui: Personal OS's navigation publication (AppPort/ui/1, src/navigation.ts). A FeltKit runtime component,
 * declared in feltkit/app.ts. FeltKit 0.6.0 serves components on path prefixes, so this one owns /v1/ and answers
 * only /v1/ui; any other /v1/ path is 404. It holds no authority, reads no data and calls no function: the
 * document is the same for every caller and names nothing of anyone's.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineComponent } from "@feltdb/feltkit";
import { UI_DISCOVERY_PATH, filterUiContribution, validateUiContribution } from "@appport/protocol";
import { UI_CONTRIBUTION } from "../src/navigation.js";

/** Validated once, at load: an invalid publication is a bug that stops the component, never a document served. */
const UI_DOCUMENT = filterUiContribution(validateUiContribution(UI_CONTRIBUTION), []);

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body, null, 2));
}

export default defineComponent(() => ({
  request(request: IncomingMessage, response: ServerResponse) {
    const path = new URL(request.url ?? "/", "http://personalos").pathname.replace(/\/$/, "");
    if (path !== UI_DISCOVERY_PATH) return send(response, 404, { error: { code: "NOT_FOUND", message: `No ${path}.` } });
    if ((request.method ?? "GET") !== "GET") return send(response, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "GET only." } });
    return send(response, 200, UI_DOCUMENT);
  },
  health: () => ({ state: "ready" as const }),
}));
