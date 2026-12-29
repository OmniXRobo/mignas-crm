import type { Keyring, PrismaClient } from '@flydesk/db';
import type { SocialPlatform, SocialThreadKind } from '@flydesk/shared';
import type { Fetch } from './http.js';

/** Where generated images are kept (MinIO, the same private bucket as chat files). */
export interface BlobStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  bytes(key: string): Promise<Uint8Array>;
}

export interface SocialDeps {
  prisma: PrismaClient;
  keyring: Keyring;
  store: BlobStore | null;
  graphBase: string;
  graphVersion: string;
  /** LinkedIn-Version header (YYYYMM). */
  linkedinVersion: string;
  /**
   * Public https address of the API (…/api/v1). Instagram fetches post images from it; without
   * it Instagram posts fail with a clear reason.
   */
  publicApiUrl: string | null;
  /** Buffer's GraphQL endpoint and tus upload address (ADR 0070); defaults are Buffer's own. */
  bufferApiUrl?: string;
  bufferUploadsUrl?: string;
  fetch?: Fetch;
}

export const ACCOUNT_CREDENTIALS_CONTEXT = 'social_account.credentials';
export const appSecretContext = (platform: SocialPlatform) => `social_app.${platform}`;
export const AI_KEY_CONTEXT = (provider: 'anthropic' | 'openai' | 'gemini') =>
  `social_ai.${provider}`;
export const AI_SETTINGS_KEY = 'social.ai';

export interface Credentials {
  accessToken: string;
  refreshToken?: string | null;
  /** ISO time the access token stops working; absent = does not expire (Meta Page token). */
  expiresAt?: string | null;
  /** ISO time the refresh token ends, when the platform said so; absent = it did not. */
  refreshExpiresAt?: string | null;
}

/** A DM or comment as the platforms describe it, normalised. */
export interface InboundEvent {
  kind: SocialThreadKind;
  /** DM: the other person's id; comment: the top comment's id. */
  threadExternalId: string;
  externalId: string;
  direction: 'inbound' | 'outbound';
  text: string;
  media: { type: string; url: string }[];
  at: Date;
  participantId?: string | null;
  participantName?: string | null;
  participantHandle?: string | null;
  authorName?: string | null;
  postExternalId?: string | null;
  postUrl?: string | null;
  postPreview?: string | null;
}

/** The account row fields adapters need. */
export interface AccountRow {
  id: string;
  organizationId: string;
  platform: SocialPlatform;
  externalId: string;
  name: string;
  handle: string | null;
  parentId: string | null;
  settings: unknown;
  pollState: unknown;
}

export interface ThreadRow {
  id: string;
  kind: string;
  externalId: string;
  postExternalId: string | null;
  participantId: string | null;
  lastInboundAt: Date | null;
}
