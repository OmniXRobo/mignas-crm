import type { LucideIcon } from 'lucide-react';
import { cn } from '../ui/cn';

/** Colour pairs for the glossy 3D icon tiles (portal.css `.px-orb`). */
export const TONES_3D = {
  emerald: ['#059669', '#22d3ee'],
  blue: ['#2f7bff', '#8b5cf6'],
  gold: ['#f59e0b', '#f97316'],
  pink: ['#ec4899', '#8b5cf6'],
  red: ['#ef4444', '#ec4899'],
  violet: ['#8b5cf6', '#2f7bff'],
  teal: ['#0d9488', '#2f7bff'],
} as const;
export type Tone3D = keyof typeof TONES_3D;

/** A small glossy 3D icon tile. Decorative: the text next to it carries the meaning. */
export function Icon3D({
  icon: Icon,
  tone = 'emerald',
  size = 'md',
  bob = false,
  className,
}: {
  icon: LucideIcon;
  tone?: Tone3D;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  bob?: boolean;
  className?: string;
}) {
  const [c1, c2] = TONES_3D[tone];
  const box = { xs: 'size-6', sm: 'size-8', md: 'size-12', lg: 'size-14' }[size];
  const glyph = { xs: 'size-3.5', sm: 'size-4', md: 'size-6', lg: 'size-7' }[size];
  return (
    <span
      className={cn(
        'px-orb shrink-0',
        (size === 'xs' || size === 'sm') && 'px-orb-sm',
        bob && 'px-bob',
        box,
        className,
      )}
      style={{ ['--c1' as string]: c1, ['--c2' as string]: c2 }}
      aria-hidden
    >
      <Icon className={glyph} />
    </span>
  );
}
