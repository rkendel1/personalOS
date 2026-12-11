import { defineChannel, GET, POST } from "eve/channels";
import { parseAnswers } from "eve/client";
import {
  extractBearerToken,
  jwtEcdsa,
  jwtHmac,
  routeAuth,
  verifyJwtEcdsa,
  withAuthChallenges,
} from "eve/channels/auth";
import { call } from "eve/events";
import { toolResultFrom } from "eve/tools";

import { fault } from "../lib/faults";
import { invokeCallsOf, reconcileAll, reconcileWork, replyOf } from "../lib/recovery";
import { decideOutcome, readOperation, settleOperation } from "../lib/operations";
import {
  acceptWork,
  bindSession,
  citeNew,
  openQuestions,
  readCancellation,
  recordQuestion,
  requestCancellation,
  settleQuestion,
  WAITING,
  readCallLink,
  readSubmission,
  readWork,
  recordProgress,
  workIdFor,
} from "../lib/work";
import appportInvoke from "../tools/appport_invoke";

const MAX_OBJECTIVE_LENGTH = 4000;
const MAX_KEY_LENGTH = 200;

const auth = [
  jwtHmac({
    algorithm: "HS256",
    audiences: [process.env.AGENT_JWT_AUDIENCE ?? "appport-agent"],
    issuer: process.env.AGENT_JWT_ISSUER ?? "appport-agent-operator",
    secret: process.env.AGENT_JWT_SECRET ?? "",
  }),
];

export const IDENTITY_AUDIENCE = "appport-agent-identity";
/** Who, inside the identity authority, asserts the person: its `azp` (authorized party) claim. */
export const ASSERTING_PARTY = "surfaces";
/** The longest an identity token may live (exp - iat): each one is signed for one request. */
export const MAX_IDENTITY_TOKEN_SECONDS = 300;
const MAX_SURFACE_BYTES = 4096;
const PERSON = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,99}$/u;

const requesterIssuer = () => process.env.AGENT_JWT_ISSUER ?? "appport-agent-operator";

/** A verified token's lifetime, read from its payload (only ever called after its signature verified). */
function shortLived(token: string): boolean {
  try {
    const encoded = token.split(".")[1] ?? "";
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
      exp?: unknown;
      iat?: unknown;
    };
    return (
      typeof payload.exp === "number" &&
      typeof payload.iat === "number" &&
      payload.exp > payload.iat &&
      payload.exp - payload.iat <= MAX_IDENTITY_TOKEN_SECONDS
    );
  } catch {
    return false;
  }
}

/**
 * The identity authority (Personal OS): it resolves who a surface's sender is and asserts that person here.
 * Only a token it signed (ES256, verified with its public key) may name a person, and the token itself
 * names them: `sub` is the person, `azp` the asserting party ("surfaces"). Each token is short-lived
 * (at most five minutes) and bound to this audience. Nothing in a body or path can name anyone else.
 */
function identityAuthority() {
  const publicKey = process.env.APPPORT_AGENT_IDENTITY_PUBLIC_KEY;
  const issuer = process.env.APPPORT_AGENT_IDENTITY_ISSUER;
  if (!publicKey || !issuer || issuer === requesterIssuer()) return null;
  const config = {
    algorithm: "ES256",
    audiences: [IDENTITY_AUDIENCE],
    claims: { azp: [ASSERTING_PARTY] },
    issuer,
    publicKey,
  } as const;
  const verify = withAuthChallenges(
    async (request: Request) => {
      const token = extractBearerToken(request.headers.get("authorization"));
      const verified = await verifyJwtEcdsa(token, config);
      if (!verified.ok || token === null || !shortLived(token)) return null;
      return verified.sessionAuth;
    },
    [{ scheme: "Bearer" }],
  );
  type Caller = {
    readonly attributes?: Readonly<Record<string, unknown>>;
    readonly principalId?: string;
    readonly subject?: string;
  };
  /** Whether the caller authenticated as the identity authority (its issuer, never the requester's). */
  const isAuthority = (caller: Caller) => caller.principalId?.startsWith(`${issuer}:`) === true;
  /** The person a verified authority token names, or undefined for any other caller. */
  const personOf = (caller: Caller) =>
    isAuthority(caller) &&
    caller.attributes?.azp === ASSERTING_PARTY &&
    typeof caller.subject === "string" &&
    PERSON.test(caller.subject) &&
    caller.principalId === `${issuer}:${caller.subject}`
      ? caller.subject
      : undefined;
  return {
    assertedBy: `${issuer}:${ASSERTING_PARTY}`,
    auth: [verify],
    isAuthority,
    personOf,
  };
}

