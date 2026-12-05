/**
 * Loads a raw Respond.io export into FlyDesk Chats (ADR 0026). Safe to run again.
 *
 *   node dist/import-respondio.js <export folder> --number "+971 58 543 4383" [options] > report.csv
 *
 *   --number <phone or id>  the FlyDesk WhatsApp number the chats belong to, by its phone or Meta
 *                           phone number ID. If FlyDesk has no such number yet, it is added as
 *                           "Customer care" (not connected); connect it later with Edit number.
 *   --name <text>           name for a number added this way (default "Customer care")
 *   --department <key>      department for a number added this way (default none)
 *   --channel <id,id>       only these Respond.io channel ids (default: every channel)
 *   --assignees <file>      CSV of respondio,flydesk: each Respond.io staff email (or user id) and
 *                           the FlyDesk email or staff ID it becomes; same emails match anyway
 *   --until <time>          when FlyDesk started receiving the number itself (e.g.
 *                           2026-10-07T16:54:00Z). A customer message from then on is left out
 *                           when FlyDesk already has it (same chat, kind and text, within 10
 *                           minutes) and imported when FlyDesk missed it; staff replies sent from
 *                           Respond.io are always imported
 *   --csv-timezone <zone>   time zone of the Data export's times, which have no offset; needed for
 *                           a CSV export (e.g. Asia/Dubai)
 *   --media <folder>        folder with the downloaded files and their index.csv, when it is not
 *                           <export folder>/media
 *   --fetch-files           download files missing from the folder from their Respond.io links
 *                           (works only while the Respond.io plan is active)
 *   --dry-run               read and count only; change nothing
 *
 * Standard output is the reconciliation report (CSV, one line per contact). Progress and the
 * totals go to standard error. On the server: docs/RUNBOOK.md, "Import the Respond.io export".
 */
import { parseArgs } from 'node:util';
import { createPrismaClient } from '@flydesk/db';
import { importRespondIo, ObjectStore, type ContactReport } from '@flydesk/inbox';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    number: { type: 'string' },
    name: { type: 'string', default: 'Customer care' },
    department: { type: 'string' },
    channel: { type: 'string' },
    'csv-timezone': { type: 'string' },
    until: { type: 'string' },
    media: { type: 'string' },
    assignees: { type: 'string' },
    'fetch-files': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});
const dir = positionals[0];
const url = process.env.DATABASE_URL;
if (!dir || !values.number || !url) {
  console.error(
    'Usage: DATABASE_URL=... node dist/import-respondio.js <export folder> --number "+971 58 543 4383" [--dry-run] > report.csv',
  );
  process.exit(2);
}

const digits = values.number.replace(/\D/g, '');
const dryRun = values['dry-run'];
const until = values.until ? new Date(values.until) : undefined;
if (until && Number.isNaN(until.getTime())) {
  console.error(`--until is not a time: ${values.until ?? ''} (use e.g. 2026-10-07T16:54:00Z)`);
  process.exit(2);
}
const prisma = createPrismaClient({ connectionString: url, max: 2 });
const env = process.env;
const store =
  env.S3_ENDPOINT && env.S3_ACCESS_KEY && env.S3_SECRET_KEY
    ? new ObjectStore({
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION ?? 'us-east-1',
        accessKey: env.S3_ACCESS_KEY,
        secretKey: env.S3_SECRET_KEY,
        bucket: env.S3_MEDIA_BUCKET ?? 'flydesk-media',
      })
    : null;
const clamav = env.CLAMAV_HOST
  ? { host: env.CLAMAV_HOST, port: Number(env.CLAMAV_PORT ?? 3310) }
  : null;

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const COLUMNS: (keyof ContactReport)[] = [
  'respondioId',
  'phone',
  'name',
  'exported',
  'imported',
  'alreadyThere',
  'inFlyDesk',
  'files',
  'filesSaved',
  'first',
  'last',
  'note',
];

