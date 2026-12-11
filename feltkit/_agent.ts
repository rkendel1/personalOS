/**
 * The connected agent's durable work channel (an eve AppPort agent: `POST /work`, `GET /work/{workId}`,
 * answers, cancel, and the authority's own submission lookup), called by Anywhere Aide as the identity
 * authority, for one person at a time (feltkit/anywhere.ts).
 *
 *   who      Every request carries its own identity token, signed here for that request and that person:
 *            ES256, issuer PERSONALOS_AGENT_IDENTITY_ISSUER (default "personalos"), audience
 *            `appport-agent-identity`, `sub` the person, `azp` the asserting party ("surfaces"), valid for
 *            five minutes. The agent takes the person only from that verified token; no body field or
 *            path can name another, and it refuses one that disagrees.
 *   key      PERSONALOS_AGENT_IDENTITY_KEY: the P-256 private key (PKCS#8 PEM). The agent holds only the
 *            public key (APPPORT_AGENT_IDENTITY_PUBLIC_KEY). The key and every token stay in this module:
 *            they are never stored, logged, recorded or returned, and errors never carry them.
 *   errors   Shaped as FeltKit's integration errors, so the caller reads one vocabulary: UPSTREAM_REJECTED
 *            (the agent refused, with its status), UNAVAILABLE (nothing reached it, or a read failed),
 *            OUTCOME_UNKNOWN (a change was sent and no definite answer came back), CONFIGURATION.
 *
 * FeltKit's integration credentials are one static secret per integration, which cannot name a person,
 * so the token is signed here rather than held in credential custody.
 */
import { createPrivateKey, randomUUID, sign, type KeyObject } from "node:crypto";

export const IDENTITY_AUDIENCE = "appport-agent-identity";
/** The party inside Anywhere Aide that asserts the person: connected surfaces. */
export const ASSERTING_PARTY = "surfaces";
export const IDENTITY_TOKEN_SECONDS = 300;
const TIMEOUT_MS = 15_000;
const PERSON = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,99}$/u;
const WORK_ID = /^work_[a-f0-9]{8,64}$/u;

const issuer = () => process.env.PERSONALOS_AGENT_IDENTITY_ISSUER || "personalos";

