import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';

export interface GraphError {
  status: number;
  code: number | null;
  message: string;
}

export type GraphResult<T> = { ok: true; data: T } | { ok: false; error: GraphError };

/**
 * Minimal Meta Graph API client for the calls FlyDesk makes (docs/integrations/meta-whatsapp.md).
 * Never throws for API errors: callers show Meta's message to the Founder.
 */
@Injectable()
export class GraphClient {
  constructor(@Inject(ENV) private readonly env: Env) {}

  private url(path: string): string {
    return `${this.env.META_GRAPH_BASE_URL.replace(/\/$/, '')}/${this.env.META_GRAPH_VERSION}/${path}`;
  }

  /** Uploads a file for sending (`POST /{phone_number_id}/media`, multipart). Returns the media id. */
  async upload(
    phoneNumberId: string,
    token: string,
    bytes: Uint8Array,
    mimeType: string,
    fileName: string,
  ): Promise<GraphResult<{ id: string }>> {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', mimeType);
    form.set('file', new Blob([bytes], { type: mimeType }), fileName);
    let res: Response;
    try {
      res = await fetch(this.url(`${phoneNumberId}/media`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (e) {
      return {
        ok: false,
        error: { status: 0, code: null, message: `Could not reach Meta: ${String(e)}` },
      };
    }
    return this.read<{ id: string }>(res);
  }

  /**
   * Swaps the Embedded Signup code (valid ~30 seconds) for the business's token
   * (`GET /oauth/access_token?client_id&client_secret&code`, Tech Provider onboarding page,
   * read 2026-11-28). Meta's page shows the answer only as "<BUSINESS_TOKEN>": the usual Graph
   * reply is `{ access_token }`, and a bare string is accepted too.
   */
  async exchangeCode(
    appId: string,
    appSecret: string,
    code: string,
  ): Promise<GraphResult<{ accessToken: string }>> {
    const q = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
    let res: Response;
    try {
      res = await fetch(`${this.url('oauth/access_token')}?${q.toString()}`, {
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      return {
        ok: false,
        error: { status: 0, code: null, message: `Could not reach Meta: ${String(e)}` },
      };
    }
    const text = await res.text();
    type Answer = { access_token?: unknown; error?: { message?: string; code?: number } };
    const json = ((): Answer | null => {
      try {
        const v: unknown = JSON.parse(text);
        return v && typeof v === 'object' ? v : null;
      } catch {
        return null;
      }
    })();
    if (res.ok && typeof json?.access_token === 'string')
      return { ok: true, data: { accessToken: json.access_token } };
    const bare = text.trim().replace(/^"|"$/g, '');
    if (res.ok && !json && /^[A-Za-z0-9_-]{20,}$/.test(bare))
      return { ok: true, data: { accessToken: bare } };
    return {
      ok: false,
      error: {
        status: res.status,
        code: json?.error?.code ?? null,
        message: json?.error?.message ?? `Meta answered ${String(res.status)}`,
      },
    };
  }

  async call<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    token: string,
    body?: Record<string, unknown>,
  ): Promise<GraphResult<T>> {
    let res: Response;
    try {
      res = await fetch(this.url(path), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      return {
        ok: false,
        error: { status: 0, code: null, message: `Could not reach Meta: ${String(e)}` },
      };
    }
    return this.read<T>(res);
  }

  /**
   * Meta's Resumable Upload API (Graph API "Upload a file" guide, read 2026-12-03): opens a session
   * on the app (`POST /{app_id}/uploads?file_name&file_length&file_type&access_token`, answer
   * `{ id: "upload:…" }`), then sends the bytes (`POST /upload:…` with `Authorization: OAuth
   * <token>` and `file_offset: 0`, answer `{ h }`). The handle is a template's example media.
   */
  async resumableUpload(
    appId: string,
    token: string,
    bytes: Uint8Array,
    mimeType: string,
    fileName: string,
  ): Promise<GraphResult<{ handle: string }>> {
    const q = new URLSearchParams({
      file_name: fileName,
      file_length: String(bytes.byteLength),
      file_type: mimeType,
      access_token: token,
    });
    let res: Response;
    try {
      res = await fetch(`${this.url(`${appId}/uploads`)}?${q.toString()}`, {
        method: 'POST',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      return {
        ok: false,
        error: { status: 0, code: null, message: `Could not reach Meta: ${String(e)}` },
      };
    }
    const session = await this.read<{ id?: string }>(res);
    if (!session.ok) return session;
    const id = session.data.id;
    if (!id?.startsWith('upload:'))
      return { ok: false, error: { status: 502, code: null, message: 'Meta gave no upload id.' } };
    try {
      res = await fetch(this.url(id), {
        method: 'POST',
        headers: { Authorization: `OAuth ${token}`, file_offset: '0' },
        body: bytes,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (e) {
      return {
        ok: false,
        error: { status: 0, code: null, message: `Could not reach Meta: ${String(e)}` },
      };
    }
    const done = await this.read<{ h?: string }>(res);
    if (!done.ok) return done;
    if (!done.data.h)
      return {
        ok: false,
        error: { status: 502, code: null, message: 'Meta gave no file handle.' },
      };
    return { ok: true, data: { handle: done.data.h } };
  }

  private async read<T>(res: Response): Promise<GraphResult<T>> {
    const json = (await res.json().catch(() => null)) as
      (T & { error?: { message?: string; code?: number } }) | null;
    if (!res.ok || !json || json.error) {
      return {
        ok: false,
        error: {
          status: res.status,
          code: json?.error?.code ?? null,
          message: json?.error?.message ?? `Meta answered ${String(res.status)}`,
        },
      };
    }
    return { ok: true, data: json };
  }
}