function surfaceOf(
  value: unknown,
): Readonly<Record<string, string | number | boolean | null>> | null {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  if (JSON.stringify(value).length > MAX_SURFACE_BYTES) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  const scalar = (entry: unknown) =>
    entry === null || ["string", "number", "boolean"].includes(typeof entry);
  return entries.every(([, entry]) => scalar(entry))
    ? (Object.fromEntries(entries) as Record<string, string | number | boolean | null>)
    : null;
}

export const SETTLEMENT_AUDIENCE = "appport-agent-settlement";
const MAX_SETTLEMENT_BYTES = 4096;

function operatorAuth() {
  const publicKey = process.env.APPPORT_AGENT_OPERATOR_PUBLIC_KEY;
  const issuer = process.env.APPPORT_AGENT_OPERATOR_ISSUER;
  if (!publicKey || !issuer) return null;
  return [jwtEcdsa({ algorithm: "ES256", audiences: [SETTLEMENT_AUDIENCE], issuer, publicKey })];
}

const problem = (status: number, code: string, message: string) =>
  Response.json({ code, message, ok: false }, { status });

/**
 * Who may see, answer or stop this work: its requester, or the identity authority that asserted it
 * (for the person it named). Anyone else learns nothing, not even that it exists.
 */
async function readerOf(request: Request, workId: string) {
  const authority = identityAuthority();
  const caller = await routeAuth(request, [...auth, ...(authority?.auth ?? [])]);
  if (caller instanceof Response) return { ok: false, response: caller } as const;
  const submission = await readSubmission(workId);
  // The identity authority reads only work it asserted, and only for the person its token names.
  const person = authority?.personOf(caller);
  const reader =
    authority?.isAuthority(caller) === true
      ? person !== undefined && submission?.asserted_by === authority.assertedBy
        ? `${requesterIssuer()}:${person}`
        : undefined
      : caller.principalId;
  if (reader === undefined || submission === null || submission.requester !== reader)
    return { ok: false, response: problem(404, "WORK_NOT_FOUND", "No such work.") } as const;
  return { ok: true, reader, submission } as const;
}

const MAX_ANSWER_BYTES = 8192;

type Operations = Parameters<typeof reconcileAll>[0];
let startupReconciliation: Promise<unknown> | undefined;

function reconcileOnce(ops: Operations) {
  startupReconciliation ??= reconcileAll(ops).catch((error: unknown) => {
    startupReconciliation = undefined;
    throw error;
  });
  return startupReconciliation;
}

