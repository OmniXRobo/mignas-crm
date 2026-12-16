import { createHash } from 'node:crypto';
import { appendAudit, encryptField, type Keyring, recordAssignment } from '@flydesk/db';
import {
  conditionGroupSchema,
  type DistributionMethod,
  groupMatches,
  type LeadFacts,
  type LeadSource,
  ROUTING_SETTINGS_DEFAULTS,
  ROUTING_SETTINGS_KEY,
  type RoutingSettings,
  routingSettingsSchema,
  type RoutingStage,
  type RuleActions,
  ruleActionsSchema,
  zonedParts,
} from '@flydesk/shared';
import { groupLeadFacts, recordGroupLead } from '@flydesk/social';
import type { Tx } from '../whatsapp/contacts.js';
import { availability, isAvailable, pickFromPool } from './distribution.js';

/**
 * The lead routing engine (ADR 0052). Called inside the transaction that files a new lead (the
 * WhatsApp webhook filing, the Meta lead form filing and the intake API), it records one
 * `lead_intakes` row per lead (unique per source and source id, so repeated webhooks do nothing),
 * evaluates the business's rules in its stage order, and hands the lead to one consultant.
 * Off until the business switches it on: until then the earlier sharing (ADR 0027/0028/0041)
 * decides, unchanged.
 */

export const LEAD_INTAKE_DETAILS_CONTEXT = 'lead_intake.details';

