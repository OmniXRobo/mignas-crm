import type { Fetch } from '../http.js';

/**
 * Buffer's GraphQL API (developers.buffer.com, read 2026-12-21): one endpoint, `POST
 * https://api.buffer.com` with `Authorization: Bearer <key>`; uploads go to the separate tus
 * service at `https://uploads.buffer.com`. Every query here is a fixed document with GraphQL
 * variables: nothing a person typed is ever put into the query text. The legacy REST API
 * (api.bufferapp.com/1) is not used.
 *
 * The key is only ever placed in the Authorization header. It is never logged, never part of an
 * error message, and never returned to a browser.
 */
export const BUFFER_API = 'https://api.buffer.com';
export const BUFFER_UPLOADS = 'https://uploads.buffer.com/uploads';

const TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 300_000;

/** What happened, for the request log and the usage counters. */
export type BufferOutcome =
  'ok' | 'graphql_error' | 'rate_limited' | 'unauthorized' | 'network' | 'server_error';

export interface BufferRequestRecord {
  operation: string;
  essential: boolean;
  outcome: BufferOutcome;
  httpStatus: number | null;
  durationMs: number;
  error: string | null;
}

/** One window of Buffer's RateLimit headers (IETF RateLimit fields). */
export interface BufferRateWindow {
  remaining: number | null;
  resetSeconds: number | null;
  quota: number | null;
}
export type BufferRateWindows = Partial<Record<'15m' | '24h' | '30d', BufferRateWindow>>;

export type BufferErrorKind =
  /** The key is wrong, revoked or expired. */
  | 'unauthorized'
  /** The key has no access to this organization or channel. */
  | 'forbidden'
  | 'not_found'
  /** Too many requests: wait `retryAfterSeconds`. */
  | 'rate_limited'
  /** A metered limit (scheduled posts, daily cap) was reached. */
  | 'limit_reached'
  /** Buffer refused the input (text, media, mode). Not retried. */
  | 'invalid_input'
  /** Buffer could not do it; safe to retry later. */
  | 'unexpected'
  /** No answer (timeout, connection reset): the request may or may not have been carried out. */
  | 'network';

export class BufferError extends Error {
  constructor(
    message: string,
    readonly kind: BufferErrorKind,
    readonly httpStatus: number | null = null,
    readonly retryAfterSeconds: number | null = null,
    /** `extensions.code` or the union type name Buffer answered with. */
    readonly code: string | null = null,
    /** When a metered limit resets (LimitReachedError.usageLimit). */
    readonly resetsAt: Date | null = null,
  ) {
    super(message);
  }

  /** The request may have reached Buffer: a create must be reconciled before it is retried. */
  get ambiguous(): boolean {
    return this.kind === 'network' || (this.kind === 'unexpected' && (this.httpStatus ?? 0) >= 500);
  }

  get retryable(): boolean {
    return this.kind === 'network' || this.kind === 'unexpected' || this.kind === 'rate_limited';
  }
}

