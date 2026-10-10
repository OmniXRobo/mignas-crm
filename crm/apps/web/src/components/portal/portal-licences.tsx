'use client';

import type { LicenceView, ProductView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText, KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useDates } from '@/lib/format';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { CopyButton } from './portal-checkout';
import { Icon3D } from './icon-3d';
import { portalApi, QueryState } from './portal-shell';
import { fileUrl } from './portal-store';

const TONE = { active: 'success', expired: 'warning', revoked: 'danger' } as const;

/** The client's licences: key to copy, expiry, EA model, presets and install guide (item 1). */
export function PortalLicences() {
  const t = useTranslations('licences');
  const ts = useTranslations('store');
  const { dateTime } = useDates();
  const licences = useQuery({
    queryKey: ['portal', 'licences'],
    queryFn: () => portalApi<LicenceView[]>('/portal/store/licences'),
  });
  const products = useQuery({
    queryKey: ['portal', 'products'],
    queryFn: () => portalApi<ProductView[]>('/portal/store/products'),
  });
  const byId = new Map(products.data?.map((p) => [p.id, p]));

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="flex items-center gap-3 text-2xl font-semibold">
          <Icon3D icon={KeyRound} tone="gold" size="sm" />
          <span>{t('title')}</span>
        </h1>
        <p className="text-sm text-muted">{t('help')}</p>
      </div>
      <QueryState
        query={licences}
        empty={
          licences.data?.length === 0 ? (
            <p className="text-muted">
              {t.rich('empty', {
                link: (c) => (
                  <Link href="/store" className="text-link underline">
                    {c}
                  </Link>
                ),
              })}
            </p>
          ) : undefined
        }
      >
        <div className="grid gap-4 lg:grid-cols-2">
          {licences.data?.map((l) => {
            const p = byId.get(l.product.id);
            const files =
              p?.files.filter(
                (f) => f.kind === 'guide' || f.kind === 'preset' || f.kind === 'ea',
              ) ?? [];
            return (
              <Card key={l.id} className="flex flex-col gap-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="font-semibold">{l.product.name}</h2>
                    <p className="text-sm text-muted">{ts('model', { model: l.product.model })}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <Badge tone={TONE[l.status]}>{t(`status.${l.status}`)}</Badge>
                    {l.source === 'ib' ? <Badge tone="primary">{t('ib')}</Badge> : null}
                  </div>
                </div>

                <div>
                  <p className="text-xs text-muted">{t('key')}</p>
                  {l.key ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <code
                        className="rounded bg-surface2 px-2 py-1 font-mono text-sm tracking-wide break-all"
                        dir="ltr"
                      >
                        {l.key}
                      </code>
                      <CopyButton value={l.key} label={t('copyKey')} />
                    </div>
                  ) : (
                    <p className="text-sm">
                      <code dir="ltr">{l.keyPrefix}…</code> · {t('legacy')}
                    </p>
                  )}
                </div>

                <dl className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <dt className="text-xs text-muted">{t('plan')}</dt>
                    <dd>{l.period ? ts(`period.${l.period}`) : '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">{t('expires')}</dt>
                    <dd>{l.expiresAt ? dateTime(l.expiresAt) : t('never')}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">{t('account')}</dt>
                    <dd dir="ltr" className="text-start">
                      {l.accountLogin ?? t('anyAccount')}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted">{t('since')}</dt>
                    <dd>{dateTime(l.startsAt)}</dd>
                  </div>
                </dl>

                <div className="flex flex-wrap gap-x-4 gap-y-2 border-t border-line pt-3 text-sm">
                  {p?.hasInstallGuide ? (
                    <a
                      href={`/api/v1/portal/store/products/${l.product.id}/install-guide`}
                      className="inline-flex items-center gap-1 text-link hover:underline"
                    >
                      <FileText className="size-4" aria-hidden />
                      {t('installGuide')}
                    </a>
                  ) : null}
                  {l.status === 'active'
                    ? files.map((f) => (
                        <a
                          key={f.id}
                          href={fileUrl(f.id, true)}
                          className="inline-flex items-center gap-1 text-link hover:underline"
                        >
                          <Download className="size-4" aria-hidden />
                          {f.kind === 'preset'
                            ? t('preset')
                            : f.kind === 'guide'
                              ? t('guidePdf')
                              : t('eaFile')}
                          : {f.fileName}
                        </a>
                      ))
                    : null}
                  {l.status !== 'revoked' && l.period !== 'lifetime' && l.source !== 'ib' ? (
                    <Link href="/store" className="ms-auto text-link hover:underline">
                      {t('renew')}
                    </Link>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      </QueryState>
    </div>
  );
}
