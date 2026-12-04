/** A platform said no, or could not be reached. The message is safe to show to staff. */
export class SocialApiError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    /** The token no longer works: the account must be connected again. */
    readonly authExpired = false,
  ) {
    super(message);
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
    throw new SocialApiError(`Could not reach ${who}: ${String(e)}`);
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
    const reason = errorText(parsed) || (typeof parsed === 'string' ? parsed.slice(0, 200) : '');
    const metaCode =
      parsed && typeof parsed === 'object'
        ? (parsed as { error?: { code?: unknown } }).error?.code
        : undefined;
    throw new SocialApiError(
      `${who} answered ${String(res.status)}${reason ? `: ${reason.slice(0, 300)}` : ''}`,
      res.status,
      res.status === 401 || metaCode === 190,
    );
  }
  return { data: parsed as T, headers: res.headers, status: res.status };
}
