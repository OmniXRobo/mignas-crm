import { createServer } from 'node:http';
import { createPrismaClient, parseKeyring } from '@flydesk/db';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { LIVE_CHANNEL, type LiveEvent, type LiveTopic } from '@flydesk/shared';
import { loadEnv } from './env.js';
import { JOB_RETENTION, pruneFinishedJobs } from './queue-hygiene.js';
import {
  downloadPendingMedia,
  fileLeads,
  META_ADS_SETTINGS_KEY,
  sweepEscalations,
  sweepResponses,
  syncMetaCatalog,
  type LeadDeps,
  type MediaDeps,
  ObjectStore,
  processWebhookInbox,
} from '@flydesk/inbox';
import { expireLicences, sweepPayments, type SweepDeps } from '@flydesk/store';
import {
  type SocialDeps,
  sweepGenerate,
  sweepPlans,
  sweepPoll,
  sweepProfiles,
  sweepPublish,
  recoverStuckPublishing,
  sweepMetrics,
  sweepProtection,
  sweepSchedules,
  pruneBufferRequests,
  sweepBuffer,
} from '@flydesk/social';
import { FcmClient, parseServiceAccount, type PushSender } from './fcm.js';
import { attendanceHousekeeping, markAbsences, sweepAttendanceNotices } from './jobs/attendance.js';
import { relayOutbox } from './jobs/outbox-relay.js';
import { ensureAuditPartitions } from './jobs/partitions.js';
import { prunePushSent, sweepAppointmentAlerts, sweepPush } from './jobs/push.js';
import {
  sweepLeadNotifications,
  sweepPublishingAlerts,
  sweepSocialApprovals,
} from './jobs/social.js';
import { verifyAuditChains } from './jobs/verify-audit.js';
import { sweepNoticePush, sweepTaskReminders } from './jobs/workspace.js';
import { sweepWebhooks } from './jobs/webhooks.js';
import { createLog } from './log.js';

const env = loadEnv();
const log = createLog(env.LOG_LEVEL);
const prisma = createPrismaClient({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
});
// BullMQ needs maxRetriesPerRequest: null on connections used by workers.
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

/** Inbound media needs storage and the token key; without them it waits (shown as not saved). */
const media: MediaDeps | null =
  env.S3_ENDPOINT &&
  env.S3_ACCESS_KEY &&
  env.S3_SECRET_KEY &&
  env.FIELD_ENCRYPTION_KEYS &&
  env.FIELD_ENCRYPTION_ACTIVE_KEY
    ? {
        prisma,
        store: new ObjectStore({
          endpoint: env.S3_ENDPOINT,
          region: env.S3_REGION,
          accessKey: env.S3_ACCESS_KEY,
          secretKey: env.S3_SECRET_KEY,
          bucket: env.S3_MEDIA_BUCKET,
        }),
        keyring: parseKeyring(env.FIELD_ENCRYPTION_KEYS, env.FIELD_ENCRYPTION_ACTIVE_KEY),
        graphBase: env.META_GRAPH_BASE_URL,
        graphVersion: env.META_GRAPH_VERSION,
        clamav: env.CLAMAV_HOST ? { host: env.CLAMAV_HOST, port: env.CLAMAV_PORT } : null,
      }
    : null;
if (!media) log.warn('media download off: S3_* or FIELD_ENCRYPTION_* not set');
else if (!media.clamav) log.warn('media is stored without a virus scan: CLAMAV_HOST not set');

/** Instant Form leads (ADR 0041): the Page token is decrypted with the field key. */
const leads: LeadDeps | null =
  env.FIELD_ENCRYPTION_KEYS && env.FIELD_ENCRYPTION_ACTIVE_KEY
    ? {
        prisma,
        keyring: parseKeyring(env.FIELD_ENCRYPTION_KEYS, env.FIELD_ENCRYPTION_ACTIVE_KEY),
        graphBase: env.META_GRAPH_BASE_URL,
        graphVersion: env.META_GRAPH_VERSION,
      }
    : null;
if (!leads) log.warn('lead forms off: FIELD_ENCRYPTION_* not set');

