import type { HoldKind } from '@flydesk/shared';
import { SocialApiError } from './http.js';

/**
 * What a failed publication says (ADR 0054, 0074).
 *
 * - `transient`: the platform or the network had a problem; the same post may work shortly.
 * - `content`: this post is not accepted (its size, format, length); other posts still are.
 * - `account`: the platform refused for another reason, which may repeat for the next post.
 *
 * Instagram's codes are from Meta's Instagram Platform "Error Codes" reference, read 2026-12-29.
 */
export type FailureKind = 'transient' | 'content' | 'account';

/** Meta codes that say "try again": 1, 2 (Graph API), -1, -2, 24 and 9007 (Instagram). */
const META_TRANSIENT = new Set([-2, -1, 1, 2, 24, 9007]);
/** Meta codes about the post itself: parameters, files, sizes, captions. */
const META_CONTENT = new Set([100, 352, 9004, 36000, 36001, 36003, 36004]);
/** Thumbnail offset outside the video: code 1, but trying again does not help. */
const THUMBNAIL_OFFSET = 2207057;

export function failureKind(e: unknown): FailureKind {
  if (!(e instanceof SocialApiError)) return 'transient';
  const code = e.meta?.code ?? null;
  if (e.meta?.subcode === THUMBNAIL_OFFSET) return 'content';
  if (code !== null && META_CONTENT.has(code)) return 'content';
  if (code !== null && META_TRANSIENT.has(code)) return 'transient';
  if (e.status >= 500 || e.status === 408) return 'transient';
  if (holdKindForError(e)) return 'account';
  if (e.status === 0) return isUnreachable(e) || e.transient ? 'transient' : 'content';
  if (e.status === 400 || e.status === 413 || e.status === 415 || e.status === 422)
    return 'content';
  return 'account';
}

/** No answer at all: the post may have gone out, so it is not tried as often. */
export const isUnreachable = (e: unknown): boolean =>
  e instanceof SocialApiError && e.status === 0 && e.message.startsWith('Could not reach');

/** Meta's throttling codes (Graph API "Rate Limiting") or HTTP 429 from any platform. */
export function isRateLimited(e: unknown): boolean {
  if (!(e instanceof SocialApiError)) return false;
  if (e.status === 429) return true;
  // Google answers a used-up quota with 403 (quotaExceeded, rateLimitExceeded).
  if (e.status === 403 && /quota|rate limit/i.test(e.message)) return true;
  // 9: Instagram's own limit of posts published through the API in 24 hours.
  return [4, 9, 17, 32, 613, 80001].includes(e.meta?.code ?? 0) && !isRestricted(e);
}

/** Instagram limited the account (2207050) or blocked the action as possible spam (2207051). */
const isRestricted = (e: SocialApiError) =>
  e.meta?.code === 25 || e.meta?.subcode === 2207050 || e.meta?.subcode === 2207051;

/**
 * What a publishing error says about the account: a reason to stop publishing on it (expired
 * sign-in, missing permission, spam or policy block, rate limit) or null for ordinary failures.
 */
export function holdKindForError(e: unknown): HoldKind | null {
  if (!(e instanceof SocialApiError)) return null;
  if (e.authExpired) return 'token_expired';
  const code = e.meta?.code ?? null;
  if (isRestricted(e)) return e.meta?.subcode === 2207051 ? 'spam' : 'restriction';
  if (code === 368) return 'spam';
  if (isRateLimited(e)) return 'rate_limit';
  if (code === 10 || (code !== null && code >= 200 && code <= 299)) return 'permission';
  if (e.status === 403) {
    if (/spam|abus|automat|duplicate|policy|restricted|suspend|blocked/i.test(e.message))
      return 'spam';
    return 'permission';
  }
  return null;
}

/** Minutes until each next try of a temporary problem: six tries in about an hour. */
const TRANSIENT_WAITS = [1, 2, 5, 15, 30];

/** When a failed target is tried again, or null when it has failed for good. */
export function retryAfter(e: unknown, attempts: number, now: Date): Date | null {
  const slow = failureKind(e) === 'transient' && !isUnreachable(e) && e instanceof SocialApiError;
  const max = slow ? TRANSIENT_WAITS.length + 1 : 3;
  if (attempts >= max) return null;
  const minutes = slow ? (TRANSIENT_WAITS[attempts - 1] ?? 30) : attempts;
  return new Date(now.getTime() + minutes * 60_000);
}
