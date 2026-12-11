# Navigation (AppPort/ui/1)

Personal OS ("Anywhere Aide") publishes its own navigation so a host, such as Boundry Workplace, can link to it
without keeping a copy of its routes. It uses the existing AppPort/ui/1 contract (`@appport/protocol` 1.8.0,
`ui.ts`). It adds no other protocol.

## What is published

`GET /v1/ui` is served by the `ui` component (`components/ui.ts`) mounted on `/v1/` in `feltkit/app.ts`. It
answers only `/v1/ui`: other methods get 405, and other paths get 404. The data is in `src/navigation.ts`. The
document is anonymous, the same for every caller, and `Cache-Control: no-store`.

| Surface id | Title | Route |
|---|---|---|
| `chat` | Chat | `/#/chat` |
| `today` | Today | `/#/today` |
| `tasks` | Tasks | `/#/tasks` |

The routes are the hash routes `src/App.tsx` reads. Navigation has the same three entries, in group "Personal".
Every `capabilities` list is empty.

Everything in Personal OS is the person's own, so no conversation, task or title is named.

## A conversation's address

| Resource type | Surface | Address |
|---|---|---|
| `conversation` | `chat` | `/#/chat/<conversationId>` |

The server answers a conversation only to its owner (`feltkit/_ops.ts` `own`).

For anyone else, an unknown id, or a deleted conversation, the page says **"This conversation isn't available"**
(`data-testid="conversation-unavailable"`) and offers **Start a new conversation**. It does not:
- show a blank chat;
- fall back to another conversation;
- show the composer. Nothing can be sent into a conversation that is not there.

### A fix this slice needed

Before this slice, an unknown conversation address opened an empty chat with a working composer. The unavailable
state above is new (`src/chat.tsx`).

The browser e2e then found that the composer was still visible. Its `hidden` attribute was overridden by the
`.composer { display: flex }` style. The composer is now not rendered at all while the conversation is
unavailable.

## Handing a person back to Workplace

When the deployment names a Workplace (`WORKPLACE_ORIGIN`), the navigation shows **Back to Workplace**.

- The origin comes from the `navigation:workplace` query (`feltkit/navigation.ts`, any authenticated person),
  checked by `parseWorkplaceOrigin`:
  - https only, except http on loopback or `*.localhost`;
  - no credentials, path, query or fragment;
  - `none` or empty turns it off.
- On a tab, the link carries the surface.
- In a conversation, it carries `type=conversation`, the id, and `route=/#/chat/<id>`.
- It never carries a title, any text, or a credential.

## Configuration

| Variable | Meaning | Default |
|---|---|---|
| `WORKPLACE_ORIGIN` | The Workplace this deployment hands people back to | unset: no link |

## Tests

`tests/navigation.test.ts` (4 tests) checks:
- the document is valid ui/1;
- the return link carries ids and the app's own hash route;
- a conversation address resolves only for its owner, and unknown, others' and deleted conversations all get
  `NOT_FOUND`;
- `navigation:workplace` answers from configuration.

The Workplace browser e2e runs against this server:
- a conversation is handed back and reopens;
- an unknown one shows the unavailable state, and no composer is visible.
