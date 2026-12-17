'use client';

import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

const REMOTE_IMAGE = /<img\b[^>]*\bsrc\s*=\s*["']?\s*https?:/i;

/**
 * A received message's HTML in a sandbox: no scripts, forms or same-origin access, so the mail
 * can never act on the CRM. Remote pictures (often trackers) stay off until the person asks;
 * links open in a new tab. Mail is written for a white page, so it keeps one in dark mode too.
 */
export function MailFrame({ html, title }: { html: string; title: string }) {
  const t = useTranslations('email');
  const [images, setImages] = useState(false);
  const hasRemote = REMOTE_IMAGE.test(html);
  const doc = useMemo(() => {
    const img = images ? 'data: https: http:' : 'data:';
    // With pictures off, remote ones are not even asked for (the policy above blocks them too).
    const body = images
      ? html
      : html.replace(/(<img\b[^>]*?\s)src(\s*=\s*["']?\s*https?:)/gi, '$1data-blocked-src$2');
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:"><base target="_blank"><style>html,body{background:#fff;color:#111;margin:0}body{padding:16px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${body}</body></html>`;
  }, [html, images]);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {hasRemote && !images ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface2 px-3 py-2 text-sm">
          <span className="text-muted">{t('imagesHidden')}</span>
          <button
            type="button"
            className="font-medium text-link"
            onClick={() => {
              setImages(true);
            }}
          >
            {t('showImages')}
          </button>
        </div>
      ) : null}
      <iframe
        title={title}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        srcDoc={doc}
        className="min-h-[24rem] w-full flex-1 rounded-lg border border-line bg-white"
      />
    </div>
  );
}
