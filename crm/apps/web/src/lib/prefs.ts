import type { ColorTheme, Locale } from '@flydesk/shared';

/**
 * Display preferences mirrored into plain (non-HttpOnly) cookies so the server can render the right
 * language, direction and theme on the first byte, with no flash. The profile stays the source of
 * truth; these cookies are refreshed from /auth/me after sign-in.
 */
export const PREF_COOKIES = {
  locale: 'fd_locale',
  color: 'fd_color',
  mode: 'fd_mode',
  scale: 'fd_scale',
} as const;

export const COLOR_THEMES: readonly ColorTheme[] = [
  'classic-green',
  'green-gold',
  'emerald-amber',
  'teal-coral',
];
export type Mode = 'light' | 'dark' | 'system';
export type FontScale = 'small' | 'default' | 'large';

export const readLocale = (v: string | undefined): Locale => (v === 'ar' ? 'ar' : 'en');
export const readColor = (v: string | undefined): ColorTheme =>
  COLOR_THEMES.find((t) => t === v) ?? 'classic-green';
export const readMode = (v: string | undefined): Mode =>
  v === 'light' || v === 'dark' ? v : 'system';
export const readScale = (v: string | undefined): FontScale =>
  v === 'small' || v === 'large' ? v : 'default';

const YEAR = 60 * 60 * 24 * 365;

/** Browser only. */
export function writePrefCookie(name: string, value: string): void {
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${YEAR}; SameSite=Lax`;
}

/** Apply display preferences to <html> immediately (no reload), and remember them. */
export function applyPrefs(p: {
  locale?: Locale;
  colorTheme?: ColorTheme;
  theme?: Mode;
  fontScale?: FontScale;
}): void {
  const html = document.documentElement;
  if (p.colorTheme) {
    html.dataset.color = p.colorTheme;
    writePrefCookie(PREF_COOKIES.color, p.colorTheme);
  }
  if (p.theme) {
    html.dataset.mode = p.theme;
    writePrefCookie(PREF_COOKIES.mode, p.theme);
  }
  if (p.fontScale) {
    html.dataset.scale = p.fontScale;
    writePrefCookie(PREF_COOKIES.scale, p.fontScale);
  }
  if (p.locale) writePrefCookie(PREF_COOKIES.locale, p.locale);
}
