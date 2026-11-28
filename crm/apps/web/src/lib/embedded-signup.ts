/**
 * Meta Embedded Signup in the browser, for linking a consultant's WhatsApp Business app number
 * (ADR 0034). Follows Meta's "Embedded Signup implementation" page (read 2026-11-28): load the
 * Facebook JS SDK, call FB.login with the configuration id, and listen for the
 * `WA_EMBEDDED_SIGNUP` message that carries the WhatsApp account and phone number ids. The code
 * from FB.login lives about 30 seconds, so it goes straight to the API.
 */

interface FbLoginResponse {
  authResponse?: { code?: string } | null;
  status?: string;
}

interface FbSdk {
  init(o: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, o: Record<string, unknown>): void;
}

declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

export interface SignupResult {
  code: string;
  wabaId: string;
  phoneNumberId: string;
}

export class SignupError extends Error {
  constructor(
    readonly reason: 'cancelled' | 'not_business_app' | 'sdk' | 'incomplete',
    detail?: string,
  ) {
    super(detail ?? reason);
  }
}

const SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';
let loading: Promise<FbSdk> | null = null;

function loadSdk(appId: string, version: string): Promise<FbSdk> {
  if (loading) return loading;
  loading = new Promise<FbSdk>((resolve, reject) => {
    const ready = () => {
      const fb = window.FB;
      if (!fb) {
        reject(new SignupError('sdk'));
        return;
      }
      fb.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(fb);
    };
    if (window.FB) {
      ready();
      return;
    }
    window.fbAsyncInit = ready;
    const s = document.createElement('script');
    s.src = SDK_URL;
    s.async = true;
    s.defer = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => {
      loading = null;
      reject(new SignupError('sdk', 'Could not load the Facebook sign-in.'));
    };
    document.body.appendChild(s);
  });
  return loading;
}

interface SignupMessage {
  type?: string;
  event?: string;
  data?: { phone_number_id?: string; waba_id?: string; error_message?: string };
}

function isFacebook(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === 'facebook.com' || host.endsWith('.facebook.com');
  } catch {
    return false;
  }
}

/** Opens Meta's popup; resolves once the consultant finished and FB.login returned the code. */
export async function runEmbeddedSignup(o: {
  appId: string;
  configId: string;
  graphVersion: string;
}): Promise<SignupResult> {
  const fb = await loadSdk(o.appId, o.graphVersion);
  return new Promise<SignupResult>((resolve, reject) => {
    let ids: { wabaId?: string; phoneNumberId?: string; event?: string } = {};
    let code: string | null = null;
    let settled = false;
    const finish = (r: SignupResult | SignupError) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      if (r instanceof SignupError) reject(r);
      else resolve(r);
    };
    const tryFinish = () => {
      if (!code || !ids.event) return;
      if (ids.event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        finish(new SignupError('not_business_app'));
        return;
      }
      if (!ids.wabaId || !ids.phoneNumberId) {
        finish(new SignupError('incomplete'));
        return;
      }
      finish({ code, wabaId: ids.wabaId, phoneNumberId: ids.phoneNumberId });
    };
    function onMessage(e: MessageEvent) {
      if (!isFacebook(e.origin) || typeof e.data !== 'string') return;
      let msg: SignupMessage;
      try {
        msg = JSON.parse(e.data) as SignupMessage;
      } catch {
        return;
      }
      if (msg.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (msg.event === 'CANCEL' || msg.event === 'ERROR') {
        finish(new SignupError('cancelled', msg.data?.error_message));
        return;
      }
      ids = {
        event: msg.event,
        ...(msg.data?.waba_id ? { wabaId: msg.data.waba_id } : {}),
        ...(msg.data?.phone_number_id ? { phoneNumberId: msg.data.phone_number_id } : {}),
      };
      tryFinish();
    }
    window.addEventListener('message', onMessage);
    fb.login(
      (r) => {
        const c = r.authResponse?.code;
        if (!c) {
          finish(new SignupError('cancelled'));
          return;
        }
        code = c;
        // The message usually arrives first; give it a moment if not.
        if (!ids.event)
          setTimeout(() => {
            if (!ids.event) finish(new SignupError('incomplete'));
          }, 3000);
        tryFinish();
      },
      {
        config_id: o.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: {
          setup: {},
          // Show the "connect your existing WhatsApp Business app" path (coexistence).
          featureType: 'whatsapp_business_app_onboarding',
          sessionInfoVersion: '3',
        },
      },
    );
  });
}
