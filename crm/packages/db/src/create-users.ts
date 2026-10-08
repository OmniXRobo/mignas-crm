/**
 * Creates staff accounts from a list, each with a temporary password (ADR 0023). The password
 * never expires; the person replaces it and sets up Google Authenticator at first sign-in.
 *
 *   pnpm --filter @flydesk/db create-users < staff.csv > new-logins.csv
 *
 * The list is CSV on standard input, one person per line: login,full name,role[,department], where
 * login is an email, or a staff ID (3-32 letters, digits, dot, dash, underscore) for staff who
 * sign in without an email (ADR 0025).
 * The role is a role key or name from Roles ("owner", "Sales Manager", ...); the department is a
 * department key or name and defaults to the role's own department. A header line is skipped.
 * Founder roles are refused. Existing logins are skipped, never changed.
 *
 * Standard output is CSV (login,name,role,temporary_password) for the accounts made: keep that
 * file private and delete it once the passwords are handed over. Messages go to standard error.
 * On the server: docs/RUNBOOK.md, "Create staff logins from a list".
 */
import { readFileSync } from 'node:fs';
import { appendAudit } from './audit-append.js';
import { createPrismaClient } from './client.js';
import { generateTemporaryPassword, hashPassword } from './password.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Usage: DATABASE_URL=... create-users < staff.csv > new-logins.csv');
  process.exit(2);
}

/** Splits one CSV line; double quotes may wrap a field that contains commas. */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (quoted) {
      if (ch === '"' && line.charAt(i + 1) === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

const norm = (v: string) =>
  v
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOGIN_ID = /^[a-z0-9][a-z0-9._-]{2,31}$/;

const lines = readFileSync(0, 'utf8')
  .replace(/^\u{FEFF}/u, '')
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));

const prisma = createPrismaClient({ connectionString: url, max: 1 });
let failed = 0;
try {
  const org = await prisma.organization.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!org) throw new Error('No organization yet: run the seed first.');
  const branch = await prisma.branch.findFirst({
    where: { organizationId: org.id },
    orderBy: { createdAt: 'asc' },
  });
  if (!branch) throw new Error('No branch yet: run the seed first.');
  const roles = await prisma.role.findMany({ where: { organizationId: org.id } });
  const departments = await prisma.department.findMany({ where: { organizationId: org.id } });
  const findRole = (v: string) =>
    roles.find((r) => norm(r.key) === norm(v) || norm(r.name) === norm(v));
  const findDept = (v: string) =>
    departments.find((d) => norm(d.key) === norm(v) || norm(d.name) === norm(v));

  console.log('login,name,role,temporary_password');
  let made = 0;
  for (const [n, line] of lines.entries()) {
    const [rawEmail = '', name = '', roleText = '', deptText = ''] = csvFields(line);
    const email = rawEmail.toLowerCase();
    if (n === 0 && ['email', 'login'].includes(norm(rawEmail))) continue;
    const isEmail = email.includes('@');
    const problem = (why: string) => {
      failed++;
      console.error(`Line ${String(n + 1)} (${rawEmail || 'no email'}): ${why}`);
    };
    if (isEmail ? !EMAIL.test(email) : !LOGIN_ID.test(email)) {
      problem(isEmail ? 'not a valid email.' : 'not a valid staff ID (3-32 letters or numbers).');
      continue;
    }
    if (name.length < 2 || name.length > 120) {
      problem('the full name must be 2 to 120 characters.');
      continue;
    }
    const role = findRole(roleText);
    if (!role) {
      problem(
        `unknown role "${roleText}". Roles: ${roles
          .filter((r) => r.level > 0)
          .map((r) => r.name)
          .join(', ')}.`,
      );
      continue;
    }
    if (role.level === 0) {
      problem('Founder accounts cannot be made from a list.');
      continue;
    }
    const dept = deptText ? findDept(deptText) : undefined;
    if (deptText && !dept) {
      problem(`unknown department "${deptText}".`);
      continue;
    }
    const departmentId =
      dept?.id ?? departments.find((d) => d.key === role.departmentKey)?.id ?? null;
    const exists = await prisma.user.findUnique({
      where: isEmail
        ? { organizationId_email: { organizationId: org.id, email } }
        : { organizationId_loginId: { organizationId: org.id, loginId: email } },
    });
    if (exists) {
      problem('already has an account; left unchanged.');
      continue;
    }
    const password = generateTemporaryPassword();
    const passwordHash = await hashPassword(password);
    await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          organizationId: org.id,
          branchId: branch.id,
          departmentId,
          email: isEmail ? email : null,
          loginId: isEmail ? null : email,
          displayName: name,
          status: 'active',
          passwordHash,
          passwordMustChange: true,
          roles: { create: { roleId: role.id } },
        },
      });
      await appendAudit(tx, {
        organizationId: org.id,
        action: 'user.created_with_password',
        actorType: 'system',
        entityType: 'user',
        entityId: user.id,
        diff: { login: email, displayName: name, roles: [role.key], method: 'password' },
        metadata: { via: 'cli' },
      });
    });
    made++;
    console.log([email, name, role.name, password].map(csvCell).join(','));
  }
  console.error(
    `Created ${String(made)} account(s)${failed ? `; ${String(failed)} line(s) skipped` : ''}.`,
  );
} finally {
  await prisma.$disconnect();
}
process.exit(failed ? 1 : 0);
