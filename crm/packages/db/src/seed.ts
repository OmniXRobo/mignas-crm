/**
 * Idempotent seed: organization, Dubai branch, departments, default roles, feature flags and the
 * first Founder account. Safe to re-run; it never overwrites roles the Founder has edited.
 *
 * Env: DATABASE_URL (required). On first run also FOUNDER_EMAIL, FOUNDER_NAME and
 * FOUNDER_INITIAL_PASSWORD (≥ 12 chars) to create the Founder account.
 * The Founder must enrol MFA at first login before reaching any data.
 *
 * BUSINESS_PROFILE (optional): a profile name from packages/db/profiles (e.g. business-broker) or a
 * path to a JSON file. It sets the starting value of feature flags the seed creates and the client
 * statuses when the organisation has none yet (ADR 0043). It never changes what already exists.
 */
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_PERMISSION_KEYS,
  AUTHENTICATOR_FLAG,
  buildDefaultRoles,
  LABEL_COLORS,
  MODULE_KEYS,
  MODULES,
  moduleFlagKey,
} from '@flydesk/shared';
import { createPrismaClient } from './client.js';
import { hashPassword } from './password.js';

const STATUS_COLORS = LABEL_COLORS;

interface BusinessProfile {
  flags: Record<string, boolean>;
  clientStatuses: { name: string; color: string; closed: boolean; stage: string }[];
  clientFields: { label: string; kind: 'text' | 'choice'; options: string[]; onCard: boolean }[];
}

function loadProfile(ref: string | undefined): BusinessProfile {
  if (!ref) return { flags: {}, clientStatuses: [], clientFields: [] };
  const here = dirname(fileURLToPath(import.meta.url));
  const file =
    ref.endsWith('.json') || isAbsolute(ref)
      ? resolve(ref)
      : resolve(here, '../profiles', `${ref}.json`);
  const raw = JSON.parse(readFileSync(file, 'utf8')) as {
    flags?: Record<string, unknown>;
    clientStatuses?: { name?: unknown; color?: unknown; closed?: unknown; stage?: unknown }[];
    clientFields?: { label?: unknown; kind?: unknown; options?: unknown; onCard?: unknown }[];
  };
  const flags: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw.flags ?? {})) {
    if (typeof v !== 'boolean') throw new Error(`Profile flag ${k} must be true or false`);
    flags[k] = v;
  }
  const clientStatuses = (raw.clientStatuses ?? []).map((st, i) => {
    const name = typeof st.name === 'string' ? st.name.trim() : '';
    const color = typeof st.color === 'string' ? st.color : 'gray';
    if (!name || name.length > 40) throw new Error(`Profile status ${i + 1} needs a name (≤ 40)`);
    if (!(STATUS_COLORS as readonly string[]).includes(color))
      throw new Error(`Profile status ${name}: colour must be one of ${STATUS_COLORS.join(', ')}`);
    // The brokerage stage (ADR 0063); profiles without one keep the old closed tick (won).
    const stage = typeof st.stage === 'string' ? st.stage : st.closed === true ? 'won' : 'open';
    if (!['open', 'signed', 'won', 'lost'].includes(stage))
      throw new Error(`Profile status ${name}: stage must be open, signed, won or lost`);
    return { name, color, closed: stage === 'won' || stage === 'lost', stage };
  });
  const clientFields = (raw.clientFields ?? []).map((f, i) => {
    const label = typeof f.label === 'string' ? f.label.trim() : '';
    if (!label || label.length > 40)
      throw new Error(`Profile detail ${i + 1} needs a label (≤ 40)`);
    const kind = f.kind === 'choice' ? 'choice' : 'text';
    const options = Array.isArray(f.options)
      ? f.options.filter((o): o is string => typeof o === 'string' && o.trim() !== '')
      : [];
    if (kind === 'choice' && options.length < 2)
      throw new Error(`Profile detail ${label} needs at least two choices`);
    return {
      label,
      kind,
      options: kind === 'choice' ? options : [],
      onCard: f.onCard !== false,
    } as const;
  });
  return { flags, clientStatuses, clientFields };
}

const DEPARTMENTS: { key: string; name: string }[] = [
  { key: 'management', name: 'Management' },
  { key: 'sales', name: 'Sales' },
  { key: 'support', name: 'Support' },
  { key: 'marketing', name: 'Marketing' },
  { key: 'finance', name: 'Finance' },
];

export const FEATURE_FLAGS: { key: string; description: string; enabled?: boolean }[] = [
  {
    key: 'whatsapp.cloud_api',
    description: 'WhatsApp Cloud API messaging (needs Meta credentials)',
  },
  { key: 'instagram.messaging', description: 'Instagram DMs (needs Meta credentials)' },
  { key: 'messenger.messaging', description: 'Facebook Messenger (needs Meta credentials)' },
  { key: 'whatsapp.calling', description: 'WhatsApp Business Calling via WebRTC' },
  { key: 'ai.assist', description: 'AI reply suggestions and summaries (needs Anthropic API key)' },
  {
    key: 'ai.customer_care',
    description:
      'AI agent that answers clients on WhatsApp and hands over to staff (ADR 0033; not built yet)',
  },
  { key: 'google_ads', description: 'Google Ads attribution (optional)' },
  { key: 'maintenance_mode', description: 'Show the maintenance page to staff and clients' },
  {
    key: AUTHENTICATOR_FLAG,
    description:
      'Ask staff for a Google Authenticator code on each new device (ADR 0008). Off: sign in with email or staff ID and password only (ADR 0043).',
    enabled: true,
  },
  // Optional business modules (ADR 0036): created switched on or off per the module's default; a
  // re-run never changes what the Founder has set.
  ...MODULE_KEYS.map((m) => ({
    key: moduleFlagKey(m),
    description: `Module: ${MODULES[m].description}`,
    enabled: MODULES[m].defaultEnabled,
  })),
];

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