let cached: { pem: string; key: KeyObject } | undefined;
function signingKey(): KeyObject {
  const pem = (process.env.PERSONALOS_AGENT_IDENTITY_KEY ?? "").replace(/\\n/gu, "\n").trim();
  if (!pem) throw failure("CONFIGURATION", "The connected agent is not configured: set PERSONALOS_AGENT_IDENTITY_KEY.");
  if (cached?.pem !== pem) {
    let key: KeyObject;
    try {
      key = createPrivateKey(pem);
    } catch {
      throw failure("CONFIGURATION", "PERSONALOS_AGENT_IDENTITY_KEY is not a private key (PKCS#8 PEM).");
    }
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1")
      throw failure("CONFIGURATION", "PERSONALOS_AGENT_IDENTITY_KEY must be a P-256 (ES256) key.");
    cached = { pem, key };
  }
  return cached.key;
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** One short-lived identity token asserting `person`, for one request. Never stored or logged. */
export function identityToken(person: string, now = Date.now()): string {
  if (!PERSON.test(person)) throw failure("INVALID_ARGUMENT", "Not a person the agent can be told about.");
  const iat = Math.floor(now / 1000);
  const signingInput = `${b64({ alg: "ES256", typ: "JWT" })}.${b64({
    iss: issuer(),
    aud: IDENTITY_AUDIENCE,
    sub: person,
    azp: ASSERTING_PARTY,
    iat,
    exp: iat + IDENTITY_TOKEN_SECONDS,
    jti: randomUUID(),
  })}`;
  const signature = sign("sha256", Buffer.from(signingInput), { key: signingKey(), dsaEncoding: "ieee-p1363" });
  return `${signingInput}.${signature.toString("base64url")}`;
}

function failure(code: string, message: string, status?: number): Error {
  return Object.assign(new Error(message), { code, ...(status !== undefined ? { details: { status } } : {}) });
}

type Call = { method: "GET" | "POST"; path: string; body?: unknown; idempotencyKey?: string; consequential: boolean };

async function call(person: string, op: Call): Promise<unknown> {
  const base = process.env.PERSONALOS_AGENT_URL;
  if (!base) throw failure("CONFIGURATION", "The connected agent is not configured: set PERSONALOS_AGENT_URL.");
  const url = new URL(op.path.replace(/^\//u, ""), base.replace(/\/?$/u, "/"));
  const headers: Record<string, string> = { accept: "application/json", authorization: `Bearer ${identityToken(person)}` };
  if (op.body !== undefined) headers["content-type"] = "application/json";
  if (op.idempotencyKey) headers["idempotency-key"] = op.idempotencyKey;
  let response: Response;
  try {
    response = await fetch(url, {
      method: op.method, headers, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(op.body !== undefined ? { body: JSON.stringify(op.body) } : {}),
    });
  } catch (error) {
    const reason = (error as Error)?.name === "TimeoutError" ? `timed out after ${TIMEOUT_MS} ms` : "the connection failed";
    // Whether a sent change took effect is unknown unless the agent could not be reached at all.
    const unreachable = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(String((error as { cause?: { code?: unknown } })?.cause?.code ?? ""));
    throw op.consequential && !unreachable
      ? failure("OUTCOME_UNKNOWN", `The request was sent but no answer came back (${reason}); it may have taken effect.`)
      : failure("UNAVAILABLE", `The connected agent could not be reached (${reason}).`);
  }
  const text = await response.text().catch(() => "");
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = undefined;
  }
  const status = response.status;
  if (status >= 200 && status < 300) {
    if (parsed === undefined) throw failure(op.consequential ? "OUTCOME_UNKNOWN" : "UNAVAILABLE", `The agent answered ${status} with a body that is not JSON.`, status);
    return parsed;
  }
  const detail = (parsed && typeof parsed === "object" ? JSON.stringify(parsed) : text).slice(0, 200);
  if (op.consequential && (status === 408 || status >= 500)) throw failure("OUTCOME_UNKNOWN", `The agent answered ${status} (${detail}); it may have taken effect.`, status);
  if (status >= 500 || status === 408) throw failure("UNAVAILABLE", `The agent answered ${status}: ${detail}`, status);
  throw failure("UPSTREAM_REJECTED", `The agent refused the request (${status}): ${detail}`, status);
}

const workPath = (workId: string, rest = "") => {
  if (!WORK_ID.test(workId)) throw failure("INVALID_ARGUMENT", "Not a work id.");
  return `/work/${workId}${rest}`;
};

/** Hand the agent one request for `person`. The same key is the same work (the agent answers it again). */
export const submitWork = (person: string, work: { objective: string; readOnly: boolean; surface: Record<string, string>; key: string }) =>
  call(person, { method: "POST", path: "/work", body: { objective: work.objective, readOnly: work.readOnly, surface: work.surface }, idempotencyKey: work.key, consequential: true });

/** The work the agent accepted from Anywhere Aide for `person` under `key` (404 if none). */
export const lookupWork = (person: string, key: string) =>
  call(person, { method: "GET", path: `/submissions/${encodeURIComponent(person)}/${encodeURIComponent(key)}`, consequential: false });

/** The agent's own record of one piece of `person`'s work. */
export const readWork = (person: string, workId: string) => call(person, { method: "GET", path: workPath(workId), consequential: false });

/** `person`'s answers to what the work asks; it resumes the work that asked (409 if it no longer waits on it). */
export const answerWork = (person: string, workId: string, answers: Array<{ interactionId: string; optionId?: string; text?: string }>) =>
  call(person, { method: "POST", path: workPath(workId, "/answers"), body: { answers }, consequential: true });

/** Stop `person`'s work (409 if it already finished). */
export const cancelWork = (person: string, workId: string) => call(person, { method: "POST", path: workPath(workId, "/cancel"), consequential: true });
