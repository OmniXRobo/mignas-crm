/**
 * The two Graph calls needed to fetch inbound media (docs/integrations/meta-whatsapp.md, Media):
 * look up the short-lived URL, then download it with the same token.
 */
export interface MetaMediaInfo {
  url: string;
  mime_type?: string;
  sha256?: string;
  file_size?: number;
}

export class MetaMediaError extends Error {
  constructor(
    message: string,
    /** False when retrying cannot help (media expired or deleted, bad token). */
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export async function fetchMetaMedia(
  graphBase: string,
  version: string,
  token: string,
  mediaId: string,
  phoneNumberId: string | null,
  maxBytes: number,
): Promise<{ info: MetaMediaInfo; bytes: Uint8Array }> {
  const q = phoneNumberId ? `?phone_number_id=${encodeURIComponent(phoneNumberId)}` : '';
  const lookup = await fetch(`${graphBase.replace(/\/$/, '')}/${version}/${mediaId}${q}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  }).catch((e: unknown) => {
    throw new MetaMediaError(`Could not reach Meta: ${String(e)}`, true);
  });
  const json = (await lookup.json().catch(() => null)) as
    (MetaMediaInfo & { error?: { message?: string; code?: number } }) | null;
  if (!lookup.ok || !json?.url) {
    const msg = json?.error?.message ?? `Meta answered ${String(lookup.status)}`;
    // 4xx: gone, expired or not allowed. 429 and 5xx may pass later.
    throw new MetaMediaError(msg, lookup.status === 429 || lookup.status >= 500);
  }
  if (json.file_size && json.file_size > maxBytes)
    throw new MetaMediaError('File is larger than WhatsApp allows.', false);
  const file = await fetch(json.url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(120_000),
  }).catch((e: unknown) => {
    throw new MetaMediaError(`Could not download from Meta: ${String(e)}`, true);
  });
  if (!file.ok)
    throw new MetaMediaError(
      `Meta answered ${String(file.status)} for the file`,
      file.status === 429 || file.status >= 500 || file.status === 404,
    );
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > maxBytes)
    throw new MetaMediaError('File is larger than WhatsApp allows.', false);
  return { info: json, bytes };
}
