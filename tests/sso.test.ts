/**
 * Single sign-on (feltkit/_sso.ts), end to end, with no external provider: a minimal OpenID Connect issuer runs on
 * 127.0.0.1 (discovery, authorize, token with PKCE and the client secret, user info). The app is configured exactly as
 * a deployment is, from the environment before it loads, and served by FeltKit's real HTTP server.
 *
 * It proves: SSO configured is the only way in (no password sign-in or sign-up); the first sign-in makes the person's
 * account and the next one finds the same account; an address the issuer does not mark verified is refused; a browser
 * that asks for a cookie gets its session as a cookie, never in the address; and half a configuration is refused.
 * The client secret is a fixed value for this throwaway local issuer, not a credential.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createHash } from "node:crypto";
import { createTestApp } from "@feltdb/feltkit/testing";
import { startServer } from "@feltdb/feltkit/server";
import { SSO_PROVIDER_ID, singleSignOn } from "../feltkit/_sso.js";

const TEST_CLIENT_SECRET = "local-test-issuer-secret";
const CLIENT_ID = "sso-test-client";
type User = { sub: string; email: string; email_verified: boolean; name?: string };

const read = (req: IncomingMessage) => new Promise<string>((done) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => done(data));
});

async function startIssuer() {
  const codes = new Map<string, { challenge: string; redirect: string; user: User; used: boolean }>();
  const tokens = new Map<string, User>();
  let base = "";
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url!, base);
    const json = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, userinfo_endpoint: `${base}/userinfo`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
    }
    if (url.pathname === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await read(req));
      const code = codes.get(form.get("code") ?? "");
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!code || code.used || code.challenge !== challenge || form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== TEST_CLIENT_SECRET || form.get("redirect_uri") !== code.redirect) return json(400, { error: "invalid_grant" });
      code.used = true;
      const access = `at_${tokens.size + 1}`;
      tokens.set(access, code.user);
      return json(200, { access_token: access, token_type: "Bearer", expires_in: 300 });
    }
    if (url.pathname === "/userinfo") {
      const user = tokens.get(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
      return user ? json(200, user) : json(401, { error: "invalid_token" });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const consent = (authorize: URL, user: User) => {
    const code = `code_${codes.size + 1}`;
    codes.set(code, { challenge: authorize.searchParams.get("code_challenge")!, redirect: authorize.searchParams.get("redirect_uri")!, user, used: false });
    return { code, state: authorize.searchParams.get("state")! };
  };
  return { base, consent, close: () => new Promise<void>((done) => server.close(() => done())) };
}

let idp: Awaited<ReturnType<typeof startIssuer>>;
let t: Awaited<ReturnType<typeof createTestApp>>;
let server: Awaited<ReturnType<typeof startServer>>;
const ENV_NAMES = ["SSO_ISSUER", "SSO_CLIENT_ID", "SSO_NAME", "FELTKIT_CREDENTIAL_SSO_CLIENT_SECRET"] as const;
const saved: Record<string, string | undefined> = {};

before(async () => {
  idp = await startIssuer();
  for (const n of ENV_NAMES) saved[n] = process.env[n];
  process.env.SSO_ISSUER = idp.base;
  process.env.SSO_CLIENT_ID = CLIENT_ID;
  process.env.SSO_NAME = "Google";
  process.env.FELTKIT_CREDENTIAL_SSO_CLIENT_SECRET = TEST_CLIENT_SECRET;
  t = await createTestApp();
  server = await startServer({ runtime: t.runtime, projectDir: process.cwd(), host: "127.0.0.1", port: 0, dashboard: { enabled: false, adminToken: "", dir: null } } as any);
});

after(async () => {
  await server?.close();
  await t?.close();
  await idp?.close();
  for (const n of ENV_NAMES) (saved[n] === undefined ? delete process.env[n] : (process.env[n] = saved[n]));
});

/** What a browser does: start, the issuer signs in `who`, then the callback with the state cookie. */
async function signIn(who: User, mode: "token" | "cookie" = "token") {
  const start = await fetch(`${server.url}/api/auth/providers/${SSO_PROVIDER_ID}/start?return=/${mode === "cookie" ? "&session=cookie" : ""}`, { redirect: "manual" });
  assert.equal(start.status, 302);
  await start.arrayBuffer();
  const authorize = new URL(start.headers.get("location")!);
  assert.equal(authorize.origin + authorize.pathname, `${idp.base}/authorize`, "sent to the configured issuer");
  assert.equal(authorize.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(authorize.searchParams.get("redirect_uri"), `${server.url}/api/auth/providers/sso/callback`);
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  const { code, state } = idp.consent(authorize, who);
  const callback = new URL(`${server.url}/api/auth/providers/sso/callback`);
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", state);
  const back = await fetch(callback, { redirect: "manual", headers: { cookie } });
  assert.equal(back.status, 302);
  await back.arrayBuffer();
  const location = back.headers.get("location")!;
  const fragment = new URLSearchParams(new URL(location).hash.slice(1));
  return { location, setCookie: back.headers.get("set-cookie") ?? "", token: fragment.get("feltkit-session"), error: fragment.get("feltkit-error") };
}

const session = async (token?: string) => (await (await fetch(`${server.url}/api/session`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })).json()) as any;

test("configuration: none is off, half is refused, both make the one provider", () => {
  assert.equal(singleSignOn({}), null);
  assert.throws(() => singleSignOn({ SSO_ISSUER: "https://accounts.google.com" }), /both SSO_ISSUER and SSO_CLIENT_ID/);
  assert.throws(() => singleSignOn({ SSO_CLIENT_ID: "x" }), /both SSO_ISSUER and SSO_CLIENT_ID/);
  assert.deepEqual(singleSignOn({ SSO_ISSUER: "https://accounts.google.com/", SSO_CLIENT_ID: " id " }), {
    providers: { oidc: [{ id: "sso", name: "Single sign-on", issuer: "https://accounts.google.com", clientId: "id" }] },
  });
});

test("with single sign-on, the provider is the only way in: no password sign-in, no sign-up", async () => {
  const info = await session();
  assert.equal(info.accounts.password, false);
  assert.equal(info.accounts.magicLink, false);
  assert.deepEqual(info.accounts.providers, [{ id: "sso", name: "Google" }]);
  for (const path of ["/api/auth/signup", "/api/auth/signin"]) {
    const res = await fetch(`${server.url}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "pat@example.test", password: "a-long-enough-password" }) });
    assert.equal(res.status, 404, `${path} is closed`);
  }
});

test("the first sign-in makes the account; the next finds the same one", async () => {
  const pat = { sub: "pat-1", email: "pat@example.test", email_verified: true, name: "Pat Example" };
  const first = await signIn(pat);
  assert.equal(first.error, null);
  assert.ok(first.token);
  const one = await session(first.token!);
  assert.equal(one.principal.displayName, "Pat Example");
  const second = await signIn(pat);
  const two = await session(second.token!);
  assert.equal(two.principal.id, one.principal.id, "same person, same account");
});

test("an address the provider does not mark verified is refused", async () => {
  const result = await signIn({ sub: "eve-1", email: "eve@example.test", email_verified: false });
  assert.equal(result.token, null);
  assert.ok(result.error);
});

test("a browser that asks for a cookie gets one, and nothing secret is in the address", async () => {
  const result = await signIn({ sub: "sam-1", email: "sam@example.test", email_verified: true }, "cookie");
  assert.equal(result.token, null);
  assert.match(result.location, /#feltkit-signed-in=1$/);
  assert.match(result.setCookie, /HttpOnly/i);
});
