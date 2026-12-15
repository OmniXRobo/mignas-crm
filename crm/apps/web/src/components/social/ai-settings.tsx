'use client';

import {
  GEMINI_DEFAULT_MODEL,
  GEMINI_FREE_TIER_MODELS,
  isGeminiFreeTierModel,
  OPENAI_IMAGE_MODELS,
  OPENAI_TEXT_MODELS,
  SOCIAL_AI_DEFAULTS,
  type SocialAiSettingsView,
  type SocialAiTestView,
  type SocialAiUsageView,
  type SocialTextProvider,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageUp, PlugZap, Sparkles, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiError, api, upload } from '@/lib/api';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';

function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.problem.errors?.find((e) => e.path === path || e.path.startsWith(`${path}.`))
    ?.message;
}

const OTHER = '__other__';

/**
 * AI settings (ADR 0061): the provider and models for captions and pictures (OpenAI recommended,
 * Google Gemini, Anthropic), API keys kept encrypted and never shown again, the company details
 * and logo the AI reuses, a connection test and this month's usage with its estimated cost.
 */
export function AiSettingsCard({ ai, bare = false }: { ai: SocialAiSettingsView; bare?: boolean }) {
  const t = useTranslations('socialSimple');
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({
    textProvider: ai.textProvider,
    textModel: ai.textModel,
    imageModel: ai.imageModel,
    imageProvider: ai.imageProvider,
    brandVoice: ai.brandVoice,
    imageStyle: ai.imageStyle,
    language: ai.language,
    hashtags: ai.hashtags,
    prepareHours: ai.prepareHours,
  });
  const [brand, setBrand] = useState({
    companyName: ai.brand.companyName,
    website: ai.brand.website,
    whatsapp: ai.brand.whatsappNumbers.join(', '),
    contactLine: ai.brand.contactLine,
  });
  const [keys, setKeys] = useState({ anthropicKey: '', openaiKey: '', geminiKey: '' });
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
  };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['social'] });
  };
  const save = useMutation({
    mutationFn: () =>
      api<SocialAiSettingsView>('/social/setup/ai', {
        method: 'PUT',
        body: {
          ...form,
          ...Object.fromEntries(Object.entries(keys).filter(([, v]) => v.trim())),
          brand: {
            companyName: brand.companyName,
            website: brand.website,
            whatsappNumbers: brand.whatsapp
              .split(/[,;\n]/)
              .map((n) => n.trim())
              .filter(Boolean),
            contactLine: brand.contactLine,
          },
        },
      }),
    onSuccess: () => {
      setKeys({ anthropicKey: '', openaiKey: '', geminiKey: '' });
      toast(t('ai.saved'), 'success');
      refresh();
    },
  });
  const test = useMutation({
    mutationFn: (what: 'text' | 'image') =>
      api<SocialAiTestView>('/social/setup/ai/test', { body: { what } }),
    onSuccess: refresh,
  });
  const usage = useQuery({
    queryKey: ['social', 'ai', 'usage'],
    queryFn: () => api<SocialAiUsageView>('/social/setup/ai/usage'),
  });
  const logo = useMutation({
    mutationFn: (file: File | null) => {
      if (!file) return api<SocialAiSettingsView>('/social/setup/ai/logo', { method: 'DELETE' });
      const f = new FormData();
      f.set('file', file);
      return upload<SocialAiSettingsView>('/social/setup/ai/logo', f);
    },
    onSuccess: () => {
      setLogoStamp(Date.now());
      refresh();
    },
  });
  const [logoStamp, setLogoStamp] = useState(0);
  const textModels =
    form.textProvider === 'openai'
      ? OPENAI_TEXT_MODELS
      : form.textProvider === 'gemini'
        ? GEMINI_FREE_TIER_MODELS
        : null;
  const textIsListed = textModels?.some((m) => m.id === form.textModel) ?? false;
  const imageIsListed = OPENAI_IMAGE_MODELS.some((m) => m.id === form.imageModel);
  type KeyName = 'anthropicKey' | 'openaiKey' | 'geminiKey';
  const keyFor = (p: SocialTextProvider): KeyName =>
    p === 'openai' ? 'openaiKey' : p === 'gemini' ? 'geminiKey' : 'anthropicKey';
  const has = {
    anthropicKey: ai.hasAnthropicKey,
    openaiKey: ai.hasOpenaiKey,
    geminiKey: ai.hasGeminiKey,
  };
  const keyField = (k: 'anthropicKey' | 'openaiKey' | 'geminiKey') => (
    <Field
      key={k}
      label={t(`ai.key.${k}`)}
      hint={has[k] ? t('ai.keySaved') : t('ai.keyMissing')}
      error={fieldError(save.error, k)}
    >
      {(p) => (
        <Input
          {...p}
          type="password"
          dir="ltr"
          autoComplete="off"
          value={keys[k]}
          onChange={(e) => {
            setKeys((x) => ({ ...x, [k]: e.target.value }));
          }}
        />
      )}
    </Field>
  );
  const neededKeys: KeyName[] = [
    ...new Set([
      keyFor(form.textProvider),
      ...(form.imageProvider === 'openai' ? (['openaiKey'] as const) : []),
    ]),
  ];

  const body = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-1">
        <Badge tone={ai.ready.text ? 'success' : 'warning'}>
          {ai.ready.text ? t('ai.textReady') : t('ai.textNotReady')}
        </Badge>
        <Badge tone={ai.imageProvider === 'none' || ai.ready.image ? 'success' : 'warning'}>
          {ai.imageProvider === 'none'
            ? t('ai.imageOff')
            : ai.ready.image
              ? t('ai.imageReady')
              : t('ai.imageNotReady')}
        </Badge>
      </div>
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <h3 className="font-medium md:col-span-2">{t('ai.textSection')}</h3>
        <Field label={t('ai.provider')}>
          {(p) => (
            <Select
              {...p}
              value={form.textProvider}
              onChange={(e) => {
                const next = e.target.value as SocialTextProvider;
                set('textProvider', next);
                if (next === 'gemini' && !isGeminiFreeTierModel(form.textModel))
                  set('textModel', GEMINI_DEFAULT_MODEL);
                if (next === 'openai') set('textModel', SOCIAL_AI_DEFAULTS.textModel);
                if (next === 'anthropic') set('textModel', 'claude-sonnet-5-5');
              }}
            >
              <option value="openai">{t('ai.providers.openai')}</option>
              <option value="gemini">{t('ai.providers.gemini')}</option>
              <option value="anthropic">{t('ai.providers.anthropic')}</option>
            </Select>
          )}
        </Field>
        <Field
          label={t('ai.textModel')}
          hint={form.textProvider === 'openai' ? t('ai.textModelHint') : undefined}
          error={fieldError(save.error, 'textModel')}
        >
          {(p) =>
            textModels ? (
              <div className="flex flex-col gap-2">
                <Select
                  {...p}
                  dir="ltr"
                  value={textIsListed ? form.textModel : OTHER}
                  onChange={(e) => {
                    set('textModel', e.target.value === OTHER ? '' : e.target.value);
                  }}
                >
                  {textModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {form.textProvider === 'openai' ? (
                    <option value={OTHER}>{t('ai.otherModel')}</option>
                  ) : null}
                </Select>
                {!textIsListed && form.textProvider === 'openai' ? (
                  <Input
                    dir="ltr"
                    aria-label={t('ai.textModel')}
                    placeholder="gpt-…"
                    value={form.textModel}
                    onChange={(e) => {
                      set('textModel', e.target.value);
                    }}
                  />
                ) : null}
              </div>
            ) : (
              <Input
                {...p}
                dir="ltr"
                value={form.textModel}
                onChange={(e) => {
                  set('textModel', e.target.value);
                }}
              />
            )
          }
        </Field>
        <h3 className="font-medium md:col-span-2">{t('ai.imageSection')}</h3>
        <Field label={t('ai.imageProvider')} hint={t('ai.imageProviderHint')}>
          {(p) => (
            <Select
              {...p}
              value={form.imageProvider}
              onChange={(e) => {
                set('imageProvider', e.target.value as 'none' | 'openai');
              }}
            >
              <option value="openai">{t('ai.imageOn')}</option>
              <option value="none">{t('ai.imageOffOption')}</option>
            </Select>
          )}
        </Field>
        {form.imageProvider === 'openai' ? (
          <Field label={t('ai.imageModel')} error={fieldError(save.error, 'imageModel')}>
            {(p) => (
              <div className="flex flex-col gap-2">
                <Select
                  {...p}
                  dir="ltr"
                  value={imageIsListed ? form.imageModel : OTHER}
                  onChange={(e) => {
                    set('imageModel', e.target.value === OTHER ? '' : e.target.value);
                  }}
                >
                  {OPENAI_IMAGE_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  <option value={OTHER}>{t('ai.otherModel')}</option>
                </Select>
                {!imageIsListed ? (
                  <Input
                    dir="ltr"
                    aria-label={t('ai.imageModel')}
                    placeholder="gpt-image-…"
                    value={form.imageModel}
                    onChange={(e) => {
                      set('imageModel', e.target.value);
                    }}
                  />
                ) : null}
              </div>
            )}
          </Field>
        ) : (
          <div />
        )}
        <h3 className="font-medium md:col-span-2">{t('ai.keysSection')}</h3>
        <p className="-mt-2 text-xs text-muted md:col-span-2">{t('ai.keysHelp')}</p>
        {neededKeys.map((k) => keyField(k))}

        <h3 className="font-medium md:col-span-2">{t('ai.brandSection')}</h3>
        <p className="-mt-2 text-xs text-muted md:col-span-2">{t('ai.brandHelp')}</p>
        <Field label={t('ai.companyName')}>
          {(p) => (
            <Input
              {...p}
              dir="auto"
              maxLength={120}
              value={brand.companyName}
              onChange={(e) => {
                setBrand((b) => ({ ...b, companyName: e.target.value }));
              }}
            />
          )}
        </Field>
        <Field label={t('ai.website')} error={fieldError(save.error, 'brand.website')}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              type="url"
              placeholder="https://"
              value={brand.website}
              onChange={(e) => {
                setBrand((b) => ({ ...b, website: e.target.value }));
              }}
            />
          )}
        </Field>
        <Field
          label={t('ai.whatsappNumbers')}
          hint={t('ai.whatsappHint')}
          error={fieldError(save.error, 'brand.whatsappNumbers')}
        >
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              placeholder="+971 50 000 0000, +971 55 000 0000"
              value={brand.whatsapp}
              onChange={(e) => {
                setBrand((b) => ({ ...b, whatsapp: e.target.value }));
              }}
            />
          )}
        </Field>
        <Field label={t('ai.contactLine')}>
          {(p) => (
            <Input
              {...p}
              dir="auto"
              maxLength={300}
              value={brand.contactLine}
              onChange={(e) => {
                setBrand((b) => ({ ...b, contactLine: e.target.value }));
              }}
            />
          )}
        </Field>
        <div className="flex flex-col gap-2 md:col-span-2">
          <span className="text-sm font-medium">{t('ai.logo')}</span>
          <div className="flex flex-wrap items-center gap-3">
            {ai.hasLogo ? (
              <img
                src={`/api/v1/social/setup/ai/logo?v=${String(logoStamp)}`}
                alt={t('ai.logo')}
                className="size-16 rounded-lg border border-line bg-surface2 object-contain"
              />
            ) : (
              <p className="text-sm text-muted">{t('ai.noLogo')}</p>
            )}
            <label
              className={cn(
                'inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface2 px-3 text-sm',
                logo.isPending && 'opacity-60',
              )}
            >
              <ImageUp className="size-4" aria-hidden />
              {ai.hasLogo ? t('ai.replaceLogo') : t('ai.uploadLogo')}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) logo.mutate(f);
                  e.target.value = '';
                }}
              />
            </label>
            {ai.hasLogo ? (
              <Button
                size="sm"
                variant="ghost"
                busy={logo.isPending}
                onClick={() => {
                  logo.mutate(null);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
                {t('ai.removeLogo')}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted">{t('ai.logoHint')}</p>
          <ProblemNote error={logo.error} />
        </div>
        <div className="md:col-span-2">
          <Field label={t('ai.brandVoice')} hint={t('ai.brandVoiceHint')}>
            {(p) => (
              <textarea
                {...p}
                rows={3}
                maxLength={3000}
                dir="auto"
                value={form.brandVoice}
                onChange={(e) => {
                  set('brandVoice', e.target.value);
                }}
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
              />
            )}
          </Field>
        </div>
        <Field label={t('ai.imageStyle')} hint={t('ai.imageStyleHint')}>
          {(p) => (
            <Input
              {...p}
              maxLength={1000}
              dir="auto"
              value={form.imageStyle}
              onChange={(e) => {
                set('imageStyle', e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('ai.language')}>
          {(p) => (
            <Select
              {...p}
              value={form.language}
              onChange={(e) => {
                set('language', e.target.value as 'en' | 'ar' | 'both');
              }}
            >
              <option value="en">{t('ai.lang.en')}</option>
              <option value="ar">{t('ai.lang.ar')}</option>
              <option value="both">{t('ai.lang.both')}</option>
            </Select>
          )}
        </Field>
        <Field label={t('ai.hashtags')}>
          {(p) => (
            <Input
              {...p}
              maxLength={500}
              dir="auto"
              value={form.hashtags}
              onChange={(e) => {
                set('hashtags', e.target.value);
              }}
            />
          )}
        </Field>
        {save.error && !(save.error instanceof ApiError && save.error.problem.errors?.length) ? (
          <div className="md:col-span-2">
            <ProblemNote error={save.error} />
          </div>
        ) : null}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" busy={save.isPending}>
            {t('ai.save')}
          </Button>
        </div>
      </form>

      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <h3 className="font-medium">{t('ai.testSection')}</h3>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            busy={test.isPending && test.variables === 'text'}
            onClick={() => {
              test.mutate('text');
            }}
          >
            <PlugZap className="size-4" aria-hidden />
            {t('ai.testText')}
          </Button>
          {ai.imageProvider === 'openai' ? (
            <Button
              size="sm"
              variant="secondary"
              busy={test.isPending && test.variables === 'image'}
              onClick={() => {
                test.mutate('image');
              }}
            >
              <PlugZap className="size-4" aria-hidden />
              {t('ai.testImage')}
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted">{t('ai.testHint')}</p>
        {test.data ? (
          <p
            className={test.data.ok ? 'text-sm text-success' : 'text-sm text-danger'}
            role="status"
          >
            {test.data.provider} · {test.data.model}: {test.data.message}
          </p>
        ) : null}
        <ProblemNote error={test.error} />
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <h3 className="font-medium">{t('ai.usageSection')}</h3>
        {usage.data ? (
          usage.data.rows.length === 0 ? (
            <p className="text-sm text-muted">{t('ai.noUsage')}</p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-start text-xs text-muted">
                      <th className="py-1 text-start font-medium">{t('ai.usageModel')}</th>
                      <th className="py-1 text-end font-medium">{t('ai.usageCalls')}</th>
                      <th className="py-1 text-end font-medium">{t('ai.usageTokens')}</th>
                      <th className="py-1 text-end font-medium">{t('ai.usageImages')}</th>
                      <th className="py-1 text-end font-medium">{t('ai.usageCost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.data.rows.map((r) => (
                      <tr
                        key={`${r.provider}-${r.model}-${r.kind}`}
                        className="border-t border-line"
                      >
                        <td className="py-1" dir="ltr">
                          {r.model}
                        </td>
                        <td className="py-1 text-end tabular-nums">{r.calls}</td>
                        <td className="py-1 text-end tabular-nums">
                          {(r.inputTokens + r.outputTokens).toLocaleString()}
                        </td>
                        <td className="py-1 text-end tabular-nums">{r.images}</td>
                        <td className="py-1 text-end tabular-nums" dir="ltr">
                          {r.costUsd === null ? '—' : `$${r.costUsd.toFixed(4)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-sm font-medium" dir="auto">
                {t('ai.usageTotal', { usd: usage.data.totalUsd.toFixed(2) })}
              </p>
              {usage.data.partial ? (
                <p className="text-xs text-warning">{t('ai.usagePartial')}</p>
              ) : null}
            </>
          )
        ) : null}
        <p className="text-xs text-muted">{t('ai.usageHint')}</p>
      </div>
    </div>
  );
  if (bare) return body;
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Sparkles className="size-5" aria-hidden />
        {t('ai.title')}
      </h2>
      <p className="text-sm text-muted">{t('ai.cardHelp')}</p>
      {body}
    </Card>
  );
}