/** Parses `RateLimit` and `RateLimit-Policy` (r = remaining, t = seconds to reset, q, w). */
export function parseRateLimit(rateLimit: string | null, policy: string | null): BufferRateWindows {
  const items = (raw: string | null) =>
    (raw ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((item) => {
        const [name = '', ...params] = item.split(';').map((p) => p.trim());
        const kv: Record<string, number> = {};
        for (const p of params) {
          const [k, v] = p.split('=');
          if (k && v !== undefined && /^\d+$/.test(v.trim())) kv[k.trim()] = Number(v.trim());
        }
        return { name: name.replace(/^"|"$/g, ''), kv };
      });
  const byWindow = (seconds: number | undefined, name: string): '15m' | '24h' | '30d' | null => {
    if (seconds === 900 || /15m/i.test(name)) return '15m';
    if (seconds === 86_400 || /24h|1d|day/i.test(name)) return '24h';
    if (seconds === 2_592_000 || /30d|month/i.test(name)) return '30d';
    return null;
  };
  const policies = new Map(items(policy).map((p) => [p.name, p.kv]));
  const out: BufferRateWindows = {};
  for (const it of items(rateLimit)) {
    const pol = policies.get(it.name);
    const w = byWindow(pol?.w, it.name);
    if (!w) continue;
    out[w] = {
      remaining: it.kv.r ?? null,
      resetSeconds: it.kv.t ?? null,
      quota: pol?.q ?? null,
    };
  }
  return out;
}

export interface BufferClientOptions {
  apiKey: string;
  fetch?: Fetch;
  /** Buffer's own addresses unless a test points elsewhere. */
  apiUrl?: string;
  uploadsUrl?: string;
  /** Called after every request (the usage log). */
  onRequest?: (r: BufferRequestRecord) => Promise<void> | void;
  /** Called with Buffer's reported limits whenever it sends them. */
  onLimits?: (w: BufferRateWindows) => Promise<void> | void;
}

interface GqlBody<T> {
  data?: T;
  errors?: { message?: string; extensions?: { code?: string; window?: string } }[];
}

/** Keeps anything that looks like a credential out of stored or shown messages. */
export function scrub(text: string, apiKey?: string): string {
  let out = text;
  if (apiKey && apiKey.length >= 6) out = out.split(apiKey).join('[key]');
  return out.replace(/Bearer\s+[\w\-.~+/]+=*/gi, 'Bearer [key]').slice(0, 500);
}

export interface BufferAccount {
  id: string;
  name: string | null;
  email: string | null;
  organizations: { id: string; name: string }[];
}

export interface BufferChannel {
  id: string;
  name: string;
  displayName: string | null;
  service: string;
  avatar: string | null;
  isQueuePaused: boolean;
  isDisconnected: boolean;
  isLocked: boolean;
}

export interface BufferPost {
  id: string;
  status: string | null;
  text: string | null;
  dueAt: string | null;
  sentAt: string | null;
  externalLink: string | null;
  channelId: string | null;
  createdAt: string | null;
  error: string | null;
}

export type BufferShareMode = 'shareNow' | 'customScheduled' | 'addToQueue' | 'shareNext';

export interface CreatePostInput {
  channelId: string;
  text: string;
  mode: BufferShareMode;
  /** ISO 8601 UTC, for customScheduled. */
  dueAt?: string;
  assets?: ({ image: { id: string } } | { video: { id: string } })[];
  /** Every post of an X thread, the first included (Buffer: metadata.twitter.thread). */
  thread?: string[];
  /** TikTok: the title of a photo post, and TikTok's AI-generated label (metadata.tiktok). */
  tiktok?: { title?: string; isAiGenerated?: boolean };
  /** Pinterest: the board (required by Buffer), the Pin's title and link (metadata.pinterest). */
  pinterest?: { boardServiceId: string; title?: string; url?: string };
}

const ACCOUNT_Q = `query CrmAccount {
  account { id name email organizations { id name } }
}`;

const CHANNELS_Q = `query CrmChannels($organizationId: OrganizationId!) {
  channels(input: { organizationId: $organizationId }) {
    id name displayName service avatar isQueuePaused isDisconnected isLocked
  }
}`;

const BOARDS_Q = `query CrmBoards($id: ChannelId!) {
  channel(input: { id: $id }) {
    id metadata { ... on PinterestMetadata { boards { serviceId name } } }
  }
}`;

const POST_FIELDS =
  'id status text dueAt sentAt externalLink channelId createdAt error { message }';

const CREATE_M = `mutation CrmCreatePost($input: CreatePostInput!) {
  createPost(input: $input) {
    __typename
    ... on PostActionSuccess { post { ${POST_FIELDS} } }
    ... on LimitReachedError { message usageLimit { resetsAt } }
    ... on MutationError { message }
  }
}`;

const EDIT_M = `mutation CrmEditPost($input: EditPostInput!) {
  editPost(input: $input) {
    __typename
    ... on PostActionSuccess { post { ${POST_FIELDS} } }
    ... on LimitReachedError { message usageLimit { resetsAt } }
    ... on MutationError { message }
  }
}`;

const DELETE_M = `mutation CrmDeletePost($input: DeletePostInput!) {
  deletePost(input: $input) {
    __typename
    ... on DeletePostSuccess { id }
    ... on MutationError { message }
  }
}`;

const POSTS_Q = `query CrmPosts($first: Int, $input: PostsInput!) {
  posts(first: $first, input: $input) {
    edges { node { ${POST_FIELDS} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** Buffer's limit on aliases in one document is 30; status checks use at most 25. */
export const MAX_POSTS_PER_CHECK = 25;

function postsByIdQuery(n: number): string {
  const vars = Array.from({ length: n }, (_, i) => `$id${String(i)}: PostId!`).join(', ');
  const fields = Array.from(
    { length: n },
    (_, i) => `p${String(i)}: post(input: { id: $id${String(i)} }) { ${POST_FIELDS} }`,
  ).join('\n  ');
  return `query CrmPostStatus(${vars}) {\n  ${fields}\n}`;
}

/** What the network reported for a sent post, as Buffer passes it on (needs an insights key). */
export interface BufferPostMetrics {
  id: string;
  metrics: { type: string; value: number | null }[];
  updatedAt: string | null;
}

function metricsQuery(n: number): string {
  const vars = Array.from({ length: n }, (_, i) => `$id${String(i)}: PostId!`).join(', ');
  const fields = Array.from(
    { length: n },
    (_, i) =>
      `p${String(i)}: post(input: { id: $id${String(i)} }) { id metrics { type value } metricsUpdatedAt }`,
  ).join('\n  ');
  return `query CrmPostMetrics(${vars}) {\n  ${fields}\n}`;
}

type RawPost = Omit<BufferPost, 'error'> & { error?: { message?: string } | null };
const toPost = (p: RawPost): BufferPost => ({
  id: p.id,
  status: p.status ?? null,
  text: p.text ?? null,
  dueAt: p.dueAt ?? null,
  sentAt: p.sentAt ?? null,
  externalLink: p.externalLink ?? null,
  channelId: p.channelId ?? null,
  createdAt: p.createdAt ?? null,
  error: p.error?.message ?? null,
});

interface MutationPayload {
  __typename?: string;
  post?: RawPost;
  id?: string;
  message?: string;
  usageLimit?: { resetsAt?: string | null } | null;
}

function payloadError(p: MutationPayload | undefined, what: string): BufferError {
  const type = p?.__typename ?? 'MutationError';
  const message = p?.message?.trim() || `Buffer did not ${what}.`;
  if (type === 'LimitReachedError') {
    const at = p?.usageLimit?.resetsAt ? new Date(p.usageLimit.resetsAt) : null;
    return new BufferError(message, 'limit_reached', 200, null, type, at);
  }
  if (type === 'InvalidInputError')
    return new BufferError(message, 'invalid_input', 200, null, type);
  if (type === 'NotFoundError') return new BufferError(message, 'not_found', 200, null, type);
  if (type === 'UnauthorizedError')
    return new BufferError(message, 'unauthorized', 200, null, type);
  return new BufferError(message, 'unexpected', 200, null, type);
}

export class BufferClient {
  private readonly fetch: Fetch;

  constructor(private readonly opts: BufferClientOptions) {
    this.fetch = opts.fetch ?? fetch;
  }

  private async record(r: BufferRequestRecord): Promise<void> {
    await this.opts.onRequest?.({ ...r, error: r.error ? scrub(r.error, this.opts.apiKey) : null });
  }

  private async limits(res: Response): Promise<void> {
    const w = parseRateLimit(res.headers.get('ratelimit'), res.headers.get('ratelimit-policy'));
    if (Object.keys(w).length) await this.opts.onLimits?.(w);
  }

  /** One GraphQL request. GraphQL errors sent with HTTP 200 are errors too. */
  async gql<T>(
    operation: string,
    query: string,
    variables: Record<string, unknown>,
    essential = true,
  ): Promise<T> {
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetch(this.opts.apiUrl ?? BUFFER_API, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const msg = e instanceof Error && e.name === 'TimeoutError' ? 'timed out' : 'unreachable';
      await this.record({
        operation,
        essential,
        outcome: 'network',
        httpStatus: null,
        durationMs: Date.now() - started,
        error: `Buffer ${msg}.`,
      });
      throw new BufferError(`Buffer could not be reached (${msg}).`, 'network');
    }
    await this.limits(res);
    const durationMs = Date.now() - started;
    let body: GqlBody<T> | null;
    try {
      body = (await res.json()) as GqlBody<T>;
    } catch {
      body = null;
    }
    const first = body?.errors?.[0];
    const code = first?.extensions?.code ?? null;
    const message = first?.message?.trim() || null;

    if (res.status === 429 || code === 'RATE_LIMIT_EXCEEDED') {
      const after = Number(res.headers.get('retry-after'));
      const seconds = Number.isFinite(after) && after > 0 ? after : 900;
      const window = first?.extensions?.window;
      await this.record({
        operation,
        essential,
        outcome: 'rate_limited',
        httpStatus: res.status,
        durationMs,
        error: message,
      });
      throw new BufferError(
        `Buffer's rate limit was reached${window ? ` (${window} window)` : ''}; it resets in ${String(Math.ceil(seconds / 60))} min.`,
        'rate_limited',
        res.status,
        seconds,
        'RATE_LIMIT_EXCEEDED',
      );
    }
    if (res.status === 401 || code === 'UNAUTHORIZED') {
      await this.record({
        operation,
        essential,
        outcome: 'unauthorized',
        httpStatus: res.status,
        durationMs,
        error: message,
      });
      throw new BufferError(
        'Buffer refused the API key: it is wrong, revoked or expired. Create a new key in Buffer (Settings → API) and save it here.',
        'unauthorized',
        res.status,
        null,
        'UNAUTHORIZED',
      );
    }
    if (res.status >= 500 || (!body && !res.ok)) {
      await this.record({
        operation,
        essential,
        outcome: 'server_error',
        httpStatus: res.status,
        durationMs,
        error: message ?? `HTTP ${String(res.status)}`,
      });
      throw new BufferError(
        `Buffer had a problem (HTTP ${String(res.status)}). It is tried again later.`,
        'unexpected',
        res.status,
      );
    }
    if (first || !body?.data) {
      await this.record({
        operation,
        essential,
        outcome: 'graphql_error',
        httpStatus: res.status,
        durationMs,
        error: message,
      });
      const kind: BufferErrorKind =
        code === 'FORBIDDEN'
          ? 'forbidden'
          : code === 'NOT_FOUND'
            ? 'not_found'
            : code === 'UNEXPECTED'
              ? 'unexpected'
              : res.status === 400 ||
                  /complexity|depth|validation|syntax|unknown/i.test(message ?? '')
                ? 'invalid_input'
                : 'unexpected';
      throw new BufferError(
        scrub(message ?? 'Buffer answered without data.', this.opts.apiKey),
        kind,
        res.status,
        null,
        code,
      );
    }
    await this.record({
      operation,
      essential,
      outcome: 'ok',
      httpStatus: res.status,
      durationMs,
      error: null,
    });
    return body.data;
  }

  async account(essential = true): Promise<BufferAccount> {
    const d = await this.gql<{
      account?: {
        id: string;
        name?: string | null;
        email?: string | null;
        organizations?: { id: string; name?: string | null }[];
      };
    }>('account', ACCOUNT_Q, {}, essential);
    if (!d.account) throw new BufferError('Buffer did not return the account.', 'unexpected');
    return {
      id: d.account.id,
      name: d.account.name ?? null,
      email: d.account.email ?? null,
      organizations: (d.account.organizations ?? []).map((o) => ({
        id: o.id,
        name: o.name ?? o.id,
      })),
    };
  }

  async channels(organizationId: string, essential = false): Promise<BufferChannel[]> {
    const d = await this.gql<{
      channels?: {
        id: string;
        name?: string | null;
        displayName?: string | null;
        service?: string | null;
        avatar?: string | null;
        isQueuePaused?: boolean | null;
        isDisconnected?: boolean | null;
        isLocked?: boolean | null;
      }[];
    }>('channels', CHANNELS_Q, { organizationId }, essential);
    return (d.channels ?? []).map((c) => ({
      id: c.id,
      name: c.name ?? c.displayName ?? c.id,
      displayName: c.displayName ?? null,
      service: (c.service ?? '').toLowerCase(),
      avatar: c.avatar ?? null,
      isQueuePaused: Boolean(c.isQueuePaused),
      isDisconnected: Boolean(c.isDisconnected),
      isLocked: Boolean(c.isLocked),
    }));
  }

  /** The boards of a Pinterest channel, by Pinterest's own id (what createPost takes). */
  async boards(channelId: string, essential = false): Promise<{ id: string; name: string }[]> {
    const d = await this.gql<{
      channel?: { metadata?: { boards?: { serviceId?: string; name?: string }[] } | null } | null;
    }>('boards', BOARDS_Q, { id: channelId }, essential);
    return (d.channel?.metadata?.boards ?? []).flatMap((b) =>
      b.serviceId ? [{ id: b.serviceId, name: b.name ?? b.serviceId }] : [],
    );
  }

  async createPost(input: CreatePostInput): Promise<BufferPost> {
    const variables = {
      input: {
        channelId: input.channelId,
        text: input.text,
        schedulingType: 'automatic',
        mode: input.mode,
        ...(input.mode === 'customScheduled' && input.dueAt ? { dueAt: input.dueAt } : {}),
        ...(input.assets?.length ? { assets: input.assets } : {}),
        // In a thread X takes each post's files from its own thread item (ThreadedPostInput),
        // so the photos or video go on the first one too.
        ...(input.thread && input.thread.length > 1
          ? {
              metadata: {
                twitter: {
                  thread: input.thread.map((text, i) => ({
                    text,
                    ...(i === 0 && input.assets?.length ? { assets: input.assets } : {}),
                  })),
                },
              },
            }
          : input.tiktok && Object.keys(input.tiktok).length
            ? { metadata: { tiktok: input.tiktok } }
            : input.pinterest
              ? { metadata: { pinterest: input.pinterest } }
              : {}),
      },
    };
    const d = await this.gql<{ createPost?: MutationPayload }>('createPost', CREATE_M, variables);
    if (d.createPost?.post) return toPost(d.createPost.post);
    throw payloadError(d.createPost, 'create the post');
  }

  async editPost(input: {
    id: string;
    text?: string;
    dueAt?: string;
    thread?: string[];
  }): Promise<BufferPost> {
    const variables = {
      input: {
        id: input.id,
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(input.dueAt ? { dueAt: input.dueAt, mode: 'customScheduled' } : {}),
        ...(input.thread && input.thread.length > 1
          ? { metadata: { twitter: { thread: input.thread.map((text) => ({ text })) } } }
          : {}),
      },
    };
    const d = await this.gql<{ editPost?: MutationPayload }>('editPost', EDIT_M, variables);
    if (d.editPost?.post) return toPost(d.editPost.post);
    throw payloadError(d.editPost, 'change the post');
  }

  async deletePost(id: string): Promise<void> {
    const d = await this.gql<{ deletePost?: MutationPayload }>('deletePost', DELETE_M, {
      input: { id },
    });
    if (d.deletePost?.__typename === 'DeletePostSuccess' || d.deletePost?.id) return;
    throw payloadError(d.deletePost, 'delete the post');
  }

  /** Up to 25 posts in one request (aliased `post` fields). Missing posts come back as null. */
  async postsById(ids: string[], essential = true): Promise<Map<string, BufferPost | null>> {
    const batch = ids.slice(0, MAX_POSTS_PER_CHECK);
    const out = new Map<string, BufferPost | null>();
    if (!batch.length) return out;
    const variables = Object.fromEntries(batch.map((id, i) => [`id${String(i)}`, id]));
    try {
      const d = await this.gql<Record<string, RawPost | null>>(
        'postStatus',
        postsByIdQuery(batch.length),
        variables,
        essential,
      );
      batch.forEach((id, i) => {
        const p = d[`p${String(i)}`];
        out.set(id, p ? toPost(p) : null);
      });
    } catch (e) {
      // A post deleted in Buffer makes its field fail; the others still count.
      if (e instanceof BufferError && e.kind === 'not_found' && batch.length === 1) {
        out.set(batch[0] ?? '', null);
        return out;
      }
      throw e;
    }
    return out;
  }

  /** The figures of up to 25 sent posts, in one request that never uses the reserve. */
  async metrics(ids: string[]): Promise<Map<string, BufferPostMetrics>> {
    const batch = ids.slice(0, MAX_POSTS_PER_CHECK);
    if (!batch.length) return new Map();
    const d = await this.gql<
      Record<
        string,
        {
          id: string;
          metrics?: { type?: string; value?: number | null }[] | null;
          metricsUpdatedAt?: string | null;
        } | null
      >
    >(
      'postMetrics',
      metricsQuery(batch.length),
      Object.fromEntries(batch.map((id, i) => [`id${String(i)}`, id])),
      false,
    );
    const out = new Map<string, BufferPostMetrics>();
    batch.forEach((id, i) => {
      const p = d[`p${String(i)}`];
      if (p)
        out.set(id, {
          id,
          metrics: (p.metrics ?? []).flatMap((m) =>
            m.type ? [{ type: m.type, value: m.value ?? null }] : [],
          ),
          updatedAt: p.metricsUpdatedAt ?? null,
        });
    });
    return out;
  }

  /** Posts of some channels, newest first, by status (`scheduled`, `sent`, …). */
  async posts(
    organizationId: string,
    channelIds: string[],
    status: string[],
    first = 50,
    essential = true,
  ): Promise<{ posts: BufferPost[]; more: boolean }> {
    const d = await this.gql<{
      posts?: { edges?: { node: RawPost }[]; pageInfo?: { hasNextPage?: boolean } };
    }>(
      'posts',
      POSTS_Q,
      { first, input: { organizationId, filter: { channelIds, status } } },
      essential,
    );
    return {
      posts: (d.posts?.edges ?? []).map((e) => toPost(e.node)),
      more: Boolean(d.posts?.pageInfo?.hasNextPage),
    };
  }

  /**
   * Uploads a file to Buffer's tus service in one request (`POST /uploads`, at most 100 MB) and
   * returns the asset. Videos can come back still processing; the post is then tried again later.
   */
  async upload(
    bytes: Uint8Array,
    filename: string,
    organizationId: string,
  ): Promise<{ id: string; status: string | null }> {
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
    const started = Date.now();
    let res: Response;
    try {
      res = await this.fetch(this.opts.uploadsUrl ?? BUFFER_UPLOADS, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.opts.apiKey}`,
          'Tus-Resumable': '1.0.0',
          'Content-Type': 'application/offset+octet-stream',
          'Upload-Length': String(bytes.byteLength),
          'Upload-Metadata': `filename ${b64(filename)},organizationId ${b64(organizationId)}`,
        },
        body: bytes,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
    } catch {
      await this.record({
        operation: 'upload',
        essential: true,
        outcome: 'network',
        httpStatus: null,
        durationMs: Date.now() - started,
        error: 'Upload did not finish.',
      });
      throw new BufferError('The file upload to Buffer did not finish.', 'network');
    }
    const durationMs = Date.now() - started;
    let body: Record<string, unknown> | null;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      await this.record({
        operation: 'upload',
        essential: true,
        outcome: 'rate_limited',
        httpStatus: 429,
        durationMs,
        error: null,
      });
      throw new BufferError(
        'Buffer’s upload limit was reached.',
        'rate_limited',
        429,
        Number.isFinite(after) && after > 0 ? after : 60,
        'RATE_LIMIT_EXCEEDED',
      );
    }
    if (res.status === 401 || res.status === 403) {
      await this.record({
        operation: 'upload',
        essential: true,
        outcome: 'unauthorized',
        httpStatus: res.status,
        durationMs,
        error: null,
      });
      throw new BufferError(
        'Buffer refused the API key for uploads.',
        res.status === 401 ? 'unauthorized' : 'forbidden',
        res.status,
      );
    }
    const id = typeof body?.id === 'string' ? body.id : null;
    if (!res.ok || !id) {
      const reason =
        (typeof body?.message === 'string' && body.message) ||
        (typeof body?.error === 'string' && body.error) ||
        `HTTP ${String(res.status)}`;
      await this.record({
        operation: 'upload',
        essential: true,
        outcome: res.status >= 500 ? 'server_error' : 'graphql_error',
        httpStatus: res.status,
        durationMs,
        error: reason,
      });
      throw new BufferError(
        `Buffer did not accept the file: ${scrub(reason, this.opts.apiKey)}`,
        res.status >= 500 ? 'unexpected' : 'invalid_input',
        res.status,
      );
    }
    await this.record({
      operation: 'upload',
      essential: true,
      outcome: 'ok',
      httpStatus: res.status,
      durationMs,
      error: null,
    });
    return { id, status: typeof body?.status === 'string' ? body.status : null };
  }
}
