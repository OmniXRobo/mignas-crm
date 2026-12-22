import type { SocialPlatform } from '@flydesk/shared';
import { linkedin } from './linkedin.js';
import { facebook, instagram } from './meta.js';
import type { SocialAdapter } from './types.js';
import { x } from './x.js';
import { youtube } from './youtube.js';

export * from './types.js';

/**
 * TikTok and Pinterest have no adapter: they publish through Buffer's queue (ADR 0071). Snapchat
 * has none because its API needs Snap's approval first (ADR 0047).
 */
const ADAPTERS: Partial<Record<SocialPlatform, SocialAdapter>> = {
  facebook,
  instagram,
  linkedin,
  x,
  youtube,
};

export function adapterFor(platform: SocialPlatform): SocialAdapter | null {
  return ADAPTERS[platform] ?? null;
}