async function main(): Promise<void> {
  const prisma = createPrismaClient({ connectionString: required('DATABASE_URL'), max: 2 });
  const profile = loadProfile(process.env.BUSINESS_PROFILE);
  const unknown = Object.keys(profile.flags).filter((k) => !FEATURE_FLAGS.some((f) => f.key === k));
  if (unknown.length) throw new Error(`Profile names unknown flags: ${unknown.join(', ')}`);
  try {
    const orgName = process.env.ORGANIZATION_NAME ?? 'Mignas LLC';
    let org = await prisma.organization.findFirst({ where: { name: orgName } });
    org ??= await prisma.organization.create({ data: { name: orgName } });

    const branch = await prisma.branch.upsert({
      where: { organizationId_code: { organizationId: org.id, code: 'DXB' } },
      update: {},
      create: { organizationId: org.id, code: 'DXB', name: 'Dubai' },
    });

    const departments = new Map<string, string>();
    for (const d of DEPARTMENTS) {
      const row = await prisma.department.upsert({
        where: { organizationId_key: { organizationId: org.id, key: d.key } },
        update: {},
        create: { organizationId: org.id, key: d.key, name: d.name },
      });
      departments.set(d.key, row.id);
    }

    for (const role of buildDefaultRoles(ALL_PERMISSION_KEYS)) {
      const existing = await prisma.role.findUnique({
        where: { organizationId_key: { organizationId: org.id, key: role.key } },
      });
      if (existing) continue;
      await prisma.role.create({
        data: {
          organizationId: org.id,
          key: role.key,
          name: role.name,
          level: role.level,
          departmentKey: role.department,
          system: true,
          permissions: {
            create: dedupe(role.grants).map((g) => ({
              permissionKey: g.key,
              scope: g.scope,
              approval: g.approval ?? false,
            })),
          },
        },
      });
    }

    for (const f of FEATURE_FLAGS) {
      await prisma.featureFlag.upsert({
        where: { organizationId_key: { organizationId: org.id, key: f.key } },
        update: { description: f.description },
        create: {
          organizationId: org.id,
          key: f.key,
          description: f.description,
          enabled: profile.flags[f.key] ?? f.enabled ?? false,
        },
      });
    }

    if (profile.clientStatuses.length) {
      const has = await prisma.clientStatus.count({ where: { organizationId: org.id } });
      if (!has)
        await prisma.clientStatus.createMany({
          data: profile.clientStatuses.map((st, position) => ({
            organizationId: org.id,
            name: st.name,
            color: st.color,
            closed: st.closed,
            stage: st.stage,
            position,
          })),
        });
    }

    if (profile.clientFields.length) {
      const has = await prisma.clientField.count({ where: { organizationId: org.id } });
      if (!has)
        await prisma.clientField.createMany({
          data: profile.clientFields.map((f, position) => ({
            organizationId: org.id,
            label: f.label,
            kind: f.kind,
            options: f.options,
            onCard: f.onCard,
            position,
          })),
        });
    }

    // FOUNDER_EMAIL is an e-mail, or a staff ID for a Founder without one (ADR 0025).
    const founderLogin = process.env.FOUNDER_EMAIL?.trim().toLowerCase();
    const isEmail = founderLogin?.includes('@') ?? false;
    if (founderLogin && !isEmail && !/^[a-z0-9][a-z0-9._-]{2,31}$/.test(founderLogin))
      throw new Error(
        'FOUNDER_EMAIL must be an e-mail or a staff ID of 3 to 32 letters or numbers',
      );
    const email = isEmail ? founderLogin : undefined;
    const loginId = founderLogin && !isEmail ? founderLogin : undefined;
    const founderExists = founderLogin
      ? await prisma.user.findUnique({
          where: email
            ? { organizationId_email: { organizationId: org.id, email } }
            : { organizationId_loginId: { organizationId: org.id, loginId: founderLogin } },
        })
      : null;
    if (!founderLogin) {
      console.log('FOUNDER_EMAIL not set: skipping Founder account creation.');
    } else if (!founderExists) {
      const password = required('FOUNDER_INITIAL_PASSWORD');
      if (password.length < 12)
        throw new Error('FOUNDER_INITIAL_PASSWORD must be at least 12 characters');
      const founderRole = await prisma.role.findUniqueOrThrow({
        where: { organizationId_key: { organizationId: org.id, key: 'founder' } },
      });
      await prisma.user.create({
        data: {
          organizationId: org.id,
          branchId: branch.id,
          departmentId: departments.get('management') ?? null,
          email: email ?? null,
          loginId: loginId ?? null,
          displayName: required('FOUNDER_NAME'),
          passwordMustChange: true,
          passwordHash: await hashPassword(password),
          status: 'active',
          roles: { create: { roleId: founderRole.id } },
        },
      });
      console.log(
        profile.flags[AUTHENTICATOR_FLAG] === false
          ? 'Created the Founder account. They choose a new password at first login.'
          : 'Created the Founder account. MFA enrolment is required at first login.',
      );
    }
    console.log(`Seed complete for organization ${org.name} (${org.id}).`);
  } finally {
    await prisma.$disconnect();
  }
}

/** A role may list the same permission twice via composed bases; keep the widest. */
function dedupe<T extends { key: string; scope: string }>(grants: readonly T[]): T[] {
  const seen = new Map<string, T>();
  for (const g of grants) seen.set(`${g.key}|${g.scope}`, g);
  return [...seen.values()];
}

await main();
