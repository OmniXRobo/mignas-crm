/**
 * Break-glass reset for a staff member who lost their phone, including the Founder.
 * Removes their Google Authenticator setup, forgets their trusted devices and signs them out.
 * Their next sign-in asks them to scan a new QR code.
 *
 *   pnpm --filter @flydesk/db reset-authenticator someone@demotravel.example
 *
 * Run on the server (docs/RUNBOOK.md). Staff with user.offboard can do the same from Users.
 */
import { appendAudit } from './audit-append.js';
import { createPrismaClient } from './client.js';

const email = process.argv[2]?.trim().toLowerCase();
const url = process.env.DATABASE_URL;
if (!email || !url) {
  console.error('Usage: DATABASE_URL=... reset-authenticator <email>');
  process.exit(2);
}

const prisma = createPrismaClient({ connectionString: url, max: 1 });
try {
  const users = await prisma.user.findMany({ where: { email, deletedAt: null } });
  if (users.length !== 1) {
    console.error(users.length ? 'More than one account has this email.' : 'No such account.');
    process.exit(1);
  }
  const user = users[0];
  if (!user) process.exit(1);
  await prisma.$transaction(async (tx) => {
    await tx.mfaTotp.deleteMany({ where: { userId: user.id } });
    const now = new Date();
    await tx.trustedDevice.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now },
    });
    await tx.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now, revokeReason: 'authenticator_reset' },
    });
    await appendAudit(tx, {
      organizationId: user.organizationId,
      action: 'mfa.authenticator_reset',
      actorType: 'system',
      entityType: 'user',
      entityId: user.id,
      metadata: { via: 'cli' },
    });
  });
  console.log(`Authenticator reset for ${email}. They will set it up again at next sign-in.`);
} finally {
  await prisma.$disconnect();
}
