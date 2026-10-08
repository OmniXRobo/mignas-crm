import { getTranslations } from 'next-intl/server';
import { Card } from '@/components/ui/card';

const SECTIONS = ['collect', 'use', 'whatsapp', 'share', 'keep', 'rights', 'contact'] as const;

export default async function PrivacyPage() {
  const t = await getTranslations('privacy');
  return (
    <Card className="space-y-6 p-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted">{t('updated')}</p>
        <p>{t('intro')}</p>
      </div>
      {SECTIONS.map((s) => (
        <section key={s} className="space-y-2">
          <h2 className="text-lg font-semibold">{t(`${s}.title`)}</h2>
          <p className="leading-relaxed whitespace-pre-line">{t(`${s}.body`)}</p>
        </section>
      ))}
    </Card>
  );
}
