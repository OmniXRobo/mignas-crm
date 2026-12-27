import { createHash } from 'node:crypto';
import { type Attachment, decryptField, type Keyring, type PrismaClient } from '@flydesk/db';
import { MAX_MEDIA_BYTES } from '@flydesk/shared';
import { scanWithClamd } from './clamav.js';
import { fetchMetaMedia, MetaMediaError } from './meta-media.js';
import { mediaKey, type ObjectStore } from './storage.js';

export interface MediaDeps {
  prisma: PrismaClient;
  store: ObjectStore;
  keyring: Keyring;
  graphBase: string;
  graphVersion: string;
  /** clamd address; without it files are stored unscanned (development only). */
  clamav: { host: string; port: number } | null;
}

export interface MediaSweepResult {
  stored: number;
  failed: number;
  retrying: number;
}

const TOKEN_CONTEXT = 'channel_account.access_token';
const MAX_ATTEMPTS = 8;
/** Meta keeps inbound media for 7 days. */
const WINDOW_MS = 7 * 24 * 3600_000;

/**
 * Copies inbound WhatsApp media into our storage (the Meta URL expires in minutes and the file in
 * days). Picks pending attachments with row locks, so several workers never fetch the same file.
 */
export async function downloadPendingMedia(deps: MediaDeps, batch = 5): Promise<MediaSweepResult> {
  const result: MediaSweepResult = { stored: 0, failed: 0, retrying: 0 };
  const since = new Date(Date.now() - WINDOW_MS);
  // Claiming bumps attempts and updated_at in one statement, so a parallel sweep skips these rows
  // (the back-off below) while this one works on them.
  const rows = await deps.prisma.$queryRaw<{ id: string; attempts: number }[]>`
    UPDATE attachments SET attempts = attempts + 1, updated_at = now()
    WHERE id IN (
      SELECT id FROM attachments
      WHERE status = 'pending' AND external_media_id IS NOT NULL
        AND attempts < ${MAX_ATTEMPTS} AND created_at > ${since}
        AND (attempts = 0 OR updated_at < now() - (interval '20 seconds' * attempts * attempts))
      ORDER BY created_at
      LIMIT ${batch}
      FOR UPDATE SKIP LOCKED)
    RETURNING id, attempts`;
  for (const { id } of rows) {
    const outcome = await downloadOne(deps, id);
    result[outcome]++;
  }
  // Too old to fetch from Meta any more.
  await deps.prisma.attachment.updateMany({
    where: { status: 'pending', externalMediaId: { not: null }, createdAt: { lte: since } },
    data: { status: 'failed', error: 'WhatsApp no longer has this file (older than 7 days).' },
  });
  return result;
}

/**
 * Virus-scans a received file and keeps it in our storage. Returns why it was refused, or null
 * once stored; throws when the scanner or storage is down, so the caller tries again.
 */
export async function storeMedia(
  deps: Pick<MediaDeps, 'prisma' | 'store' | 'clamav'>,
  att: Pick<Attachment, 'id' | 'organizationId' | 'createdAt' | 'mimeType' | 'sha256'>,
  bytes: Uint8Array,
  mime: string | undefined,
): Promise<string | null> {
  const digest = createHash('sha256').update(bytes).digest();
  // Meta's docs do not say whether sha256 is hex or base64, so both are accepted.
  const matches =
    !att.sha256 ||
    att.sha256 === digest.toString('hex') ||
    att.sha256 === digest.toString('base64');
  if (deps.clamav) {
    const scan = await scanWithClamd(deps.clamav.host, deps.clamav.port, bytes);
    if (!scan.clean) return `Blocked: the virus scanner found ${scan.signature}.`;
  }
  const mimeType = att.mimeType ?? mime ?? 'application/octet-stream';
  const key = mediaKey(att.organizationId, att.id, att.createdAt);
  await deps.store.put(key, bytes, mimeType);
  await deps.prisma.attachment.update({
    where: { id: att.id },
    data: {
      status: 'stored',
      storageKey: key,
      mimeType,
      fileSize: bytes.byteLength,
      sha256: digest.toString('hex'),
      error: matches ? null : 'Checksum from WhatsApp did not match; stored as received.',
    },
  });
  return null;
}

async function downloadOne(deps: MediaDeps, id: string): Promise<'stored' | 'failed' | 'retrying'> {
  const { prisma } = deps;
  const att = await prisma.attachment.findUniqueOrThrow({ where: { id } });
  const fail = async (error: string, retryable: boolean) => {
    const final = !retryable || att.attempts >= MAX_ATTEMPTS;
    await prisma.attachment.update({
      where: { id },
      data: { error, ...(final ? { status: 'failed' } : {}) },
    });
    return final ? ('failed' as const) : ('retrying' as const);
  };
  const conv = await prisma.conversation.findUnique({
    where: { id: att.conversationId },
    include: { channelAccount: true },
  });
  const account = conv?.channelAccount;
  if (!account?.accessTokenEnc) return fail('The WhatsApp number is not connected.', true);
  try {
    const token = decryptField(deps.keyring, account.accessTokenEnc, TOKEN_CONTEXT);
    const { info, bytes } = await fetchMetaMedia(
      deps.graphBase,
      deps.graphVersion,
      token,
      att.externalMediaId ?? '',
      account.phoneNumberId,
      MAX_MEDIA_BYTES,
    );
    const blocked = await storeMedia(
      deps,
      { ...att, sha256: att.sha256 ?? info.sha256 ?? null },
      bytes,
      info.mime_type,
    );
    if (blocked) return await fail(blocked, false);
    return 'stored';
  } catch (e) {
    if (e instanceof MetaMediaError) return fail(e.message, e.retryable);
    // Storage or scanner unavailable: try again later.
    return fail(e instanceof Error ? e.message : String(e), true);
  }
}