/** Crypto payment checks (ADR 0031); need the field key to write licence keys. */
const store: SweepDeps | null =
  env.FIELD_ENCRYPTION_KEYS && env.FIELD_ENCRYPTION_ACTIVE_KEY
    ? {
        prisma,
        keyring: parseKeyring(env.FIELD_ENCRYPTION_KEYS, env.FIELD_ENCRYPTION_ACTIVE_KEY),
        chain: {
          tronApiUrl: env.TRON_API_URL,
          tronApiKey: env.TRON_API_KEY,
          bscRpcUrl: env.BSC_RPC_URL,
          ethRpcUrl: env.ETH_RPC_URL,
        },
      }
    : null;
if (!store) log.warn('payment checks off: FIELD_ENCRYPTION_* not set');
else if (!env.TRON_API_KEY) log.warn('TRON_API_KEY not set: Tron checks use the keyless limit');

/**
 * Social media (ADR 0047): drafting, publishing and reading YouTube, X and LinkedIn. Needs the
 * field key for tokens and AI keys; images need storage too (checked per post).
 */
const social: SocialDeps | null =
  env.FIELD_ENCRYPTION_KEYS && env.FIELD_ENCRYPTION_ACTIVE_KEY
    ? {
        prisma,
        keyring: parseKeyring(env.FIELD_ENCRYPTION_KEYS, env.FIELD_ENCRYPTION_ACTIVE_KEY),
        store:
          env.S3_ENDPOINT && env.S3_ACCESS_KEY && env.S3_SECRET_KEY
            ? new ObjectStore({
                endpoint: env.S3_ENDPOINT,
                region: env.S3_REGION,
                accessKey: env.S3_ACCESS_KEY,
                secretKey: env.S3_SECRET_KEY,
                bucket: env.S3_MEDIA_BUCKET,
              })
            : null,
        graphBase: env.META_GRAPH_BASE_URL,
        graphVersion: env.META_GRAPH_VERSION,
        linkedinVersion: env.LINKEDIN_API_VERSION,
        publicApiUrl: env.PUBLIC_API_URL ?? null,
        bufferApiUrl: env.BUFFER_API_URL,
        bufferUploadsUrl: env.BUFFER_UPLOADS_URL,
      }
    : null;
if (!social) log.warn('social media off: FIELD_ENCRYPTION_* not set');
else if (!env.PUBLIC_API_URL) log.warn('PUBLIC_API_URL not set: Instagram posts cannot publish');

/** Phone-app notifications (ADR 0029); off until a Firebase service account is configured. */
let push: PushSender | null = null;
if (env.FCM_SERVICE_ACCOUNT) {
  try {
    const client = new FcmClient(parseServiceAccount(env.FCM_SERVICE_ACCOUNT));
    push = client;
    log.info('phone notifications on', { firebaseProject: client.projectId });
  } catch (e) {
    log.error('phone notifications off: FCM_SERVICE_ACCOUNT is not a valid service-account key', {
      error: String(e),
    });
  }
} else log.warn('phone notifications off: FCM_SERVICE_ACCOUNT not set');

/** Tells open staff apps to refresh (ADR 0020); a failure only delays them until their next check. */
function live(topics: LiveTopic[]): void {
  redis
    .publish(LIVE_CHANNEL, JSON.stringify({ topics } satisfies LiveEvent))
    .catch((e: unknown) => {
      log.warn('live update not published', { error: String(e) });
    });
}

const MAINTENANCE = 'maintenance';
const DOMAIN_EVENTS = 'domain-events';

/** False until every queue and worker is set up (the start-up clean-up can take a while). */
let ready = false;
const health = createServer((req, res) => {
  if (req.url !== '/health') {
    res.writeHead(404).end();
    return;
  }
  Promise.all([redis.ping(), prisma.$queryRaw`SELECT 1`])
    .then(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (!ready) {
        res.end(JSON.stringify({ status: 'starting', redis: 'ok', database: 'ok' }));
        return;
      }
      res.end(
        JSON.stringify({
          status: 'ok',
          redis: 'ok',
          database: 'ok',
          running:
            worker.isRunning() &&
            events.isRunning() &&
            mediaWorker.isRunning() &&
            leadsWorker.isRunning() &&
            pushWorker.isRunning() &&
            storeWorker.isRunning() &&
            socialWorker.isRunning() &&
            metricsWorker.isRunning(),
        }),
      );
    })
    .catch((e: unknown) => {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', error: String(e) }));
    });
});

