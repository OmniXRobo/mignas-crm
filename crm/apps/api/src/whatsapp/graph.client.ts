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

  async call<T>(
    method: 'GET' | 'POST',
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
