'use client';

import { Moon, Sun } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { applyPrefs } from '@/lib/prefs';

function isDark(): boolean {
  const mode = document.documentElement.dataset.mode;
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/**
 * One tap between light and dark (item 20). Applies at once and is remembered on this device;
 * `onChange` lets the staff app also save it to the profile.
 */
export function ThemeToggle({ onChange }: { onChange?: (mode: 'light' | 'dark') => void }) {
  const t = useTranslations('common');
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => {
    setDark(isDark());
  }, []);
  const next = dark ? 'light' : 'dark';
  return (
    <button
      type="button"
      onClick={() => {
        applyPrefs({ theme: next });
        setDark(!dark);
        onChange?.(next);
      }}
      className="rounded-md p-2 text-muted hover:bg-surface2"
      aria-label={dark ? t('lightMode') : t('darkMode')}
      title={dark ? t('lightMode') : t('darkMode')}
    >
      {dark ? <Sun className="size-5" aria-hidden /> : <Moon className="size-5" aria-hidden />}
    </button>
  );
}