// A full Redis refuses every queue command; clear old finished jobs before anything else. A
// large backlog takes a while, so the health check answers "starting" meanwhile.
health.listen(env.WORKER_HEALTH_PORT, () => {
  log.info('worker starting', { healthPort: env.WORKER_HEALTH_PORT });
});
try {
  const memory = /used_memory_human:(\S+)/.exec(await redis.info('memory'))?.[1];
  log.info('cleaning finished jobs', { redisMemory: memory, keys: await redis.dbsize() });
  const removed = await pruneFinishedJobs(
    {
      zcard: (k) => redis.zcard(k),
      zrange: (k, a, b) => redis.zrange(k, String(a), String(b)),
      remove: async (k, ids, keys) => {
        const replies = await redis
          .pipeline()
          .unlink(...keys)
          .zrem(k, ...ids)
          .exec();
        const failed = replies?.find(([err]) => err);
        if (failed?.[0]) throw failed[0];
      },
    },
    [MAINTENANCE, DOMAIN_EVENTS, 'media', 'leads', 'store', 'push', 'social', 'social-metrics'],
    {
      progress: (queue, n) => {
        log.info('removing old finished jobs', { queue, removed: n });
      },
    },
  );
  log.info('finished jobs cleaned', {
    removed,
    redisMemory: /used_memory_human:(\S+)/.exec(await redis.info('memory'))?.[1],
  });
} catch (e) {
  log.error('finished jobs not cleaned', { error: String(e) });
}

const maintenance = new Queue(MAINTENANCE, { connection: redis, defaultJobOptions: JOB_RETENTION });
const domainEvents = new Queue(DOMAIN_EVENTS, {
  connection: redis,
  defaultJobOptions: JOB_RETENTION,
});

// Schedules are upserted on every start, so changing them here is enough.
await maintenance.upsertJobScheduler(
  'audit-partitions',
  { pattern: '30 1 * * *', tz: env.SCHEDULE_TIMEZONE },
  { name: 'audit.ensure-partitions' },
);
await maintenance.upsertJobScheduler(
  'audit-verify',
  { pattern: '0 2 * * *', tz: env.SCHEDULE_TIMEZONE },
  { name: 'audit.verify-chain' },
);
await maintenance.upsertJobScheduler(
  'attendance-housekeeping',
  { pattern: '7 * * * *', tz: env.SCHEDULE_TIMEZONE },
  { name: 'attendance.housekeeping' },
);
await maintenance.upsertJobScheduler(
  'attendance-absences',
  { pattern: '*/10 * * * *', tz: env.SCHEDULE_TIMEZONE },
  { name: 'attendance.absences' },
);
await maintenance.upsertJobScheduler('outbox-relay', { every: 2000 }, { name: 'outbox.relay' });
await maintenance.upsertJobScheduler('webhook-sweep', { every: 60_000 }, { name: 'webhook.sweep' });
// Follow-ups and tasks due soon go under the person's bell (ADR 0062).
await maintenance.upsertJobScheduler('task-reminders', { every: 60_000 }, { name: 'tasks.remind' });
// Media has its own queue so a large download never delays the outbox or webhooks.
const mediaQueue = new Queue('media', { connection: redis, defaultJobOptions: JOB_RETENTION });
await mediaQueue.upsertJobScheduler('media-sweep', { every: 3000 }, { name: 'media.sweep' });
// Leads call Meta for each lead's answers, so they wait on their own queue too.
const leadsQueue = new Queue('leads', { connection: redis, defaultJobOptions: JOB_RETENTION });
await leadsQueue.upsertJobScheduler('leads-sweep', { every: 5000 }, { name: 'leads.sweep' });
// Lead automation (ADR 0052): first replies and escalation every minute, Meta campaigns nightly.
await leadsQueue.upsertJobScheduler(
  'leads-escalate',
  { every: 60_000 },
  { name: 'leads.escalate' },
);
await leadsQueue.upsertJobScheduler(
  'leads-meta-sync',
  { pattern: '40 3 * * *', tz: env.SCHEDULE_TIMEZONE },
  { name: 'leads.meta-sync' },
);
// Payment checks call public blockchain APIs, so they get their own queue as well.
const storeQueue = new Queue('store', { connection: redis, defaultJobOptions: JOB_RETENTION });
await storeQueue.upsertJobScheduler(
  'payments-sweep',
  { every: 15_000 },
  { name: 'payments.sweep' },
);
await storeQueue.upsertJobScheduler(
  'licences-expire',
  { pattern: '*/10 * * * *', tz: env.SCHEDULE_TIMEZONE },
  { name: 'licences.expire' },
);
// Notifications too, so a slow Firebase call never delays anything else.
const pushQueue = new Queue('push', { connection: redis, defaultJobOptions: JOB_RETENTION });
await pushQueue.upsertJobScheduler('push-sweep', { every: 2000 }, { name: 'push.sweep' });
await pushQueue.upsertJobScheduler(
  'appointment-alerts',
  { every: 30_000 },
  { name: 'appointments.alert' },
);
await pushQueue.upsertJobScheduler(
  'attendance-notices',
  { every: 30_000 },
  { name: 'attendance.notices' },
);
await pushQueue.upsertJobScheduler('lead-notices', { every: 15_000 }, { name: 'leads.notices' });
await pushQueue.upsertJobScheduler('staff-notices', { every: 10_000 }, { name: 'notices.push' });
await pushQueue.upsertJobScheduler(
  'push-prune',
  { pattern: '15 3 * * *', tz: env.SCHEDULE_TIMEZONE },
  { name: 'push.prune' },
);

