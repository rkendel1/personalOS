/**
 * Single sign-on in the browser: when the app's only way in is one provider (feltkit/_sso.ts: SSO configured, so no
 * password and no e-mailed link), a signed-out page goes straight to it instead of showing a button first. Someone
 * already signed in at the provider comes back signed in, with nothing to click.
 *
 * Never a loop: at most one automatic start a minute in this tab; none after a failed sign-in (the page shows the
 * error and the button); and none after the person signs out in this tab, until they press the button themselves,
 * so signing out sticks. Nothing is stored but those two markers, in this tab's sessionStorage.
 */
import { useEffect, useRef } from "react";

const STARTED = "sso.auto-started";
const SIGNED_OUT = "sso.signed-out";

export interface SignInSettings {
  password?: boolean;
  magicLink?: boolean;
  providers?: Array<{ id: string; name: string }>;
}

/** The one provider that is the only way in, or null. */
export function onlyProvider(settings: SignInSettings | null | undefined): { id: string; name: string } | null {
  if (!settings || settings.password !== false || settings.magicLink) return null;
  return settings.providers?.length === 1 ? settings.providers[0] : null;
}

export function useSingleSignOn(input: { ready: boolean; signedIn: boolean; settings: SignInSettings | null | undefined; failed?: boolean; start(provider: string): void }) {
  const wasSignedIn = useRef(false);
  const provider = onlyProvider(input.settings);
  useEffect(() => {
    if (!input.ready) return;
    try {
      if (input.signedIn) {
        wasSignedIn.current = true;
        sessionStorage.removeItem(SIGNED_OUT);
        return;
      }
      // Signed in a moment ago in this page, and now not: the person signed out. Leave them signed out.
      if (wasSignedIn.current) {
        wasSignedIn.current = false;
        sessionStorage.setItem(SIGNED_OUT, "1");
        return;
      }
      if (!provider || input.failed || /feltkit-error=/.test(location.hash) || sessionStorage.getItem(SIGNED_OUT)) return;
      if (Date.now() - Number(sessionStorage.getItem(STARTED) ?? 0) < 60_000) return;
      sessionStorage.setItem(STARTED, String(Date.now()));
    } catch {
      return; // no sessionStorage: no automatic start (the button still works)
    }
    input.start(provider.id);
  }, [input.ready, input.signedIn, provider?.id, input.failed]);
}

/** The person pressed the button: an explicit start clears the signed-out marker. */
export function startSingleSignOn(start: (provider: string) => void, provider: string) {
  try {
    sessionStorage.removeItem(SIGNED_OUT);
  } catch {
    /* nothing stored: nothing to clear */
  }
  start(provider);
}
