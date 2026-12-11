/**
 * Single sign-on: people sign in through the organization's identity provider (OpenID Connect), configured by the
 * deployment, never in code. On the Boundry deployment it is Google Workspace (deploy/hetzner in boundry-workplace).
 *
 *   SSO_ISSUER     the provider's issuer, e.g. https://accounts.google.com
 *   SSO_CLIENT_ID  the OAuth client id
 *   SSO_NAME       the button's label (default "Single sign-on")
 *   secret         FeltKit credential `sso-client-secret` (FELTKIT_CREDENTIAL_SSO_CLIENT_SECRET)
 *
 * Provider id `sso`, so its callback is <FELTKIT_PUBLIC_URL>/api/auth/providers/sso/callback.
 *
 * With SSO configured it is the only way in: password sign-in and sign-up are off (auth.accounts.password: false).
 * FeltKit does the rest (discovery, authorization code with PKCE, a signed state cookie, the token exchange, the user
 * info). It accepts only an address the provider marks verified, and the first sign-in makes the person's account
 * here, linked to the provider's subject (never matched by address). Without SSO, accounts work as before. Half a
 * configuration is a mistake, not "off": the app refuses to start.
 */
export const SSO_PROVIDER_ID = "sso";

export interface SingleSignOn {
  providers: { oidc: Array<{ id: string; name: string; issuer: string; clientId: string }> };
}

/** The deployment's single sign-on, or null when it has none. */
export function singleSignOn(env: Record<string, string | undefined> = process.env): SingleSignOn | null {
  const issuer = env.SSO_ISSUER?.trim();
  const clientId = env.SSO_CLIENT_ID?.trim();
  if (!issuer && !clientId) return null;
  if (!issuer || !clientId) throw new Error("Single sign-on needs both SSO_ISSUER and SSO_CLIENT_ID (or neither).");
  const name = env.SSO_NAME?.trim().slice(0, 60) || "Single sign-on";
  return { providers: { oidc: [{ id: SSO_PROVIDER_ID, name, issuer: issuer.replace(/\/+$/, ""), clientId }] } };
}