export async function loadRoutingSettings(
  tx: Pick<Tx, 'appSetting'>,
  organizationId: string,
): Promise<RoutingSettings> {
  const row = await tx.appSetting.findUnique({
    where: { organizationId_key: { organizationId, key: ROUTING_SETTINGS_KEY } },
  });
  const parsed = routingSettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : ROUTING_SETTINGS_DEFAULTS;
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Is this instant inside the business's working hours? */
export async function inWorkingHours(
  tx: Tx,
  organizationId: string,
  settings: RoutingSettings,
  timeZone: string,
  at: Date,
): Promise<boolean> {
  let days = settings.workDays;
  let start = settings.workStart;
  let end = settings.workEnd;
  if (!days || !start || !end) {
    const att = await tx.attendanceSettings.findUnique({ where: { organizationId } });
    days ??= att?.workDays ?? null;
    start ??= att?.workStart ?? null;
    end ??= att?.workEnd ?? null;
  }
  if (!days || !start || !end) return true;
  const p = zonedParts(at, timeZone);
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  if (!days.includes(weekday)) return false;
  const mins = p.hour * 60 + p.minute;
  const [sh, sm] = start.split(':').map(Number) as [number, number];
  const [eh, em] = end.split(':').map(Number) as [number, number];
  return mins >= sh * 60 + sm && mins < eh * 60 + em;
}

/** Arabic script in the text → "ar"; otherwise the contact's own language, if known. */
export function guessLanguage(text: string | null, preferred: string | null): string | null {
  if (text && /[؀-ۿ]/.test(text)) return 'ar';
  return preferred;
}

/** Fills campaign, ad set and ad names from the synced Meta catalogue when only ids arrived. */
export async function enrichFromCatalog(
  tx: Tx,
  organizationId: string,
  facts: LeadFacts,
): Promise<LeadFacts> {
  const f = { ...facts };
  if (f.adId) {
    const ad = await tx.metaAdCatalog.findUnique({
      where: { organizationId_kind_externalId: { organizationId, kind: 'ad', externalId: f.adId } },
    });
    if (ad) {
      f.adName ??= ad.name;
      f.adsetId ??= ad.adsetId;
      f.campaignId ??= ad.campaignId;
      f.adAccountId ??= ad.adAccountId;
    }
  }
  if (f.adsetId && !f.adsetName) {
    const s = await tx.metaAdCatalog.findUnique({
      where: {
        organizationId_kind_externalId: { organizationId, kind: 'adset', externalId: f.adsetId },
      },
    });
    f.adsetName = s?.name ?? null;
    f.campaignId ??= s?.campaignId ?? null;
  }
  if (f.campaignId && !f.campaignName) {
    const c = await tx.metaAdCatalog.findUnique({
      where: {
        organizationId_kind_externalId: {
          organizationId,
          kind: 'campaign',
          externalId: f.campaignId,
        },
      },
    });
    f.campaignName = c?.name ?? null;
    f.adAccountId ??= c?.adAccountId ?? null;
  }
  if (f.formId && !f.formName) {
    const form = await tx.metaAdCatalog.findUnique({
      where: {
        organizationId_kind_externalId: { organizationId, kind: 'form', externalId: f.formId },
      },
    });
    f.formName = form?.name ?? null;
  }
  return f;
}

interface RuleRow {
  id: string;
  name: string;
  stage: string;
  priority: number;
  createdAt: Date;
  conditions: unknown;
  actions: unknown;
  enabled: boolean;
}

/** Enabled rules in evaluation order: stage order, then priority, then oldest first. */
export function orderRules<T extends RuleRow>(
  rules: T[],
  precedence: readonly RoutingStage[],
): T[] {
  const rank = new Map(precedence.map((s, i) => [s, i]));
  return rules
    .filter((r) => rank.has(r.stage as RoutingStage))
    .sort(
      (a, b) =>
        (rank.get(a.stage as RoutingStage) ?? 0) - (rank.get(b.stage as RoutingStage) ?? 0) ||
        a.priority - b.priority ||
        a.createdAt.getTime() - b.createdAt.getTime(),
    );
}

export interface Decision {
  userId: string | null;
  rule: { id: string; name: string } | null;
  stage: RoutingStage | 'queue';
  method: DistributionMethod | 'existing' | null;
  poolId: string | null;
  actions: RuleActions | null;
  reason: string;
  /** Every rule looked at (for tests and the log). */
  trace: { id: string; name: string; stage: RoutingStage; matched: boolean; enabled: boolean }[];
}

/**
 * Decides who gets a lead. Pure decision over the database (it saves only the team's round-robin
 * position, and not even that with `dryRun`).
 */
export async function decide(
  tx: Tx,
  input: {
    organizationId: string;
    facts: LeadFacts;
    settings: RoutingSettings;
    timeZone: string;
    /** Whoever already holds the customer (chat holder or contact owner). */
    currentOwnerId: string | null;
    onlyRuleId?: string | null;
    exclude?: readonly string[];
    dryRun?: boolean;
    now?: Date;
  },
): Promise<Decision> {
  const now = input.now ?? new Date();
  const { settings, facts } = input;
  const trace: Decision['trace'] = [];
  let fallback: { rule: RuleRow; actions: RuleActions; reason: string } | null = null;

  for (const stage of settings.precedence) {
    if (stage === 'existing_customer') {
      if (!settings.keepExistingOwner || !input.currentOwnerId) continue;
      if (input.exclude?.includes(input.currentOwnerId)) continue;
      const a = await availability(
        tx,
        input.organizationId,
        [input.currentOwnerId],
        input.timeZone,
        now,
      );
      if (
        isAvailable(
          a,
          { userId: input.currentOwnerId, capacity: null },
          { onlyAvailable: true, requireSignedIn: false },
        )
      )
        return {
          userId: input.currentOwnerId,
          rule: null,
          stage,
          method: 'existing',
          poolId: null,
          actions: null,
          reason: 'Returning customer: kept with their consultant.',
          trace,
        };
      continue;
    }
    if (stage === 'default') {
      if (!settings.defaultPoolId) continue;
      const p = await pickFromPool(tx, {
        organizationId: input.organizationId,
        poolId: settings.defaultPoolId,
        facts,
        timeZone: input.timeZone,
        exclude: input.exclude,
        now,
        dryRun: input.dryRun,
      });
      if (p.userId)
        return {
          userId: p.userId,
          rule: fallback ? { id: fallback.rule.id, name: fallback.rule.name } : null,
          stage,
          method: p.method,
          poolId: settings.defaultPoolId,
          actions: fallback?.actions ?? null,
          reason: fallback
            ? `${fallback.reason} Given to the default team instead.`
            : 'No rule matched: default team.',
          trace,
        };
      continue;
    }
    const rules = await tx.leadRoutingRule.findMany({
      where: {
        organizationId: input.organizationId,
        stage,
        deletedAt: null,
        ...(input.onlyRuleId ? { id: input.onlyRuleId } : { enabled: true }),
      },
    });
    for (const rule of orderRules(rules, [stage])) {
      const g = conditionGroupSchema.safeParse(rule.conditions);
      const actions = ruleActionsSchema.safeParse(rule.actions);
      if (!g.success || !actions.success) {
        trace.push({ id: rule.id, name: rule.name, stage, matched: false, enabled: rule.enabled });
        continue;
      }
      const matched = groupMatches(g.data, facts);
      trace.push({ id: rule.id, name: rule.name, stage, matched, enabled: rule.enabled });
      if (!matched) continue;
      const act = actions.data;
      let userId: string | null = null;
      let method: DistributionMethod | null = null;
      let why = '';
      if (act.userId && !input.exclude?.includes(act.userId)) {
        const a = await availability(tx, input.organizationId, [act.userId], input.timeZone, now);
        if (
          isAvailable(
            a,
            { userId: act.userId, capacity: null },
            { onlyAvailable: true, requireSignedIn: false },
          )
        ) {
          userId = act.userId;
          method = 'direct';
        } else why = 'The chosen consultant is not available.';
      }
      if (!userId && act.poolId) {
        const p = await pickFromPool(tx, {
          organizationId: input.organizationId,
          poolId: act.poolId,
          facts,
          timeZone: input.timeZone,
          exclude: input.exclude,
          now,
          dryRun: input.dryRun,
        });
        userId = p.userId;
        method = p.method;
        why = p.reason ?? why;
      }
      if (userId)
        return {
          userId,
          rule: { id: rule.id, name: rule.name },
          stage,
          method,
          poolId: act.poolId,
          actions: act,
          reason: `Matched "${rule.name}".`,
          trace,
        };
      // The rule decides department, labels and category even when nobody is free; the person
      // comes from the next stages.
      fallback ??= {
        rule,
        actions: act,
        reason: `Matched "${rule.name}" but ${why || 'it names no consultant or team.'}`,
      };
    }
  }
  return {
    userId: null,
    rule: fallback ? { id: fallback.rule.id, name: fallback.rule.name } : null,
    stage: 'queue',
    method: null,
    poolId: null,
    actions: fallback?.actions ?? null,
    reason: fallback
      ? `${fallback.reason} Waiting in the unassigned queue.`
      : 'No rule matched and no default team: waiting in the unassigned queue.',
    trace,
  };
}

export interface RouteInput {
  organizationId: string;
  source: LeadSource;
  sourceRef: string;
  facts: LeadFacts;
  contactId: string | null;
  conversationId: string | null;
  channelAccountId: string | null;
  /** Current holder of the chat (or the contact's owner). */
  currentOwnerId: string | null;
  phoneDigits?: string | null;
  email?: string | null;
  /** Name, email and message, encrypted when a key is given. */
  details?: Record<string, unknown> | null;
  keyring?: Keyring | null;
  now?: Date;
  /**
   * Record the lead even while lead automation is off (the intake API, whose leads have no
   * other home): it then waits in the unassigned queue.
   */
  alwaysRecord?: boolean;
}

export interface RouteResult {
  intakeId: string;
  /** The person to hold the chat; undefined = routing is off (use the earlier sharing). */
  assigneeId: string | null | undefined;
  created: boolean;
  decision: Decision | null;
}

/**
 * Routes one lead: idempotent per (source, sourceRef); a lead already waiting unassigned on the
 * same chat is tried again instead of recorded twice. Applies the decision to the chat and the
 * contact, with the history line, labels, status, follow-up and notifications.
 */
export async function routeLead(tx: Tx, input: RouteInput): Promise<RouteResult | null> {
  const settings = await loadRoutingSettings(tx, input.organizationId);
  if (!settings.enabled && !input.alwaysRecord) return null;
  const now = input.now ?? new Date();
  const existing = await tx.leadIntake.findUnique({
    where: {
      organizationId_source_sourceRef: {
        organizationId: input.organizationId,
        source: input.source,
        sourceRef: input.sourceRef,
      },
    },
  });
  if (existing)
    return { intakeId: existing.id, assigneeId: undefined, created: false, decision: null };

  const org = await tx.organization.findUniqueOrThrow({
    where: { id: input.organizationId },
    select: { timezone: true },
  });
  const facts: LeadFacts = await enrichFromCatalog(tx, input.organizationId, {
    ...input.facts,
    inWorkingHours: await inWorkingHours(tx, input.organizationId, settings, org.timezone, now),
  });
  // A lead from a Facebook or LinkedIn group post carries its reference code (ADR 0054).
  const groupLead = await groupLeadFacts(tx, input.organizationId, facts);

  // Repeat enquiries: same chat waiting unassigned → try that one again.
  const waiting = input.conversationId
    ? await tx.leadIntake.findFirst({
        where: {
          organizationId: input.organizationId,
          conversationId: input.conversationId,
          status: 'unassigned',
        },
        orderBy: { createdAt: 'desc' },
      })
    : null;

  const phoneHash = input.phoneDigits ? sha256(input.phoneDigits) : null;
  const emailHash = input.email ? sha256(input.email.trim().toLowerCase()) : null;
  const windowStart = new Date(now.getTime() - settings.duplicateWindowDays * 86_400_000);
  const repeatOf =
    !waiting && (phoneHash || emailHash || input.contactId)
      ? await tx.leadIntake.findFirst({
          where: {
            organizationId: input.organizationId,
            createdAt: { gte: windowStart },
            OR: [
              ...(phoneHash ? [{ phoneHash }] : []),
              ...(emailHash ? [{ emailHash }] : []),
              ...(input.contactId ? [{ contactId: input.contactId }] : []),
            ],
          },
          orderBy: { createdAt: 'desc' },
        })
      : null;
  facts.existingCustomer ||= Boolean(repeatOf) || Boolean(input.currentOwnerId);
  const currentOwnerId = input.currentOwnerId ?? repeatOf?.assigneeId ?? null;

  let decision: Decision = settings.enabled
    ? await decide(tx, {
        organizationId: input.organizationId,
        facts,
        settings,
        timeZone: org.timezone,
        currentOwnerId,
        now,
      })
    : {
        userId: null,
        rule: null,
        stage: 'queue',
        method: null,
        poolId: null,
        actions: null,
        reason: 'Lead automation is off: waiting in the unassigned queue.',
        trace: [],
      };
  if (
    decision.userId &&
    !facts.inWorkingHours &&
    settings.outsideHours === 'queue' &&
    decision.method !== 'existing'
  )
    decision = {
      ...decision,
      userId: null,
      stage: 'queue',
      reason: `${decision.reason} Outside working hours: waiting in the queue.`,
    };

  /** A repeat enquiry that went back to the consultant who already has the earlier lead. */
  const status = !decision.userId
    ? 'unassigned'
    : repeatOf && repeatOf.assigneeId === decision.userId
      ? 'duplicate'
      : 'assigned';
  const actions = decision.actions;
  const notify = new Set<string>(actions?.notifyUserIds ?? []);
  if (decision.userId) notify.add(decision.userId);
  const data = {
    status,
    contactId: input.contactId,
    conversationId: input.conversationId,
    channelAccountId: input.channelAccountId,
    facts: facts as unknown as object,
    ruleId: decision.rule?.id ?? null,
    ruleName: decision.rule?.name ?? null,
    stage: decision.stage,
    method: decision.method,
    poolId: decision.poolId,
    departmentId: actions?.departmentId ?? null,
    assigneeId: decision.userId,
    category: actions?.category ?? null,
    priority: actions?.priority ?? null,
    reason: decision.reason.slice(0, 500),
    assignedAt: decision.userId ? now : null,
    pastAssigneeIds: decision.userId ? [decision.userId] : [],
    notifyUserIds: [...notify],
    notifyKind: decision.userId ? 'new' : notify.size ? 'unassigned' : null,
    notifiedAt: notify.size ? null : now,
  };
  const intake = waiting
    ? await tx.leadIntake.update({ where: { id: waiting.id }, data })
    : await tx.leadIntake.create({
        data: {
          ...data,
          organizationId: input.organizationId,
          source: input.source,
          sourceRef: input.sourceRef,
          phoneHash,
          emailHash,
          repeatOfId: repeatOf?.id ?? null,
          detailsEnc:
            input.details && input.keyring
              ? Buffer.from(
                  encryptField(
                    input.keyring,
                    JSON.stringify(input.details),
                    LEAD_INTAKE_DETAILS_CONTEXT,
                  ),
                )
              : null,
        },
      });

  if (groupLead)
    await recordGroupLead(tx, {
      organizationId: input.organizationId,
      leadIntakeId: intake.id,
      ...groupLead,
    });

  await applyDecision(tx, {
    organizationId: input.organizationId,
    intakeId: intake.id,
    contactId: input.contactId,
    conversationId: input.conversationId,
    from: currentOwnerId,
    decision,
    now,
    timeZone: org.timezone,
  });
  return { intakeId: intake.id, assigneeId: decision.userId, created: !waiting, decision };
}

/** Puts the decision into effect: chat holder, contact owner, labels, status, follow-up, log. */
export async function applyDecision(
  tx: Tx,
  input: {
    organizationId: string;
    intakeId: string;
    contactId: string | null;
    conversationId: string | null;
    from: string | null;
    decision: Decision;
    now: Date;
    timeZone?: string;
  },
): Promise<void> {
  const { decision, now } = input;
  const act = decision.actions;
  if (decision.rule)
    await tx.leadRoutingRule.updateMany({
      where: { id: decision.rule.id },
      data: { matchCount: { increment: 1 }, lastMatchedAt: now },
    });
  if (input.contactId) {
    const contact = await tx.contact.findUnique({
      where: { id: input.contactId },
      select: { ownerId: true, statusId: true },
    });
    await tx.contact.update({
      where: { id: input.contactId },
      data: {
        ...(decision.userId && contact?.ownerId !== decision.userId
          ? { ownerId: decision.userId }
          : {}),
        ...(act?.statusId ? { statusId: act.statusId, statusChangedAt: now } : {}),
      },
    });
    // The status history behind the consultant report (ADR 0063).
    if (act?.statusId && contact && contact.statusId !== act.statusId) {
      const st = await tx.clientStatus.findUnique({
        where: { id: act.statusId },
        select: { stage: true },
      });
      await tx.clientStatusChange.create({
        data: {
          organizationId: input.organizationId,
          contactId: input.contactId,
          fromStatusId: contact.statusId,
          toStatusId: act.statusId,
          toStage: st?.stage ?? null,
          consultantId: decision.userId ?? null,
          changedBy: null,
          changedAt: now,
        },
      });
    }
  }
  if (input.conversationId) {
    const conv = await tx.conversation.findUnique({
      where: { id: input.conversationId },
      select: { assigneeId: true },
    });
    if (decision.userId && conv && conv.assigneeId !== decision.userId) {
      await tx.conversation.update({
        where: { id: input.conversationId },
        data: {
          assigneeId: decision.userId,
          ...(act?.departmentId ? { departmentId: act.departmentId } : {}),
          version: { increment: 1 },
        },
      });
      await recordAssignment(tx, {
        organizationId: input.organizationId,
        conversationId: input.conversationId,
        from: conv.assigneeId,
        to: decision.userId,
        by: null,
        method: 'auto_rule',
      });
    } else if (act?.departmentId)
      await tx.conversation.update({
        where: { id: input.conversationId },
        data: { departmentId: act.departmentId },
      });
    for (const labelId of act?.labelIds ?? []) {
      const label = await tx.label.findFirst({
        where: { id: labelId, organizationId: input.organizationId },
        select: { id: true },
      });
      if (label)
        await tx.conversationLabel.upsert({
          where: { conversationId_labelId: { conversationId: input.conversationId, labelId } },
          create: { conversationId: input.conversationId, labelId },
          update: {},
        });
    }
    if (decision.userId && act?.followUpMinutes) {
      await tx.appointment.create({
        data: {
          organizationId: input.organizationId,
          conversationId: input.conversationId,
          ownerId: decision.userId,
          startsAt: new Date(now.getTime() + act.followUpMinutes * 60_000),
          durationMin: 15,
          customerTimeZone: input.timeZone ?? 'Asia/Dubai',
          kind: 'phone',
          note: `Follow-up for a new lead (${decision.rule?.name ?? 'lead automation'}).`,
          remindCustomer: false,
        },
      });
    }
  }
  await tx.leadAssignmentEvent.create({
    data: {
      organizationId: input.organizationId,
      intakeId: input.intakeId,
      conversationId: input.conversationId,
      fromUserId: input.from,
      toUserId: decision.userId,
      method: decision.userId ? 'auto' : 'queue',
      reason: decision.reason.slice(0, 500),
      ruleId: decision.rule?.id ?? null,
      ruleName: decision.rule?.name ?? null,
    },
  });
  await appendAudit(tx, {
    organizationId: input.organizationId,
    actorType: 'system',
    action: decision.userId ? 'lead.auto_assigned' : 'lead.queued',
    entityType: 'lead_intake',
    entityId: input.intakeId,
    metadata: {
      conversationId: input.conversationId,
      to: decision.userId,
      rule: decision.rule?.id ?? null,
      stage: decision.stage,
      method: decision.method,
    },
  });
}
