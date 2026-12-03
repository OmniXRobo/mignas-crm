/**
 * Idempotent seed: organization, Dubai branch, departments, default roles, feature flags and the
 * first Founder account. Safe to re-run; it never overwrites roles the Founder has edited.
 *
 * Env: DATABASE_URL (required). On first run also FOUNDER_EMAIL, FOUNDER_NAME and
 * FOUNDER_INITIAL_PASSWORD (≥ 12 chars) to create the Founder account.
 * The Founder must enrol MFA at first login before reaching any data.
 */
import {
  ALL_PERMISSION_KEYS,
  buildDefaultRoles,
  MODULE_KEYS,
  MODULES,
  moduleFlagKey,
} from '@flydesk/shared';
import { createPrismaClient } from './client.js';
import { hashPassword } from './password.js';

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
  try {
    const orgName = process.env.ORGANIZATION_NAME ?? 'OmniX Global Ai LLC';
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
          enabled: f.enabled ?? false,
        },
      });
    }

    const founderEmail = process.env.FOUNDER_EMAIL;
    const email = founderEmail?.trim().toLowerCase();
    const founderExists = email
      ? await prisma.user.findUnique({
          where: { organizationId_email: { organizationId: org.id, email } },
        })
      : null;
    if (!email) {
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
          email,
          displayName: required('FOUNDER_NAME'),
          passwordMustChange: true,
          passwordHash: await hashPassword(password),
          status: 'active',
          roles: { create: { roleId: founderRole.id } },
        },
      });
      console.log('Created the Founder account. MFA enrolment is required at first login.');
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
