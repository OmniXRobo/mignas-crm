import { call, SocialApiError } from '../http.js';
import { isLinkedInProfile } from '../oauth.js';
import type { InboundEvent } from '../types.js';
import type { AdapterContext, PollResult, SocialAdapter } from './types.js';

/**
 * LinkedIn Community Management API (versioned REST, LinkedIn-Version header). Posts as a page
 * the person administers, and reads and answers comments on the posts the CRM published. LinkedIn
 * has no API for page messages.
 *
 * A personal profile (ADR 0069) posts as the member through Share on LinkedIn (`w_member_social`)
 * with the same Images and Posts calls. Reading a member's comments needs `r_member_social`, which
 * LinkedIn reserves for partners, so profiles are not polled.
 */
const API = 'https://api.linkedin.com/rest';

function headers(ctx: AdapterContext): Record<string, string> {
  return {
    Authorization: `Bearer ${ctx.token}`,
    'LinkedIn-Version': ctx.deps.linkedinVersion,
    'X-Restli-Protocol-Version': '2.0.0',
  };
}

/** Who posts: the member for a personal profile, else the company page. */
const orgUrn = (ctx: AdapterContext) =>
  isLinkedInProfile(ctx.account)
    ? `urn:li:person:${ctx.account.externalId}`
    : `urn:li:organization:${ctx.account.externalId}`;

interface LiComment {
  id?: string;
  commentUrn?: string;
  $URN?: string;
  actor?: string;
  message?: { text?: string };
  created?: { time?: number };
  parentComment?: string;
}

/** The posts the poll reads comments on: what the CRM published here in the last 30 days. */
export interface LinkedInPollPosts {
  postUrns: string[];
}

export const linkedin: SocialAdapter = {
  pollEveryMin: 10,

  /** POST /socialActions/{post}/comments with parentComment: a reply under the comment. */
  async replyComment(ctx, thread, _last, text) {
    const post = thread.postExternalId;
    if (!post) throw new SocialApiError('The LinkedIn post of this comment is unknown.');
    const r = await call<{ id?: string; commentUrn?: string }>(
      ctx.fetch,
      'LinkedIn',
      `${API}/socialActions/${encodeURIComponent(post)}/comments`,
      {
        headers: headers(ctx),
        json: {
          actor: orgUrn(ctx),
          object: post,
          message: { text },
          parentComment: thread.externalId,
        },
      },
    );
    const id = r.headers.get('x-restli-id') ?? r.data.commentUrn ?? r.data.id;
    if (!id) throw new SocialApiError('LinkedIn did not confirm the reply.');
    return { externalId: id };
  },

  /**
   * Images API initializeUpload → PUT the bytes → POST /posts: one photo (`content.media`), or
   * two to 20 as a MultiImage post (`content.multiImage.images`), or text only.
   */
  async publish(ctx, input) {
    const photos =
      input.postType === 'text'
        ? []
        : [
            ...(input.image ? [input.image] : []),
            ...(input.postType === 'multi_photo' ? (input.extraImages ?? []) : []),
          ].slice(0, 20);
    const urns: string[] = [];
    for (const photo of photos) {
      const init = await call<{ value?: { uploadUrl?: string; image?: string } }>(
        ctx.fetch,
        'LinkedIn',
        `${API}/images?action=initializeUpload`,
        { headers: headers(ctx), json: { initializeUploadRequest: { owner: orgUrn(ctx) } } },
      );
      const uploadUrl = init.data.value?.uploadUrl;
      const urn = init.data.value?.image ?? null;
      if (!uploadUrl || !urn) throw new SocialApiError('LinkedIn did not give an upload address.');
      await call(ctx.fetch, 'LinkedIn', uploadUrl, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'image/jpeg' },
        body: new Blob([photo.bytes], { type: 'image/jpeg' }),
        timeoutMs: 120_000,
      });
      urns.push(urn);
    }
    const imageUrn = urns.length === 1 ? (urns[0] ?? null) : null;
    const r = await call<unknown>(ctx.fetch, 'LinkedIn', `${API}/posts`, {
      headers: headers(ctx),
      json: {
        author: orgUrn(ctx),
        commentary: input.caption,
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        ...(urns.length > 1
          ? { content: { multiImage: { images: urns.map((id) => ({ id })) } } }
          : {}),
        ...(imageUrn ? { content: { media: { id: imageUrn } } } : {}),
        lifecycleState: 'PUBLISHED',
        isReshareDisabledByAuthor: false,
      },
    });
    const id = r.headers.get('x-restli-id');
    if (!id) throw new SocialApiError('LinkedIn did not return the post id.');
    return { externalId: id, url: `https://www.linkedin.com/feed/update/${id}` };
  },

  /** GET /socialActions/{post}/comments for each recent CRM post (passed in the poll state). */
  async poll(ctx): Promise<PollResult> {
    if (isLinkedInProfile(ctx.account)) return { events: [], state: {} };
    const state = (ctx.account.pollState ?? {}) as Partial<LinkedInPollPosts>;
    const events: InboundEvent[] = [];
    const me = orgUrn(ctx);
    for (const post of state.postUrns ?? []) {
      const r = await call<{ elements?: LiComment[] }>(
        ctx.fetch,
        'LinkedIn',
        `${API}/socialActions/${encodeURIComponent(post)}/comments`,
        { headers: headers(ctx) },
      );
      for (const c of r.data.elements ?? []) {
        const urn = c.commentUrn ?? c.$URN ?? c.id;
        if (!urn) continue;
        const outbound = c.actor === me;
        events.push({
          kind: 'comment',
          threadExternalId: c.parentComment ?? urn,
          externalId: urn,
          direction: outbound ? 'outbound' : 'inbound',
          text: c.message?.text ?? '',
          media: [],
          at: c.created?.time ? new Date(c.created.time) : new Date(),
          participantId: c.parentComment ? null : (c.actor ?? null),
          // Member names need a permission LinkedIn reserves for partners.
          authorName: outbound ? ctx.account.name : null,
          postExternalId: post,
          postUrl: `https://www.linkedin.com/feed/update/${post}`,
        });
      }
    }
    return { events, state: {} };
  },
};
