import { cn } from './ui/cn';

/**
 * The Demo Travel logo. It has a clear background, so one file serves light and dark mode alike;
 * size it with a width class (it is square).
 */
export function Logo({ className }: { className?: string }) {
  return (
    <img
      src="/brand/logo.png"
      width={320}
      height={320}
      alt="Demo Travel"
      className={cn('h-auto shrink-0', className)}
    />
  );
}
