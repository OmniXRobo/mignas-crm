import { decryptField, type Keyring, type PrismaClient } from '@flydesk/db';
import { LEAD_PAGE_TOKEN_CONTEXT } from '../leads/leads.js';

/**
 * Reads the business's Meta campaigns, ad sets, ads (Marketing API, `ads_read`) and Instant Forms
 * (Pages API, `leadgen_forms` with each connected Page's token) into `meta_ad_catalog`, for
 * choosing them in campaign mappings and naming the ad of a lead that only carries its id
 * (ADR 0052, docs/integrations/meta-lead-routing.md). Nothing is changed at Meta.
 */

export const META_ADS_SETTINGS_KEY = 'lead_routing.meta_ads';
export const META_ADS_TOKEN_CONTEXT = 'lead_routing.meta_ads_token';

export interface StoredMetaAds {
  adAccountIds: string[];
  tokenEnc: string | null;
  syncedAt: string | null;
  error: string | null;
}

export interface MetaSyncDeps {
  prisma: PrismaClient;
  keyring: Keyring;
  graphBase: string;
  graphVersion: string;
  fetch?: typeof fetch;
}

interface Row {
  id: string;
  name?: string;
  status?: string;
  effective_status?: string;
  campaign_id?: string;
  adset_id?: string;
}

async function readAll(
  deps: MetaSyncDeps,
  token: string,
  path: string,
  fields: string,
): Promise<Row[]> {
  const out: Row[] = [];
  let url: string | null =
    `${deps.graphBase.replace(/\/$/, '')}/${deps.graphVersion}/${path}?fields=${fields}&limit=200`;
  for (let page = 0; url && page < 50; page++) {
    const res = await (deps.fetch ?? fetch)(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json().catch(() => null)) as {
      data?: Row[];
      paging?: { next?: string };
      error?: { message?: string };
    } | null;
    if (!res.ok) throw new Error(body?.error?.message ?? `Meta answered ${String(res.status)}`);
    out.push(...(body?.data ?? []));
    url = body?.paging?.next ?? null;
  }
  return out;
}

export async function syncMetaCatalog(
  deps: MetaSyncDeps,
  organizationId: string,
  now = new Date(),
): Promise<{ campaigns: number; adsets: number; ads: number; forms: number; errors: string[] }> {
  const result = { campaigns: 0, adsets: 0, ads: 0, forms: 0, errors: [] as string[] };
  const setting = await deps.prisma.appSetting.findUnique({
    where: { organizationId_key: { organizationId, key: META_ADS_SETTINGS_KEY } },
  });
  const stored = (setting?.value ?? null) as StoredMetaAds | null;
  const save = async (kind: string, rows: Row[], adAccountId: string | null) => {
    for (const r of rows) {
      const data = {
        name: r.name ?? r.id,
        campaignId: r.campaign_id ?? null,
        adsetId: r.adset_id ?? null,
        adAccountId,
        status: r.effective_status ?? r.status ?? null,
        syncedAt: now,
      };
      await deps.prisma.metaAdCatalog.upsert({
        where: { organizationId_kind_externalId: { organizationId, kind, externalId: r.id } },
        create: { organizationId, kind, externalId: r.id, ...data },
        update: data,
      });
    }
  };
  if (stored?.tokenEnc && stored.adAccountIds.length) {
    const token = decryptField(
      deps.keyring,
      Buffer.from(stored.tokenEnc, 'base64'),
      META_ADS_TOKEN_CONTEXT,
    );
    for (const raw of stored.adAccountIds) {
      const act = raw.startsWith('act_') ? raw : `act_${raw}`;
      const accountId = act.slice(4);
      try {
        const campaigns = await readAll(
          deps,
          token,
          `${act}/campaigns`,
          'id,name,effective_status',
        );
        await save('campaign', campaigns, accountId);
        result.campaigns += campaigns.length;
        const adsets = await readAll(
          deps,
          token,
          `${act}/adsets`,
          'id,name,campaign_id,effective_status',
        );
        await save('adset', adsets, accountId);
        result.adsets += adsets.length;
        const ads = await readAll(
          deps,
          token,
          `${act}/ads`,
          'id,name,adset_id,campaign_id,effective_status',
        );
        await save('ad', ads, accountId);
        result.ads += ads.length;
      } catch (e) {
        result.errors.push(`${act}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  const pages = await deps.prisma.leadPage.findMany({
    where: { organizationId, enabled: true, accessTokenEnc: { not: null } },
  });
  for (const p of pages) {
    if (!p.accessTokenEnc) continue;
    try {
      const token = decryptField(deps.keyring, p.accessTokenEnc, LEAD_PAGE_TOKEN_CONTEXT);
      const forms = await readAll(deps, token, `${p.pageId}/leadgen_forms`, 'id,name,status');
      await save('form', forms, null);
      for (const f of forms)
        await deps.prisma.leadForm.updateMany({
          where: { organizationId, formId: f.id, name: null },
          data: { name: f.name ?? null },
        });
      result.forms += forms.length;
    } catch (e) {
      result.errors.push(`Page ${p.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (stored)
    await deps.prisma.appSetting.update({
      where: { organizationId_key: { organizationId, key: META_ADS_SETTINGS_KEY } },
      data: {
        value: {
          ...stored,
          syncedAt: now.toISOString(),
          error: result.errors.length ? result.errors.join('; ').slice(0, 1000) : null,
        },
      },
    });
  return result;
}