// Social media calls platforms and AI models, which can be slow, so it has its own queue.
const socialQueue = new Queue('social', { connection: redis, defaultJobOptions: JOB_RETENTION });
await socialQueue.upsertJobScheduler('social-plans', { every: 60_000 }, { name: 'social.plans' });
await socialQueue.upsertJobScheduler('social-drafts', { every: 15_000 }, { name: 'social.drafts' });
await socialQueue.upsertJobScheduler(
  'social-publish',
  { every: 30_000 },
  { name: 'social.publish' },
);
await socialQueue.upsertJobScheduler('social-poll', { every: 60_000 }, { name: 'social.poll' });
await socialQueue.upsertJobScheduler('social-alerts', { every: 15_000 }, { name: 'social.alerts' });
// Library schedules (ADR 0051): due runs become posts; posts left mid-publish by a restart resume.
await socialQueue.upsertJobScheduler(
  'social-schedules',
  { every: 15_000 },
  { name: 'social.schedules' },
);
await socialQueue.upsertJobScheduler(
  'social-recover',
  { every: 300_000 },
  { name: 'social.recover' },
);
// X through Buffer (ADR 0070): the CRM's own queue. It runs every minute but calls Buffer only for
// work that is due (posts to send, posts past their time, a daily channel refresh).
await socialQueue.upsertJobScheduler('social-buffer', { every: 60_000 }, { name: 'social.buffer' });
await socialQueue.upsertJobScheduler(
  'social-buffer-prune',
  { every: 3_600_000 },
  { name: 'social.buffer-prune' },
);
// Account protection (ADR 0054): accounts whose sign-in expired are paused before posting.
await socialQueue.upsertJobScheduler(
  'social-protection',
  { every: 60_000 },
  { name: 'social.protection' },
);
// The report's figures (ADR 0074): each account once an hour. Its own queue, so a slow platform
// never delays a post.
const metricsQueue = new Queue('social-metrics', {
  connection: redis,
  defaultJobOptions: JOB_RETENTION,
});
await metricsQueue.upsertJobScheduler(
  'social-metrics',
  { every: 300_000 },
  { name: 'social.metrics' },
);

