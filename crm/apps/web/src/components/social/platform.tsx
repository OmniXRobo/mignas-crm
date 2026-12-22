import type { SocialPlatform } from '@flydesk/shared';
import { cn } from '../ui/cn';

const SHORT: Record<SocialPlatform, string> = {
  facebook: 'f',
  instagram: 'IG',
  linkedin: 'in',
  x: 'X',
  youtube: 'YT',
  tiktok: 'TT',
  snapchat: 'SC',
  pinterest: 'P',
};

export const PLATFORM_LABEL: Record<SocialPlatform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  x: 'X',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  snapchat: 'Snapchat',
  pinterest: 'Pinterest',
};

/**
 * A neutral mark for a platform: its short name in our own colours. Platform logos are their
 * owners' trademarks, so the CRM does not draw them.
 */
export function PlatformIcon({
  platform,
  className,
}: {
  platform: SocialPlatform;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={PLATFORM_LABEL[platform]}
      title={PLATFORM_LABEL[platform]}
      className={cn(
        'inline-flex items-center justify-center rounded-md border border-line bg-surface2 text-[10px] leading-none font-bold text-text',
        className,
      )}
    >
      {SHORT[platform]}
    </span>
  );
}
