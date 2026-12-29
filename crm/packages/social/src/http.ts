/** Meta's error fields (Graph API "Handling Errors"): code, error_subcode, type, fbtrace_id. */
export interface MetaErrorInfo {
  code: number | null;
  subcode: number | null;
  type: string | null;
  fbtraceId: string | null;
}

/** A platform said no, or could not be reached. The message is safe to show to staff. */
export class SocialApiError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    /** The token no longer works: the account must be connected again. */
    readonly authExpired = false,
    /** Meta's code and subcode when Meta answered with an error. */
    readonly meta: MetaErrorInfo | null = null,
    /** The platform's parsed error body, for callers that need more than the message. */
    readonly body: unknown = null,
  ) {
    super(message);
  }

  /** The platform is not ready yet (a file still being processed): the same call works later. */
  transient = false;

  static notReady(message: string): SocialApiError {
    const e = new SocialApiError(message);
    e.transient = true;
    return e;
  }
}

export type Fetch = typeof fetch;

const TIMEOUT = 30_000;

/** Pulls a readable reason out of the error bodies the platforms send. */
export function errorText(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as Record<string, unknown>;
  const err = b.error;
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e.message === 'string') return e.message;
  }
  if (typeof err === 'string') {
    return typeof b.error_description === 'string' ? `${err}: ${b.error_description}` : err;
  }
  if (typeof b.message === 'string') return b.message;
  if (typeof b.detail === 'string') return b.detail;
  if (typeof b.title === 'string') return b.title;
  if (Array.isArray(b.errors) && b.errors.length) {
    const first = b.errors[0] as Record<string, unknown>;
    if (typeof first.message === 'string') return first.message;
    if (typeof first.detail === 'string') return first.detail;
  }
  return '';
}

/**
 * What a Meta error code means for the person connecting a Page, from Meta's Graph API error
 * reference (Handling Errors, Access Token errors). Null when there is nothing to add.
 */
export function metaHint(code: number | null, subcode: number | null): string | null {
  if (code === null) return null;
  if (code === 190) {
    if (subcode === 463) return 'The access token has expired. Create a new Page access token.';
    if (subcode === 460)
      return 'The token stopped working because the password of the person who made it changed.';
    if (subcode === 458 || subcode === 459)
      return 'The person who made the token removed the app or must log in to Facebook again.';
    if (subcode === 464) return 'The Facebook user behind the token is not confirmed.';
    if (subcode === 467) return 'The access token is no longer valid. Create a new one.';
    return 'The access token is not valid: check it was copied whole, or create a new one.';
  }
  if (code === 210)
    return 'This call needs a Page access token. The token pasted is a User or System User token: get the Page access token for this Page instead.';
  if (code === 10 || (code >= 200 && code <= 299))
    return 'The token is missing a permission for this call, the app has no Advanced Access for it, or the person who made the token has no task on this Page that allows it.';
  if (code === 3) return 'The Meta app is not allowed this capability.';
  if (code === 100)
    return 'Meta does not accept a parameter: check the Page id, or that the token can see this Page.';
  if (code === 803) return 'The Page or object id does not exist, or the token cannot see it.';
  if (code === 368) return 'Meta has temporarily blocked this action for policy reasons.';
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80001)
    return 'Meta rate limit reached. Wait a while and try again.';
  if (code === 2 || code === 1) return 'A temporary problem at Meta. Try again shortly.';
  return null;
}

/** Fields Meta puts in its error body, or nulls. */
export function metaErrorInfo(body: unknown): MetaErrorInfo | null {
  if (!body || typeof body !== 'object') return null;
  const err = (body as { error?: unknown }).error;
  if (!err || typeof err !== 'object') return null;
  const e = err as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const info = {
    code: num(e.code),
    subcode: num(e.error_subcode),
    type: str(e.type),
    fbtraceId: str(e.fbtrace_id),
  };
  return info.code === null && info.subcode === null && info.type === null ? null : info;
}

/**
 * Removes access tokens from text that may be shown or stored: the Bearer value of the call and
 * any token-looking query parameter. Tokens are never logged or returned to the browser.
 */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join('[token]');
  return out
    .replace(
      /((?:access_token|input_token|client_secret|refresh_token|fb_exchange_token)=)[^&\s"']+/gi,
      '$1[token]',
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, '$1[token]');
}

function bearerOf(headers: Record<string, string>): string[] {
  const v = headers.Authorization ?? headers.authorization;
  const m = v ? /^(?:Bearer|OAuth)\s+(.+)$/i.exec(v) : null;
  return m?.[1] ? [m[1]] : [];
}

export interface Call {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  /** JSON body (sent as application/json). */
  json?: unknown;
  /** Form or multipart body, sent as is. */
  body?: RequestInit['body'];
  timeoutMs?: number;
}

export interface Answer<T> {
  data: T;
  headers: Headers;
  status: number;
}

/**
 * One HTTP call to a platform. Throws SocialApiError with the platform's own reason; 401 (and
 * Meta's code 190) mark the token as expired.
 */
export async function call<T>(
  fetcher: Fetch,
  who: string,
  url: string,
  opts: Call = {},
): Promise<Answer<T>> {
  const headers: Record<string, string> = { ...opts.headers };
  let body: RequestInit['body'] = opts.body;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  let res: Response;
  try {
    res = await fetcher(url, {
      method: opts.method ?? (body === undefined ? 'GET' : 'POST'),
      headers,
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT),
    });
  } catch (e) {
    throw new SocialApiError(
      redactSecrets(`Could not reach ${who}: ${String(e)}`, bearerOf(headers)),
    );
  }
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const reason = redactSecrets(
      errorText(parsed) || (typeof parsed === 'string' ? parsed.slice(0, 200) : ''),
      bearerOf(headers),
    );
    const meta = metaErrorInfo(parsed);
    const code = meta?.code ?? null;
    const hint = metaHint(code, meta?.subcode ?? null);
    const tag =
      code !== null
        ? ` (code ${String(code)}${meta?.subcode ? `, subcode ${String(meta.subcode)}` : ''})`
        : '';
    throw new SocialApiError(
      `${who} answered ${String(res.status)}${tag}${reason ? `: ${reason.slice(0, 300)}` : ''}${hint ? ` ${hint}` : ''}`,
      res.status,
      res.status === 401 || code === 190,
      meta,
      parsed,
    );
  }
  return { data: parsed as T, headers: res.headers, status: res.status };
}