const worker = new Worker(
  MAINTENANCE,
  async (job) => {
    switch (job.name) {
      case 'audit.ensure-partitions':
        await ensureAuditPartitions(prisma);
        return { ok: true };
      case 'audit.verify-chain': {
        const results = await verifyAuditChains(prisma);
        for (const r of results) {
          if (r.report.ok) log.info('audit chain intact', { ...r.report, org: r.organizationId });
          else log.error('AUDIT CHAIN BROKEN', { ...r.report, org: r.organizationId });
        }
        return results;
      }
      case 'attendance.housekeeping': {
        const r = await attendanceHousekeeping(prisma);
        if (r.closed || r.pruned) log.info('attendance housekeeping', r);
        return r;
      }
      case 'attendance.absences': {
        const r = await markAbsences(prisma);
        if (r.marked) log.info('attendance absences', r);
        return r;
      }
      case 'outbox.relay': {
        const r = await relayOutbox(prisma, {
          publish: async (topic, id, payload) => {
            await domainEvents.add(topic, payload, { jobId: id, removeOnComplete: 1000 });
          },
        });
        if (r.published || r.failed) log.info('outbox relayed', r);
        return r;
      }
      case 'tasks.remind': {
        const r = await sweepTaskReminders(prisma);
        if (r.reminded) log.info('task reminders', r);
        return r;
      }
      case 'webhook.sweep': {
        const r = await sweepWebhooks(prisma);
        if (r.processed || r.failed) log.info('webhooks swept', r);
        if (r.processed) live(['inbox', 'calls']);
        return r;
      }
      default:
        throw new Error(`Unknown maintenance job ${job.name}`);
    }
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 1 },
);
const mediaWorker = new Worker(
  'media',
  async () => {
    if (!media) return { off: true };
    const r = await downloadPendingMedia(media);
    if (r.stored || r.failed || r.retrying) log.info('media swept', { ...r });
    if (r.stored || r.failed) live(['inbox']);
    return r;
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 1 },
);
const leadsWorker = new Worker(
  'leads',
  async (job) => {
    if (job.name === 'leads.escalate') {
      const answered = await sweepResponses(prisma);
      const r = await sweepEscalations(prisma);
      if (answered.answered || r.reassigned || r.notified)
        log.info('lead responses and escalations', { ...answered, ...r });
      if (r.reassigned) live(['inbox']);
      return { ...answered, ...r };
    }
    if (job.name === 'leads.meta-sync') {
      if (!leads) return { off: true };
      const orgs = await prisma.appSetting.findMany({
        where: { key: META_ADS_SETTINGS_KEY },
        select: { organizationId: true },
      });
      for (const o of orgs) {
        const r = await syncMetaCatalog(leads, o.organizationId);
        log.info('meta campaigns synced', {
          org: o.organizationId,
          campaigns: r.campaigns,
          ads: r.ads,
          forms: r.forms,
          errors: r.errors.length,
        });
      }
      return { orgs: orgs.length };
    }
    if (!leads) return { off: true };
    const r = await fileLeads(leads);
    if (r.filed || r.failed || r.retrying) log.info('leads swept', { ...r });
    if (r.filed) live(['inbox']);
    return r;
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 1 },
);
const pushWorker = new Worker(
  'push',
  async (job) => {
    if (job.name === 'push.prune') return { pruned: await prunePushSent(prisma) };
    if (!push) return { off: true };
    if (job.name === 'notices.push') {
      const r = await sweepNoticePush(prisma, push);
      if (r.notices) log.info('staff notices sent', r);
      return r;
    }
    if (job.name === 'leads.notices') {
      const r = await sweepLeadNotifications(prisma, push);
      if (r.leads) log.info('lead notifications', r);
      return r;
    }
    if (job.name === 'attendance.notices') {
      const r = await sweepAttendanceNotices(prisma, push);
      if (r.notices) log.info('attendance notices', r);
      return r;
    }
    if (job.name === 'appointments.alert') {
      const a = await sweepAppointmentAlerts(prisma, push);
      if (a.appointments) log.info('appointment alerts sent', { ...a });
      return a;
    }
    const r = await sweepPush(prisma, push);
    if (r.messages) log.info('notifications sent', { ...r });
    return r;
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 1 },
);
const storeWorker = new Worker(
  'store',
  async (job) => {
    if (job.name === 'licences.expire') {
      const expired = await expireLicences(prisma);
      if (expired) log.info('licences expired', { expired });
      return { expired };
    }
    if (!store) return { off: true };
    const r = await sweepPayments(store);
    if (r.confirmed || r.toStaff || r.errors) log.info('payments checked', { ...r });
    return r;
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 1 },
);
const socialWorker = new Worker(
  'social',
  async (job) => {
    if (!social) return { off: true };
    switch (job.name) {
      case 'social.plans': {
        const r = await sweepPlans(social);
        if (r.created) {
          log.info('social plan posts created', r);
          live(['social']);
        }
        return r;
      }
      case 'social.drafts': {
        const r = await sweepGenerate(social);
        if (r.drafted || r.failed) {
          log.info('social drafts made', r);
          live(['social']);
        }
        return r;
      }
      case 'social.publish': {
        const r = await sweepPublish(social);
        if (r.published || r.failed) {
          log.info('social posts published', r);
          live(['social']);
        }
        return r;
      }
      case 'social.poll': {
        const r = await sweepPoll(social);
        const p = await sweepProfiles(social);
        if (r.messages || r.errors) log.info('social accounts read', r);
        if (r.messages || p.named) live(['social']);
        return { ...r, ...p };
      }
      case 'social.alerts': {
        const r = await sweepSocialApprovals(prisma, push);
        if (r.posts) log.info('social approval alerts', r);
        const p = await sweepPublishingAlerts(prisma, push);
        if (p.failures || p.reminders || p.holds || p.expiring)
          log.info('social publishing alerts', p);
        return { ...r, ...p };
      }
      case 'social.schedules': {
        const r = await sweepSchedules(social);
        if (r.runs || r.missed || r.errors) {
          log.info('social schedules run', r);
          live(['social']);
        }
        return r;
      }
      case 'social.recover': {
        const r = await recoverStuckPublishing(social);
        if (r.recovered) log.warn('social posts resumed after an interrupted publish', r);
        return r;
      }
      case 'social.protection': {
        const r = await sweepProtection(social);
        if (r.opened) {
          log.warn('social publishing paused on accounts', r);
          live(['social']);
        }
        if (r.lifted) {
          log.info('social publishing resumed on accounts', r);
          live(['social']);
        }
        return r;
      }
      case 'social.buffer': {
        const r = await sweepBuffer(social);
        if (r.queued || r.submitted || r.published || r.failed || r.cancelled || r.recovered) {
          log.info('x posts through buffer', r);
          live(['social']);
        }
        return r;
      }
      case 'social.buffer-prune': {
        const removed = await pruneBufferRequests(social);
        return { removed };
      }
      default:
        throw new Error(`Unknown social job ${job.name}`);
    }
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 1 },
);
const metricsWorker = new Worker(
  'social-metrics',
  async () => {
    if (!social) return { off: true };
    const r = await sweepMetrics(social);
    if (r.accounts) log.info('social figures read', r);
    return r;
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 1 },
);
metricsWorker.on('failed', (job, err) => {
  log.error('social figures failed', { id: job?.id, error: err.message });
});
socialWorker.on('failed', (job, err) => {
  log.error('social job failed', { job: job?.name, id: job?.id, error: err.message });
});
storeWorker.on('failed', (job, err) => {
  log.error('store job failed', { job: job?.name, id: job?.id, error: err.message });
});
pushWorker.on('failed', (job, err) => {
  log.error('push job failed', { id: job?.id, error: err.message });
});
leadsWorker.on('failed', (job, err) => {
  log.error('leads job failed', { id: job?.id, error: err.message });
});
mediaWorker.on('failed', (job, err) => {
  log.error('media job failed', { id: job?.id, error: err.message });
});

