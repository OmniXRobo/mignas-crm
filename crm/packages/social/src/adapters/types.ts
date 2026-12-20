import type { Fetch } from '../http.js';
import type { PostType, SocialReplyNote } from '@flydesk/shared';
import type { AccountRow, InboundEvent, SocialDeps, ThreadRow } from '../types.js';

export interface AdapterContext {
  deps: SocialDeps;
  fetch: Fetch;
  account: AccountRow;
  /** The parent account for Instagram (its Facebook Page). */
  parent: AccountRow | null;
  token: string;
}

export interface PublishInput {
  caption: string;
  /** JPEG bytes cut to the platform's size, and the public address of the same image. */
  image: { bytes: Uint8Array; publicUrl: string | null } | null;
  /**
   * A library video (ADR 0051): only adapters that declare `publishesVideo` receive one; for the
   * others the video becomes a manual publishing task.
   */
  video?: { bytes: Uint8Array; publicUrl: string | null; mimeType: string } | null;
  /**
   * The format (ADR 0062). Missing: decided by the files, as before (photo, video, else text).
   */
  postType?: PostType | null;
  /** The second and later photos of a multi-photo post or carousel, in order. */
  extraImages?: { bytes: Uint8Array; publicUrl: string | null }[];
  /** The post's title (the content's title), for platforms that need one (YouTube). */
  title?: string | null;
}

export interface PublishResult {
  externalId: string;
  url: string | null;
  /** Published, but with something staff should know (say YouTube kept a video private). */
  note?: string | null;
}

export interface PollResult {
  events: InboundEvent[];
  /** Saved as the account's poll state for next time. */
  state: Record<string, unknown>;
  /** Part of the read failed (say a missing permission) though the rest was kept. */
  problem?: string | null;
}

/** What the CRM can do on one platform; missing methods mean the platform's API does not allow it. */
export interface SocialAdapter {
  replyDm?(ctx: AdapterContext, thread: ThreadRow, text: string): Promise<{ externalId: string }>;
  replyComment?(
    ctx: AdapterContext,
    thread: ThreadRow,
    /** The latest comment from the other person in the thread (X replies to that one). */
    lastInboundExternalId: string | null,
    text: string,
  ): Promise<{ externalId: string }>;
  publish?(ctx: AdapterContext, input: PublishInput): Promise<PublishResult>;
  /** The adapter publishes videos too (Facebook Page videos, Instagram Reels, YouTube). */
  publishesVideo?: boolean;
  poll?(ctx: AdapterContext): Promise<PollResult>;
  /** Minutes between polls. */
  pollEveryMin?: number;
  /** Why a DM reply cannot go now, or null. */
  dmBlocked?(thread: ThreadRow, now: Date): string | null;
  /** What will happen to a DM reply now (e.g. sent with a tag after 24 hours), or null. */
  dmNote?(thread: ThreadRow, now: Date): SocialReplyNote | null;
}
