/**
 * Design tokens: the single source of truth for colour. `scripts/build-css.ts` turns this into
 * CSS custom properties; `tokens.test.ts` proves every text pairing meets WCAG AA.
 * Documented in docs/ui/DESIGN_TOKENS.md. Default theme: Mignas Navy and Gold (key 'classic-green', kept for saved preferences).
 */
export const COLOR_THEMES = ['classic-green', 'green-gold', 'emerald-amber', 'teal-coral'] as const;
export type ColorTheme = (typeof COLOR_THEMES)[number];
export const DEFAULT_COLOR_THEME: ColorTheme = 'classic-green';

export interface Palette {
  /** Page background behind cards. */
  bg: string;
  /** Cards, panels, chat list. */
  surface: string;
  /** Hover, selected rows, inputs, headers. */
  surface2: string;
  line: string;
  text: string;
  muted: string;
  primary: string;
  primaryFg: string;
  /** Unread badges, progress, highlights. */
  accent: string;
  accentFg: string;
  link: string;
  ring: string;
  rail: string;
  railFg: string;
  railActive: string;
  railActiveFg: string;
  /** Chat */
  wall: string;
  doodle: string;
  bubbleIn: string;
  bubbleOut: string;
  /** Time and sender on outgoing bubbles. */
  bubbleOutMuted: string;
  note: string;
  noteBorder: string;
  noteText: string;
  tick: string;
  /** Semantic */
  success: string;
  warning: string;
  danger: string;
  dangerFg: string;
  info: string;
}

const LIGHT_SEMANTIC = {
  success: '#166534',
  warning: '#92400E',
  danger: '#B91C1C',
  dangerFg: '#FFFFFF',
  info: '#1D4ED8',
};
const DARK_SEMANTIC = {
  success: '#4ADE80',
  warning: '#FBBF24',
  danger: '#F87171',
  dangerFg: '#111827',
  info: '#60A5FA',
};