let exitCode = 0;
try {
  const org = await prisma.organization.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!org) throw new Error('No organization yet: run the seed first.');
  const numbers = await prisma.channelAccount.findMany({
    where: { organizationId: org.id, kind: 'wa_number' },
  });
  let account = numbers.find(
    (a) =>
      a.phoneNumberId === values.number ||
      (digits.length >= 7 && (a.displayPhone ?? '').replace(/\D/g, '') === digits),
  );
  if (!account) {
    if (!store && !dryRun)
      console.error('Note: file storage (S3_*) is not set; files are skipped.');
    if (dryRun) console.error(`No FlyDesk number ${values.number} yet; a real run adds it.`);
    else {
      const branch = await prisma.branch.findFirst({
        where: { organizationId: org.id },
        orderBy: { createdAt: 'asc' },
      });
      if (!branch) throw new Error('No branch yet: run the seed first.');
      const dept = values.department
        ? await prisma.department.findFirst({
            where: { organizationId: org.id, key: values.department },
          })
        : null;
      if (values.department && !dept) throw new Error(`Unknown department "${values.department}".`);
      account = await prisma.channelAccount.create({
        data: {
          organizationId: org.id,
          branchId: branch.id,
          kind: 'wa_number',
          name: values.name,
          displayPhone: values.number.trim(),
          departmentId: dept?.id ?? null,
        },
      });
      console.error(`Added the number ${values.number} as "${values.name}" (not connected yet).`);
    }
  }

  const { totals, contacts } = await importRespondIo({
    dir,
    prisma,
    account: account ?? {
      id: '00000000-0000-0000-0000-000000000000',
      organizationId: org.id,
      branchId: org.id,
      departmentId: null,
    },
    store,
    clamav,
    channelIds: new Set(
      (values.channel ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
    fetchFiles: values['fetch-files'],
    ...(values.media ? { mediaDir: values.media } : {}),
    ...(values['csv-timezone'] ? { csvTimeZone: values['csv-timezone'] } : {}),
    ...(values.assignees ? { assigneesFile: values.assignees } : {}),
    ...(until ? { until } : {}),
    dryRun,
    log: (line) => {
      console.error(line);
    },
  });

  console.log(COLUMNS.join(','));
  for (const c of contacts) console.log(COLUMNS.map((k) => csvCell(c[k])).join(','));

  const t = totals;
  console.error(
    [
      dryRun ? 'DRY RUN: nothing was changed.' : 'Import finished.',
      `Contacts: ${String(t.contactsRead)} read, ${String(t.contactsCreated)} added, ${String(t.contactsMatched)} already in FlyDesk, ${String(t.contactsWithoutPhone)} without a WhatsApp number.`,
      `Chats added: ${String(t.chatsCreated)}.`,
      `Messages: ${String(t.messagesRead)} read, ${String(t.messagesImported)} added, ${String(t.messagesAlreadyThere)} already in FlyDesk, ${String(t.messagesOtherChannel)} on other channels, ${String(t.messagesWithoutTime)} without a time, ${String(t.messagesOfSkippedContacts)} of contacts not imported.`,
      until
        ? dryRun
          ? `Customer messages after --until: ${String(t.messagesAfterUntil)} (a real run checks each against what FlyDesk received).`
          : `Customer messages after --until: ${String(t.messagesAfterUntil)}, of which ${String(t.messagesAfterCutoff)} FlyDesk already had and ${String(t.messagesAfterCutoffAdded)} it had missed (now added).`
        : '',
      `Files: ${String(t.filesSaved)} saved, ${String(t.filesMissing)} missing, ${String(t.filesBlocked)} blocked by the virus scanner.`,
      `Closing notes added: ${String(t.notesImported)}.`,
      `Staff: ${String(t.staffMatched)} chats or replies credited to a FlyDesk user, ${String(t.staffUnmatched)} to nobody.`,
      `Messages per Respond.io channel: ${JSON.stringify(t.channelsSeen)}.`,
      dryRun
        ? ''
        : t.unreconciled
          ? `CHECK FAILED: ${String(t.unreconciled)} exported message(s) are not in FlyDesk.`
          : 'Check passed: every exported message for this number is in FlyDesk.',
    ]
      .filter(Boolean)
      .join('\n'),
  );
  if (!dryRun && t.unreconciled) exitCode = 1;
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  exitCode = 1;
} finally {
  store?.destroy();
  await prisma.$disconnect();
}
process.exit(exitCode);