worker.on('failed', (job, err) => {
  log.error('job failed', { job: job?.name, id: job?.id, error: err.message });
});

/** Domain events from the outbox. Topics nobody handles yet complete without doing anything. */
const events = new Worker(
  DOMAIN_EVENTS,
  async (job) => {
    switch (job.name) {
      case 'webhook.meta': {
        const r = await processWebhookInbox(prisma, (job.data as { inboxId: string }).inboxId);
        if (r?.skipped.length) log.warn('webhook partly skipped', { skipped: r.skipped });
        if (r && (r.messages || r.statuses || r.calls || r.templates))
          live(r.calls ? ['inbox', 'calls'] : ['inbox']);
        if (r?.social) live(['social']);
        return r;
      }
      default:
        return { ignored: true };
    }
  },
  { connection: redis.duplicate({ maxRetriesPerRequest: null }), concurrency: 4 },
);
events.on('failed', (job, err) => {
  log.error('event failed', { job: job?.name, id: job?.id, error: err.message });
});

// Partitions on boot too, so a fresh database never misses next month's partition.
await ensureAuditPartitions(prisma).catch((e: unknown) => {
  log.error('ensure partitions on boot failed', { error: String(e) });
});

ready = true;
log.info('worker started', { healthPort: env.WORKER_HEALTH_PORT });

async function shutdown(signal: string): Promise<void> {
  log.info('shutting down', { signal });
  health.close();
  await Promise.all([
    worker.close(),
    events.close(),
    mediaWorker.close(),
    leadsWorker.close(),
    pushWorker.close(),
    storeWorker.close(),
    socialWorker.close(),
    metricsWorker.close(),
  ]);
  await Promise.all([
    maintenance.close(),
    domainEvents.close(),
    mediaQueue.close(),
    leadsQueue.close(),
    pushQueue.close(),
    storeQueue.close(),
    socialQueue.close(),
    metricsQueue.close(),
  ]);
  redis.disconnect();
  await prisma.$disconnect();
  process.exit(0);
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
