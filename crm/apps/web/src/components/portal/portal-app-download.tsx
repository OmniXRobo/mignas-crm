'use client';

import { Download, Smartphone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Card } from '../ui/card';

/**
 * The client app for Android, served from public/downloads. When a new version is signed, replace
 * that file and update `version` and `sizeMb` here (see mobile-portal/README.md).
 */
export const ANDROID_APP = { href: '/downloads/android-app.apk', version: '1.1', sizeMb: 4.8 };

/** Set by the Android app on every page it opens, so the app never offers itself. */
const IN_APP = /OmniXPortalApp\//;
const IOS = /iPhone|iPad|iPod/;

const noSubscribe = () => () => undefined;
const offered = () => !IN_APP.test(navigator.userAgent) && !IOS.test(navigator.userAgent);
const notOnServer = () => false;

/**
 * "App for Android" card on the client's home page: one download button and plain-language install
 * steps. Hidden inside the app itself and on iPhones and iPads, which can't install it.
 */
export function PortalAppDownload() {
  const t = useTranslations('portalApp');
  // Hidden in the server render; the browser decides from its user agent once it hydrates.
  const show = useSyncExternalStore(noSubscribe, offered, notOnServer);
  if (!show) return null;

  return (
    <Card
      id="android-app"
      className="flex scroll-mt-20 flex-col gap-5 border-primary/50 md:flex-row md:items-start"
    >
      <div className="flex flex-col gap-4 md:w-72 md:shrink-0">
        <div className="flex items-center gap-4">
          <span
            className="px-orb px-bob size-14 shrink-0"
            style={{ ['--c1' as string]: '#10b981', ['--c2' as string]: '#2f7bff' }}
          >
            <Smartphone className="size-7" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{t('title')}</h2>
            <p className="text-sm text-muted">{t('intro')}</p>
          </div>
        </div>
        <a
          href={ANDROID_APP.href}
          download
          className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-primary px-5 text-base font-semibold text-primary-fg"
        >
          <Download className="size-5" aria-hidden />
          {t('download')}
        </a>
        <p className="text-xs text-muted">
          {t('fileInfo', { version: ANDROID_APP.version, size: ANDROID_APP.sizeMb })}
        </p>
      </div>
      <div className="flex-1">
        <h3 className="font-semibold">{t('howTitle')}</h3>
        <ol className="mt-2 flex list-decimal flex-col gap-1.5 ps-5 text-sm">
          <li>{t('step1')}</li>
          <li>{t('step2')}</li>
          <li>{t('step3')}</li>
          <li>{t('step4')}</li>
          <li>{t('step5')}</li>
          <li>{t('step6')}</li>
        </ol>
        <p className="mt-3 text-xs text-muted">{t('computer')}</p>
      </div>
    </Card>
  );
}