export default defineChannel({
  routes: [
    POST("/work", async (request, { from, resolveSession }) => {
      const authority = identityAuthority();
      const caller = await routeAuth(request, [...auth, ...(authority?.auth ?? [])]);
      if (caller instanceof Response) return caller;
      if (caller.principalId === undefined) return problem(401, "UNAUTHENTICATED", "No principal.");
      const key = request.headers.get("idempotency-key") ?? "";
      if (key.length === 0 || key.length > MAX_KEY_LENGTH)
        return problem(400, "IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header.");
      const body = (await request.json().catch(() => null)) as {
        objective?: unknown;
        onBehalfOf?: unknown;
        readOnly?: unknown;
        surface?: unknown;
      } | null;
      const asserting = authority?.isAuthority(caller) === true;
      if (!asserting && (body?.onBehalfOf !== undefined || body?.surface !== undefined))
        return problem(
          403,
          "ON_BEHALF_OF_NOT_ALLOWED",
          "Only the identity authority may name the person work is for.",
        );
      // The person is the one the authority's verified token names, never the body's: a body that names
      // anyone else is refused, not corrected.
      const person = asserting ? authority?.personOf(caller) : undefined;
      if (asserting && person === undefined)
        return problem(
          400,
          "INVALID_ON_BEHALF_OF",
          "The identity authority's token must name the person (sub).",
        );
      if (asserting && body?.onBehalfOf !== undefined && body.onBehalfOf !== person)
        return problem(
          403,
          "ON_BEHALF_OF_NOT_ALLOWED",
          "The identity authority's token names a different person than onBehalfOf.",
        );
      const surface = asserting ? surfaceOf(body?.surface) : {};
      if (surface === null)
        return problem(
          400,
          "INVALID_SURFACE",
          "surface must be an object of scalar values, at most 4 KB.",
        );
      const assertedBy = authority?.assertedBy ?? "";
      const principalId = asserting ? `${requesterIssuer()}:${String(person)}` : caller.principalId;
      const requester = asserting
        ? {
            ...caller,
            attributes: { ...caller.attributes, assertedBy },
            principalId,
          }
        : caller;
      const objective = body?.objective;
      if (body?.readOnly !== undefined && typeof body.readOnly !== "boolean")
        return problem(400, "INVALID_READ_ONLY", "readOnly must be a boolean.");
      if (
        typeof objective !== "string" ||
        objective.length === 0 ||
        objective.length > MAX_OBJECTIVE_LENGTH
      )
        return problem(400, "INVALID_OBJECTIVE", "objective must be a non-empty string.");
      await reconcileOnce({ from, resolveSession });

      const acceptance = await acceptWork(
        { ...requester, principalId },
        key,
        objective,
        body?.readOnly === true,
        asserting ? { assertedBy, surface } : undefined,
      );
      if (acceptance.outcome === "conflict")
        return problem(
          409,
          "IDEMPOTENCY_KEY_REUSED",
          "This key was used for a different objective.",
        );
      const { workId } = acceptance;
      await fault("work.accepted", { objective, workId });
      const delivery = await from(workId).send(objective, {
        auth: { ...requester, principalId },
        idempotencyKey: `work:${workId}`,
      });
      return Response.json(
        { replayed: acceptance.outcome === "replayed", sessionId: delivery.sessionId, workId },
        { status: acceptance.outcome === "accepted" ? 201 : 200 },
      );
    }),

    GET("/work/:workId", async (request, { from, params, resolveSession }) => {
      const workId = params.workId ?? "";
      const allowed = await readerOf(request, workId);
      if (!allowed.ok) return allowed.response;
      await reconcileOnce({ from, resolveSession });
      const work = await readWork(allowed.reader, workId);
      if (work === null) return problem(404, "WORK_NOT_FOUND", "No such work.");
      const live = await resolveSession(workId);
      return Response.json({ ...work, liveSessionId: live?.id ?? null });
    }),

    // The requester answers what the work is waiting on. The answer goes to the same eve session as the
    // requester, so eve resumes the turn that asked (never a new one), under its own response policy.
    POST("/work/:workId/answers", async (request, { from, params, resolveSession }) => {
      const workId = params.workId ?? "";
      const allowed = await readerOf(request, workId);
      if (!allowed.ok) return allowed.response;
      await reconcileOnce({ from, resolveSession });
      const text = await request.text();
      if (text.length > MAX_ANSWER_BYTES)
        return problem(413, "ANSWER_TOO_LARGE", "The answer is too large.");
      let answers;
      try {
        answers = parseAnswers((JSON.parse(text) as { answers?: unknown }).answers);
      } catch {
        return problem(
          400,
          "INVALID_ANSWERS",
          "Send { answers: [{ interactionId, optionId?, text? }] }.",
        );
      }
      const open = new Set((await openQuestions(workId)).map((question) => question.interaction_id));
      const unknown = answers.filter((answer) => !open.has(answer.interactionId));
      if (answers.length === 0 || unknown.length > 0)
        return problem(
          409,
          "NOT_WAITING",
          "The work is not waiting on that question (it was answered, withdrawn, or never asked).",
        );
      const delivery = await from(workId).respond(answers, { auth: allowed.submission.auth });
      return Response.json({ accepted: answers.length, sessionId: delivery.sessionId }, { status: 202 });
    }),

    // The requester stops the work. The request is recorded before eve is told, so it survives a crash;
    // the work becomes cancelled only once every operation it started has an established outcome.
    POST("/work/:workId/cancel", async (request, { from, params, resolveSession }) => {
      const workId = params.workId ?? "";
      const allowed = await readerOf(request, workId);
      if (!allowed.ok) return allowed.response;
      await reconcileOnce({ from, resolveSession });
      const work = await readWork(allowed.reader, workId);
      if (work === null) return problem(404, "WORK_NOT_FOUND", "No such work.");
      if (work.status === "completed" || work.status === "cancelled")
        return problem(409, "ALREADY_FINISHED", `The work is already ${work.status}.`);
      const cancellation = await requestCancellation(workId, allowed.reader);
      const live = await resolveSession(workId);
      if (live !== null) await from(workId).cancel();
      else await reconcileWork({ from, resolveSession }, workId);
      return Response.json(
        { cancellation: { requestedAt: cancellation.requested_at }, workId },
        { status: 202 },
      );
    }),

    // The identity authority finds work it submitted by its own key (after a submission whose answer it
    // never got): an observation, so it never has to send again to learn whether the work exists.
    GET("/submissions/:person/:key", async (request, { params }) => {
      const authority = identityAuthority();
      const caller = authority === null ? null : await routeAuth(request, authority.auth);
      const person =
        caller === null || caller instanceof Response ? undefined : authority?.personOf(caller);
      if (authority === null || person === undefined)
        return problem(
          403,
          "FORBIDDEN",
          "Only the identity authority may look up its submissions.",
        );
      // Only the person the token names: the path cannot name another.
      if (params.person !== person)
        return problem(
          403,
          "ON_BEHALF_OF_NOT_ALLOWED",
          "The identity authority's token names a different person.",
        );
      const workId = workIdFor(`${requesterIssuer()}:${person}`, params.key ?? "");
      const submission = await readSubmission(workId);
      if (submission?.asserted_by !== authority.assertedBy)
        return problem(404, "WORK_NOT_FOUND", "No work was submitted with this key.");
      return Response.json({ workId });
    }),

    POST("/work/reconcile", async (request, { from, resolveSession }) => {
      const caller = await routeAuth(request, auth);
      if (caller instanceof Response) return caller;
      const operator = process.env.APPPORT_AGENT_OPERATOR;
      if (operator === undefined || caller.principalId !== operator)
        return problem(403, "FORBIDDEN", "Only the operator may reconcile work.");
      const results = await reconcileAll({ from, resolveSession });
      return Response.json({ results });
    }),

    POST("/operations/:operationId/settle", async (request, { from, params, resolveSession }) => {
      const operatorKey = operatorAuth();
      if (operatorKey === null)
        return problem(
          503,
          "SETTLEMENT_NOT_CONFIGURED",
          "Settlement needs APPPORT_AGENT_OPERATOR_PUBLIC_KEY and APPPORT_AGENT_OPERATOR_ISSUER.",
        );
      const operator = await routeAuth(request, operatorKey);
      if (operator instanceof Response) return operator;
      if (operator.principalId === undefined)
        return problem(401, "UNAUTHENTICATED", "No operator principal.");
      const text = await request.text();
      if (text.length > MAX_SETTLEMENT_BYTES)
        return problem(413, "SETTLEMENT_TOO_LARGE", "The settlement body is too large.");
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return problem(400, "INVALID_SETTLEMENT", "The settlement must be JSON.");
      }
      const result = await settleOperation(params.operationId ?? "", operator.principalId, body);
      if (result.kind === "invalid") return problem(400, "INVALID_SETTLEMENT", result.message);
      if (result.kind === "not_found")
        return problem(404, "OPERATION_NOT_FOUND", "No such operation.");
      if (result.kind === "refused") return problem(409, "SETTLEMENT_REFUSED", result.message);
      const work = await reconcileWork({ from, resolveSession }, result.operation.work_id);
      return Response.json({ operation: result.operation, work }, { status: 201 });
    }),
  ],

  events: {
    async "turn.started"(_event, ctx) {
      const workId = ctx.channel.continuation?.token;
      if (workId === undefined) return;
      await bindSession(ctx.session.id, workId);
      await recordProgress(workId, (current) =>
        current.task.status === "running" &&
        current.checkpoint.execution?.conversation_id === ctx.session.id
          ? null
          : {
              execution: { adapter: "eve", conversation_id: ctx.session.id },
              status: "running",
              summary: `Running in eve session ${ctx.session.id}.`,
            },
      );
    },

    async "call.settled"(event, ctx) {
      const workId = ctx.channel.continuation?.token;
      if (workId === undefined) return;
      const result = toolResultFrom(call(ctx.view, event.data.callId), appportInvoke);
      if (result === undefined) return;
      const link = await readCallLink(workId, result.callId);
      if (link === null || link.operation_id === null) return;
      const operation = await readOperation(String(link.operation_id));
      if (operation === null || operation.work_id !== workId) return;
      if (operation.state !== "succeeded" && operation.state !== "failed") return;
      const outcome =
        operation.state === "succeeded"
          ? "succeeded"
          : `was rejected (${operation.outcome?.error?.code ?? "unknown"})`;
      await recordProgress(workId, (current) => {
        const evidence = citeNew(current.checkpoint, [operation.operation_id]);
        if (evidence.length === 0) return null;
        return {
          evidence,
          status: "running",
          summary: `AppPort ${operation.capability} ${outcome}.`,
        };
      });
    },

    async "interaction.opened"(event, ctx) {
      const workId = ctx.channel.continuation?.token;
      if (workId === undefined) return;
      await recordQuestion(workId, ctx.session.id, event.data);
      await recordProgress(workId, (current) =>
        current.task.status === "blocked" && current.checkpoint.decisions.at(-1) === WAITING
          ? null
          : {
              decisions: [WAITING],
              status: "blocked",
              summary: `Waiting for the requester: ${event.data.request.prompt.slice(0, 500)}`,
            },
      );
    },

    async "interaction.settled"(event, ctx) {
      const workId = ctx.channel.continuation?.token;
      if (workId === undefined) return;
      await settleQuestion(workId, event.data.interactionId, event.data.outcome);
      if ((await openQuestions(workId)).length > 0) return;
      await recordProgress(workId, (current) =>
        current.task.status !== "blocked" || current.checkpoint.decisions.at(-1) !== WAITING
          ? null
          : {
              decisions: [`answered: ${event.data.interactionId} ${event.data.outcome}`],
              status: "running",
              summary: `Resumed after the requester's answer (${event.data.outcome}).`,
            },
      );
    },

    async "turn.settled"(event, ctx) {
      const workId = ctx.channel.continuation?.token;
      if (workId === undefined) return;
      const outcome = await decideOutcome(
        workId,
        event.data.outcome,
        invokeCallsOf(ctx.view),
        replyOf(ctx.view, event.data.turnId),
        (await readCancellation(workId)) !== null,
      );
      const submission = await readSubmission(workId);
      await fault("checkpoint.final", { objective: submission?.objective ?? "", workId });
      await recordProgress(workId, (current) => ({
        decisions: [outcome.decision],
        evidence: citeNew(current.checkpoint, outcome.evidence),
        status: outcome.status,
        summary: outcome.summary,
      }));
    },
  },
});
