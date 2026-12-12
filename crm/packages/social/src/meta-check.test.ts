import { describe, expect, it } from 'vitest';
import { call, redactSecrets, SocialApiError } from './http.js';
import { checkMetaPageToken, metaCheckReason } from './meta-check.js';

const PAGE = '851903054677760';
const TOKEN = 'EAAPageTokenForTestsOnly1234567890';
const graph = { base: 'https://graph.test', version: 'v25.0' };

type Seen = { url: string; init: RequestInit | undefined };
type Route = (url: string, init?: RequestInit) => { status?: number; body: unknown } | null;

function fakeFetch(routes: Route[], seen: Seen[]): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    seen.push({ url, init });
    for (const r of routes) {
      const a = r(url, init);
      if (a)
        return Promise.resolve(
          new Response(JSON.stringify(a.body), {
            status: a.status ?? 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  }) as typeof fetch;
}

const metaError = (status: number, code: number, message: string, subcode?: number) => ({
  status,
  body: {
    error: {
      message,
      type: 'OAuthException',
      code,
      ...(subcode ? { error_subcode: subcode } : {}),
      fbtrace_id: 'TRACE1',
    },
  },
});

const ALL_SCOPES = [
  'pages_show_list',
  'pages_manage_metadata',
  'pages_messaging',
  'pages_read_engagement',
  'pages_read_user_content',
  'pages_manage_engagement',
  'pages_manage_posts',
];

const healthy: Route[] = [
  (u) => (u.includes('/me?') ? { body: { id: PAGE, name: 'Mignas' } } : null),
  (u) =>
    u.includes('/debug_token')
      ? {
          body: {
            data: { type: 'PAGE', is_valid: true, expires_at: 0, scopes: ALL_SCOPES },
          },
        }
      : null,
  (u) => (u.includes(`/${PAGE}?fields=`) ? { body: { id: PAGE, name: 'Mignas' } } : null),
  (u) => (u.includes('/subscribed_apps') ? { body: { success: true } } : null),
  (u) => (u.includes('/conversations') ? { body: { data: [{ id: 't_1' }] } } : null),
  (u) => (u.includes('/posts?') ? { body: { data: [{ id: `${PAGE}_9` }] } } : null),
  (u) => (u.includes('/comments?') ? { body: { data: [] } } : null),
];

describe('checkMetaPageToken', () => {
  it('uses exactly the submitted token, trimmed, in the Bearer header only', async () => {
    const seen: Seen[] = [];
    const { report, page } = await checkMetaPageToken(
      fakeFetch(healthy, seen),
      graph,
      PAGE,
      `  ${TOKEN}\n`,
      { subscribe: { withLeads: false } },
    );
    expect(report.ok).toBe(true);
    expect(page?.externalId).toBe(PAGE);
    expect(report.tokenType).toBe('PAGE');
    expect(report.expiresAt).toBe('never');
    expect(report.steps.map((s) => [s.id, s.result])).toEqual([
      ['me', 'passed'],
      ['token', 'passed'],
      ['page', 'passed'],
      ['subscribe', 'passed'],
      ['conversations', 'passed'],
      ['posts', 'passed'],
      ['comments', 'passed'],
    ]);
    expect(seen[0]?.url).toBe('https://graph.test/v25.0/me?fields=id,name');
    for (const s of seen) {
      expect((s.init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
      expect(s.url.startsWith('https://graph.test/v25.0/')).toBe(true);
      // Only Meta's own debug_token takes the token as a parameter (input_token).
      if (!s.url.includes('/debug_token')) expect(s.url).not.toContain(TOKEN);
      expect(s.url).not.toContain('access_token=');
    }
    expect(JSON.stringify(report)).not.toContain(TOKEN);
  });

  it('stops when /me is not the Page: a User or System User token', async () => {
    const seen: Seen[] = [];
    const { report } = await checkMetaPageToken(
      fakeFetch(
        [(u) => (u.includes('/me?') ? { body: { id: '1234', name: 'CRM bot' } } : null)],
        seen,
      ),
      graph,
      PAGE,
      TOKEN,
      { subscribe: { withLeads: false } },
    );
    expect(report.ok).toBe(false);
    expect(seen).toHaveLength(1);
    expect(report.steps[0]).toMatchObject({ id: 'me', result: 'failed' });
    expect(metaCheckReason(report)).toContain('User or System User token');
    expect(metaCheckReason(report)).toContain(PAGE);
  });

  it('names the code when /me is refused, for an expired token', async () => {
    const { report } = await checkMetaPageToken(
      fakeFetch([() => metaError(400, 190, 'Error validating access token', 463)], []),
      graph,
      PAGE,
      TOKEN,
    );
    expect(report.ok).toBe(false);
    expect(report.steps[0]).toMatchObject({
      status: 400,
      code: 190,
      subcode: 463,
      fbtraceId: 'TRACE1',
    });
    expect(report.steps[0]?.message).toContain('expired');
  });

  it('fails on a non-PAGE type or an expired token from debug_token', async () => {
    for (const data of [
      { type: 'SYSTEM_USER', is_valid: true, expires_at: 0, scopes: ALL_SCOPES },
      { type: 'PAGE', is_valid: true, expires_at: 1000, scopes: ALL_SCOPES },
    ]) {
      const routes: Route[] = [
        (u) => (u.includes('/debug_token') ? { body: { data } } : null),
        ...healthy,
      ];
      const { report } = await checkMetaPageToken(fakeFetch(routes, []), graph, PAGE, TOKEN);
      expect(report.ok).toBe(false);
      expect(report.steps.find((s) => s.id === 'token')?.result).toBe('failed');
      expect(report.steps.some((s) => s.id === 'page')).toBe(false);
    }
  });

  it('tests conversations, posts and comments separately and lists missing permissions', async () => {
    const routes: Route[] = [
      (u) =>
        u.includes('/debug_token')
          ? {
              body: {
                data: {
                  type: 'PAGE',
                  is_valid: true,
                  expires_at: 0,
                  scopes: ALL_SCOPES.filter((s) => s !== 'pages_messaging'),
                },
              },
            }
          : null,
      (u) =>
        u.includes('/conversations')
          ? metaError(403, 200, '(#200) Requires pages_messaging permission')
          : null,
      ...healthy,
    ];
    const { report } = await checkMetaPageToken(fakeFetch(routes, []), graph, PAGE, TOKEN, {
      subscribe: { withLeads: false },
    });
    expect(report.ok).toBe(true);
    expect(report.missingScopes).toEqual(['pages_messaging']);
    const conv = report.steps.find((s) => s.id === 'conversations');
    expect(conv).toMatchObject({ result: 'warning', status: 403, code: 200 });
    expect(conv?.message).toContain('missing a permission');
    expect(report.steps.find((s) => s.id === 'posts')?.result).toBe('passed');
    expect(report.steps.find((s) => s.id === 'comments')?.result).toBe('passed');
  });

  it('blocks when the webhook subscription needs a Page token (#210)', async () => {
    const routes: Route[] = [
      (u) => (u.includes('/debug_token') ? metaError(400, 100, 'needs app token') : null),
      (u) =>
        u.includes('/subscribed_apps')
          ? metaError(403, 210, '(#210) A page access token is required to request this resource.')
          : null,
      ...healthy,
    ];
    const { report } = await checkMetaPageToken(fakeFetch(routes, []), graph, PAGE, TOKEN, {
      subscribe: { withLeads: false },
    });
    expect(report.ok).toBe(false);
    expect(report.steps.find((s) => s.id === 'token')?.result).toBe('warning');
    const sub = report.steps.find((s) => s.id === 'subscribe');
    expect(sub).toMatchObject({ result: 'failed', status: 403, code: 210 });
    expect(sub?.message).toContain('Page access token');
    expect(metaCheckReason(report)).toMatch(/^POST \/851903054677760\/subscribed_apps: /);
  });

  it('rejects a token with spaces inside without calling Meta', async () => {
    const seen: Seen[] = [];
    const { report } = await checkMetaPageToken(
      fakeFetch(healthy, seen),
      graph,
      PAGE,
      `Bearer ${TOKEN}`,
    );
    expect(report.ok).toBe(false);
    expect(seen).toHaveLength(0);
  });
});

describe('token redaction', () => {
  it('never puts the token in an error message', async () => {
    const f = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { message: `bad token ${TOKEN}`, code: 190 } }), {
          status: 401,
        }),
      )) as unknown as typeof fetch;
    const e = await call(f, 'Meta', 'https://graph.test/x', {
      headers: { Authorization: `Bearer ${TOKEN}` },
    }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SocialApiError);
    expect((e as SocialApiError).message).not.toContain(TOKEN);
    expect((e as SocialApiError).authExpired).toBe(true);
    expect(redactSecrets(`url?input_token=${TOKEN}&x=1 Bearer ${TOKEN}`)).not.toContain(TOKEN);
  });
});