export const THEMES: Record<ColorTheme, { label: string; light: Palette; dark: Palette }> = {
  'classic-green': {
    label: 'Mignas Navy and Gold',
    light: {
      bg: '#F5F6F8',
      surface: '#FFFFFF',
      surface2: '#EEF1F6',
      line: '#DDE2EA',
      text: '#0F1B2D',
      muted: '#52607A',
      primary: '#0B2A5B',
      primaryFg: '#FFFFFF',
      accent: '#C9A24A',
      accentFg: '#0F1B2D',
      link: '#1D4E9E',
      ring: '#0B2A5B',
      rail: '#EEF1F6',
      railFg: '#52607A',
      railActive: '#F3E7C6',
      railActiveFg: '#0B2A5B',
      wall: '#F2EEE4',
      doodle: 'rgb(11 42 91 / 0.05)',
      bubbleIn: '#FFFFFF',
      bubbleOut: '#E3EAF6',
      bubbleOutMuted: '#52607A',
      note: '#FFF6D6',
      noteBorder: '#E9C46A',
      noteText: '#0F1B2D',
      tick: '#1D6FD1',
      ...LIGHT_SEMANTIC,
    },
    dark: {
      bg: '#0A1220',
      surface: '#0F1A2C',
      surface2: '#18263D',
      line: '#263652',
      text: '#E8ECF3',
      muted: '#94A3BA',
      primary: '#D4B062',
      primaryFg: '#0A1220',
      accent: '#D4B062',
      accentFg: '#0A1220',
      link: '#E0C27A',
      ring: '#D4B062',
      rail: '#18263D',
      railFg: '#AEB9CB',
      railActive: '#2E2814',
      railActiveFg: '#E8ECF3',
      wall: '#0A1220',
      doodle: 'rgb(255 255 255 / 0.035)',
      bubbleIn: '#18263D',
      bubbleOut: '#1B3A6B',
      bubbleOutMuted: '#C3CDE0',
      note: '#3B3217',
      noteBorder: '#E9C46A',
      noteText: '#F5EBD7',
      tick: '#6FB4F0',
      ...DARK_SEMANTIC,
    },
  },
  'green-gold': {
    label: 'Green and Gold',
    light: {
      bg: '#F5F7F6',
      surface: '#FFFFFF',
      surface2: '#EEF6F3',
      line: '#DDE6E2',
      text: '#111B21',
      muted: '#51615D',
      primary: '#008069',
      primaryFg: '#FFFFFF',
      accent: '#D4AA6B',
      accentFg: '#111B21',
      link: '#00735E',
      ring: '#008069',
      rail: '#0B3D34',
      railFg: '#CFE3DD',
      railActive: '#D4AA6B',
      railActiveFg: '#111B21',
      wall: '#F3EFE6',
      doodle: 'rgb(11 61 52 / 0.06)',
      bubbleIn: '#FFFFFF',
      bubbleOut: '#D9FDD3',
      bubbleOutMuted: '#51615D',
      note: '#F5EBD7',
      noteBorder: '#D4AA6B',
      noteText: '#0B3D34',
      tick: '#027EB5',
      ...LIGHT_SEMANTIC,
    },
    dark: {
      bg: '#0B141A',
      surface: '#111B21',
      surface2: '#202C33',
      line: '#2A3942',
      text: '#E9EDEF',
      muted: '#8696A0',
      primary: '#00A884',
      primaryFg: '#111B21',
      accent: '#E8C77E',
      accentFg: '#111B21',
      link: '#00A884',
      ring: '#E8C77E',
      rail: '#000000',
      railFg: '#AEBAC1',
      railActive: '#E8C77E',
      railActiveFg: '#111B21',
      wall: '#0B141A',
      doodle: 'rgb(232 199 126 / 0.05)',
      bubbleIn: '#202C33',
      bubbleOut: '#005C4B',
      bubbleOutMuted: '#C5D6D1',
      note: '#3A2F17',
      noteBorder: '#E8C77E',
      noteText: '#F5EBD7',
      tick: '#53BDEB',
      ...DARK_SEMANTIC,
    },
  },
  'emerald-amber': {
    label: 'Emerald and Amber',
    light: {
      bg: '#F7F7F4',
      surface: '#FFFFFF',
      surface2: '#ECFDF5',
      line: '#E2E5E0',
      text: '#111827',
      muted: '#4B5563',
      primary: '#047857',
      primaryFg: '#FFFFFF',
      accent: '#F59E0B',
      accentFg: '#1F2937',
      link: '#047857',
      ring: '#047857',
      rail: '#064E3B',
      railFg: '#D1FAE5',
      railActive: '#FBBF24',
      railActiveFg: '#1F2937',
      wall: '#F7F5EF',
      doodle: 'rgb(6 78 59 / 0.05)',
      bubbleIn: '#FFFFFF',
      bubbleOut: '#DCFCE7',
      bubbleOutMuted: '#4B5563',
      note: '#FEF3C7',
      noteBorder: '#F59E0B',
      noteText: '#1F2937',
      tick: '#047857',
      ...LIGHT_SEMANTIC,
    },
    dark: {
      bg: '#0B1310',
      surface: '#0F1B17',
      surface2: '#16302A',
      line: '#1E2B27',
      text: '#E5E7EB',
      muted: '#9CA3AF',
      primary: '#34D399',
      primaryFg: '#111827',
      accent: '#FBBF24',
      accentFg: '#111827',
      link: '#34D399',
      ring: '#FBBF24',
      rail: '#03251C',
      railFg: '#9CA3AF',
      railActive: '#FBBF24',
      railActiveFg: '#111827',
      wall: '#0A1512',
      doodle: 'rgb(251 191 36 / 0.04)',
      bubbleIn: '#1A2622',
      bubbleOut: '#14532D',
      bubbleOutMuted: '#C5D6D1',
      note: '#3A2A0A',
      noteBorder: '#FBBF24',
      noteText: '#FEF3C7',
      tick: '#34D399',
      ...DARK_SEMANTIC,
    },
  },
  'teal-coral': {
    label: 'Teal and Coral',
    light: {
      bg: '#F4F7F6',
      surface: '#FFFFFF',
      surface2: '#F0FDFA',
      line: '#E2E8E6',
      text: '#111827',
      muted: '#4B5563',
      primary: '#0F766E',
      primaryFg: '#FFFFFF',
      accent: '#C2410C',
      accentFg: '#FFFFFF',
      link: '#0F766E',
      ring: '#0F766E',
      rail: '#134E4A',
      railFg: '#CCFBF1',
      railActive: '#FF8A65',
      railActiveFg: '#111827',
      wall: '#F2F5F4',
      doodle: 'rgb(19 78 74 / 0.05)',
      bubbleIn: '#FFFFFF',
      bubbleOut: '#CCFBF1',
      bubbleOutMuted: '#4B5563',
      note: '#FFEDD5',
      noteBorder: '#FB923C',
      noteText: '#1F2937',
      tick: '#0F766E',
      ...LIGHT_SEMANTIC,
    },
    dark: {
      bg: '#0B1416',
      surface: '#0F1C1E',
      surface2: '#173133',
      line: '#1D2D2F',
      text: '#E5E7EB',
      muted: '#9CA3AF',
      primary: '#5EEAD4',
      primaryFg: '#0B1416',
      accent: '#FF8A65',
      accentFg: '#111827',
      link: '#5EEAD4',
      ring: '#FF8A65',
      rail: '#061F1E',
      railFg: '#9CA3AF',
      railActive: '#FF8A65',
      railActiveFg: '#111827',
      wall: '#081113',
      doodle: 'rgb(94 234 212 / 0.04)',
      bubbleIn: '#182527',
      bubbleOut: '#134E4A',
      bubbleOutMuted: '#C5D6D1',
      note: '#3A1F14',
      noteBorder: '#FF8A65',
      noteText: '#FFEDD5',
      tick: '#5EEAD4',
      ...DARK_SEMANTIC,
    },
  },
};

/** Pairs that carry text (4.5:1) or essential non-text UI (3:1). Checked in tokens.test.ts. */
export const TEXT_PAIRS: [fg: keyof Palette, bg: keyof Palette][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface2'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['muted', 'surface2'],
  ['primaryFg', 'primary'],
  ['accentFg', 'accent'],
  ['link', 'surface'],
  ['link', 'bg'],
  ['railFg', 'rail'],
  ['railActiveFg', 'railActive'],
  ['text', 'bubbleIn'],
  ['text', 'bubbleOut'],
  ['muted', 'bubbleIn'],
  ['bubbleOutMuted', 'bubbleOut'],
  ['noteText', 'note'],
  ['text', 'wall'],
  ['danger', 'surface'],
  ['success', 'surface'],
  ['warning', 'surface'],
  ['info', 'surface'],
  // Badges draw status colours and links on the secondary surface.
  ['danger', 'surface2'],
  ['success', 'surface2'],
  ['warning', 'surface2'],
  ['link', 'surface2'],
  ['dangerFg', 'danger'],
];
export const UI_PAIRS: [fg: keyof Palette, bg: keyof Palette][] = [
  ['ring', 'surface'],
  ['ring', 'bg'],
  ['tick', 'bubbleOut'],
  ['primary', 'surface'],
];

const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function paletteToCss(p: Palette): string {
  return Object.entries(p)
    .map(([k, v]) => `  --fd-${kebab(k)}: ${v};`)
    .join('\n');
}
