import type { ProblemDetails } from '@flydesk/shared';

/** An RFC 9457 problem returned by the API. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: ProblemDetails,
  ) {
    super(problem.detail ?? problem.title);
  }

  is(kind: string): boolean {
    return this.problem.type.endsWith(`/${kind}`);
  }

  fieldErrors(): Record<string, string> {
    return Object.fromEntries((this.problem.errors ?? []).map((e) => [e.path, e.message]));
  }
}

type Audience = 'staff' | 'portal';

const REFRESH_PATH: Record<Audience, string> = {
  staff: '/api/v1/auth/refresh',
  portal: '/api/v1/portal/auth/refresh',
};

const refreshing: Partial<Record<Audience, Promise<boolean>>> = {};

/** One refresh at a time per audience; concurrent 401s share it. */
export function refresh(audience: Audience): Promise<boolean> {
  refreshing[audience] ??= fetch(REFRESH_PATH[audience], {
    method: 'POST',
    credentials: 'same-origin',
  })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      refreshing[audience] = undefined;
    });
  return refreshing[audience];
}

export async function toError(res: Response): Promise<ApiError> {
  let problem: ProblemDetails;
  try {
    problem = (await res.json()) as ProblemDetails;
  } catch {
    problem = {
      type: 'about:blank',
      title: res.status >= 500 ? 'The server is not responding' : res.statusText,
      status: res.status,
      requestId: res.headers.get('x-request-id') ?? 'unknown',
    };
  }
  return new ApiError(res.status, problem);
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  audience?: Audience;
  /** Skip the automatic refresh-and-retry on 401 (used by sign-in screens). */
  noRefresh?: boolean;
}

/** Same-origin call to /api/v1. Cookies carry the session; a 401 triggers one silent refresh. */
export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const audience = opts.audience ?? 'staff';
  const send = (): Promise<Response> =>
    fetch(`/api/v1${path}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      credentials: 'same-origin',
      headers: opts.body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: opts.body === undefined ? null : JSON.stringify(opts.body),
    });
  let res = await send();
  if (res.status === 401 && !opts.noRefresh && (await refresh(audience))) res = await send();
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** An upload that sends nothing for this long has stalled. */
const UPLOAD_STALL_MS = 60_000;
/** Longest wait for the server after the last byte: scanning and converting a long video. */
const UPLOAD_ANSWER_MS = 10 * 60_000;

/**
 * Multipart upload with progress (fetch cannot report upload progress). Same session handling as
 * `api`: a 401 triggers one silent refresh and a retry.
 */
export async function upload<T>(
  path: string,
  form: FormData,
  onProgress?: (fraction: number) => void,
  audience: Audience = 'staff',
  /** The whole file arrived; the server is now checking and converting it. */
  onUploaded?: () => void,
): Promise<T> {
  const send = () =>
    new Promise<Response>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      // Every upload ends: with an answer, an error, or this limit once nothing moves any more.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wait = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          xhr.abort();
        }, ms);
      };
      wait(UPLOAD_STALL_MS);
      xhr.open('POST', `/api/v1${path}`);
      xhr.withCredentials = true;
      xhr.responseType = 'text';
      xhr.upload.onprogress = (e) => {
        wait(UPLOAD_STALL_MS);
        if (e.lengthComputable) onProgress?.(e.loaded / e.total);
      };
      xhr.upload.onload = () => {
        wait(UPLOAD_ANSWER_MS);
        onUploaded?.();
      };
      xhr.onload = () => {
        clearTimeout(timer);
        const headers = new Headers();
        const type = xhr.getResponseHeader('content-type');
        if (type) headers.set('content-type', type);
        resolve(
          new Response(xhr.status === 204 ? null : xhr.responseText, {
            status: xhr.status,
            headers,
          }),
        );
      };
      xhr.onerror = () => {
        clearTimeout(timer);
        reject(new TypeError('Network error'));
      };
      xhr.onabort = () => {
        clearTimeout(timer);
        reject(
          new ApiError(504, {
            type: 'about:blank',
            title: 'The upload did not finish. Check the connection and try again.',
            status: 504,
            requestId: 'unknown',
          }),
        );
      };
      xhr.send(form);
    });
  let res = await send();
  if (res.status === 401 && (await refresh(audience))) res = await send();
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}
