import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { type Prisma, recordAssignment } from '@flydesk/db';
import {
  decide,
  enrichFromCatalog,
  inWorkingHours,
  loadRoutingSettings,
  META_ADS_SETTINGS_KEY,
  META_ADS_TOKEN_CONTEXT,
  parseMembers,
  resolveContact,
  routeLead,
  type StoredMetaAds,
  syncMetaCatalog,
  availability,
} from '@flydesk/inbox';
import {
  type ConditionGroup,
  countryOfPhone,
  type CountRow,
  emptyFacts,
  type escalationRuleInputSchema,
  type escalationRulePatchSchema,
  type EscalationRuleView,
  type intakeKeyInputSchema,
  type IntakeKeyView,
  type intakeQuerySchema,
  type IntakeStatus,
  type IntakeView,
  type LeadAssignmentEventView,
  type LeadAutomationOptions,
  type LeadDashboardView,
  type leadIntakeSchema,
  type LeadPriority,
  type LeadSource,
  type manualAssignSchema,
  type MetaCatalogItem,
  type metaAdsSettingsSchema,
  normalizePhone,
  type poolInputSchema,
  type poolPatchSchema,
  type PoolView,
  type DistributionMethod,
  ROUTING_SETTINGS_KEY,
  type routingRuleInputSchema,
  type routingRulePatchSchema,
  type RoutingRuleView,
  type RoutingSettings,
  type routingSettingsSchema,
  type RoutingStage,
  type routingTestSchema,
  type RoutingTestResult,
  type RuleActions,
  type RuleKind,
  scopeFilter,
  stageOf,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hiddenUserIds, MANAGEMENT, visibleUsers } from '../users/founder-privacy.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Lead automation (ADR 0052): settings, campaign and WhatsApp mappings, rules, assignment teams,
 * escalation, the lead log with manual overrides, the dashboard, Meta campaign sync and intake
 * keys. `lead_routing.manage` configures; `lead_routing.read` sees (department scope for team
 * leaders); `lead_routing.assign` overrides and works the unassigned queue.
 */
@Injectable()
export class LeadAutomationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private manager(a: StaffActor) {
    if (scopeFilter(a, 'lead_routing.manage')?.kind !== 'all') throw Problem.forbidden();
  }
  private canManage(a: StaffActor) {
    return scopeFilter(a, 'lead_routing.manage')?.kind === 'all';
  }

  /** Which leads the actor may see: everything, or their departments' leads. */
  private leadScope(
    a: StaffActor,
    key: 'lead_routing.read' | 'lead_routing.assign' = 'lead_routing.read',
  ): Prisma.LeadIntakeWhereInput {
    const f = scopeFilter(a, key);
    if (!f) throw Problem.forbidden();
    if (f.kind === 'all') return { organizationId: a.organizationId };
    if (f.kind === 'department')
      return { organizationId: a.organizationId, departmentId: { in: [...f.departmentIds] } };
    return { organizationId: a.organizationId, assigneeId: a.userId };
  }

  private audited(
    tx: Prisma.TransactionClient,
    actor: StaffActor,
    action: string,
    entityType: string,
    entityId: string,
    metadata?: Record<string, unknown>,
  ) {
    return this.audit.recordIn(tx, {
      organizationId: actor.organizationId,
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      action,
      entityType,
      entityId,
      ...(metadata ? { metadata: metadata as Prisma.InputJsonObject } : {}),
    });
  }

  private async names(actor: StaffActor, ids: (string | null)[]): Promise<Map<string, string>> {
    const want = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (!want.length) return new Map();
    const [users, hidden] = await Promise.all([
      this.prisma.db.user.findMany({
        where: { id: { in: want } },
        select: { id: true, displayName: true },
      }),
      hiddenUserIds(this.prisma, actor),
    ]);
    return new Map(users.map((u) => [u.id, hidden.includes(u.id) ? MANAGEMENT : u.displayName]));
  }

  // ───────────── Options and settings ─────────────

  async options(actor: StaffActor): Promise<LeadAutomationOptions> {
    this.leadScope(actor);
    const org = actor.organizationId;
    const db = this.prisma.db;
    const [settings, departments, pools, users, numbers, labels, statuses, meta] =
      await Promise.all([
        loadRoutingSettings(db, org),
        db.department.findMany({
          where: { organizationId: org },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        db.leadPool.findMany({
          where: { organizationId: org, deletedAt: null },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        db.user.findMany({
          where: { organizationId: org, status: 'active', deletedAt: null, ...visibleUsers(actor) },
          select: { id: true, displayName: true },
          orderBy: { displayName: 'asc' },
          take: 1000,
        }),
        db.channelAccount.findMany({
          where: { organizationId: org, phoneNumberId: { not: null } },
          select: { id: true, name: true, displayPhone: true },
          orderBy: { createdAt: 'asc' },
        }),
        db.label.findMany({
          where: { organizationId: org },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        db.clientStatus.findMany({
          where: { organizationId: org, deletedAt: null },
          select: { id: true, name: true },
          orderBy: { position: 'asc' },
        }),
        db.appSetting.findUnique({
          where: { organizationId_key: { organizationId: org, key: META_ADS_SETTINGS_KEY } },
        }),
      ]);
    const m = (meta?.value ?? null) as StoredMetaAds | null;
    return {
      settings,
      departments,
      pools,
      users: users.map((u) => ({ id: u.id, name: u.displayName })),
      numbers: numbers.map((n) => ({ id: n.id, name: n.name, phone: n.displayPhone })),
      labels,
      statuses,
      metaAds: {
        adAccountIds: m?.adAccountIds ?? [],
        hasToken: Boolean(m?.tokenEnc),
        syncedAt: m?.syncedAt ?? null,
        error: m?.error ?? null,
      },
      can: {
        manage: this.canManage(actor),
        assign: Boolean(scopeFilter(actor, 'lead_routing.assign')),
      },
    };
  }

  async saveSettings(
    actor: StaffActor,
    body: z.output<typeof routingSettingsSchema>,
  ): Promise<RoutingSettings> {
    this.manager(actor);
    if (body.defaultPoolId) await this.pool(actor, body.defaultPoolId);
    if (body.wonStatusIds.length) {
      const n = await this.prisma.db.clientStatus.count({
        where: { id: { in: body.wonStatusIds }, organizationId: actor.organizationId },
      });
      if (n !== body.wonStatusIds.length)
        throw Problem.validation([
          { path: 'wonStatusIds', message: 'Choose client statuses from the list.' },
        ]);
    }
    const before = await loadRoutingSettings(this.prisma.db, actor.organizationId);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: {
          organizationId_key: { organizationId: actor.organizationId, key: ROUTING_SETTINGS_KEY },
        },
        create: {
          organizationId: actor.organizationId,
          key: ROUTING_SETTINGS_KEY,
          value: body,
          updatedBy: actor.userId,
        },
        update: { value: body, updatedBy: actor.userId },
      });
      await this.audited(
        tx,
        actor,
        'lead_routing.settings_changed',
        'app_setting',
        actor.organizationId,
        {
          before,
          after: body,
        },
      );
    });
    return body;
  }

  // ───────────── Rules (campaign mappings, WhatsApp mappings, rules) ─────────────

  private ruleView(r: Prisma.LeadRoutingRuleGetPayload<object>): RoutingRuleView {
    return {
      id: r.id,
      kind: r.kind as RuleKind,
      name: r.name,
      description: r.description,
      enabled: r.enabled,
      priority: r.priority,
      stage: r.stage as RoutingStage,
      conditions: r.conditions as unknown as ConditionGroup,
      actions: r.actions as unknown as RuleActions,
      matchCount: r.matchCount,
      lastMatchedAt: r.lastMatchedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      version: r.version,
    };
  }

  /** Every id an action names must belong to this business. */
  private async checkActions(actor: StaffActor, a: RuleActions): Promise<void> {
    const org = actor.organizationId;
    const db = this.prisma.db;
    const bad = (path: string, message: string) =>
      Problem.validation([{ path: `actions.${path}`, message }]);
    if (
      a.departmentId &&
      !(await db.department.count({ where: { id: a.departmentId, organizationId: org } }))
    )
      throw bad('departmentId', 'Choose a department.');
    if (
      a.poolId &&
      !(await db.leadPool.count({ where: { id: a.poolId, organizationId: org, deletedAt: null } }))
    )
      throw bad('poolId', 'Choose an assignment team.');
    const people = [...(a.userId ? [a.userId] : []), ...a.notifyUserIds];
    if (people.length) {
      const n = await db.user.count({
        where: { id: { in: people }, organizationId: org, deletedAt: null },
      });
      if (n !== new Set(people).size) throw bad('userId', 'Choose people from the list.');
    }
    if (a.labelIds.length) {
      const n = await db.label.count({ where: { id: { in: a.labelIds }, organizationId: org } });
      if (n !== new Set(a.labelIds).size) throw bad('labelIds', 'Choose labels from the list.');
    }
    if (
      a.statusId &&
      !(await db.clientStatus.count({ where: { id: a.statusId, organizationId: org } }))
    )
      throw bad('statusId', 'Choose a client status.');
  }

  async listRules(actor: StaffActor, kind?: RuleKind): Promise<RoutingRuleView[]> {
    this.leadScope(actor);
    const rows = await this.prisma.db.leadRoutingRule.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null, ...(kind ? { kind } : {}) },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((r) => this.ruleView(r));
  }

  private async rule(actor: StaffActor, id: string) {
    const r = await this.prisma.db.leadRoutingRule.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!r) throw Problem.notFound();
    return r;
  }

  async createRule(
    actor: StaffActor,
    body: z.output<typeof routingRuleInputSchema>,
  ): Promise<RoutingRuleView> {
    this.manager(actor);
    await this.checkActions(actor, body.actions);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.leadRoutingRule.create({
        data: {
          organizationId: actor.organizationId,
          kind: body.kind,
          name: body.name,
          description: body.description,
          enabled: body.enabled,
          priority: body.priority,
          stage: stageOf(body.kind, body.conditions),
          conditions: body.conditions,
          actions: body.actions,
          createdBy: actor.userId,
        },
      });
      await this.audited(tx, actor, 'lead_rule.created', 'lead_routing_rule', r.id, {
        kind: r.kind,
        name: r.name,
        enabled: r.enabled,
        conditions: body.conditions,
        actions: body.actions,
      });
      return r;
    });
    return this.ruleView(row);
  }

  async updateRule(
    actor: StaffActor,
    id: string,
    body: z.output<typeof routingRulePatchSchema>,
  ): Promise<RoutingRuleView> {
    this.manager(actor);
    const r = await this.rule(actor, id);
    if (r.version !== body.version) throw Problem.conflict();
    if (body.actions) await this.checkActions(actor, body.actions);
    const conditions = body.conditions ?? (r.conditions as unknown as ConditionGroup);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const bumped = await tx.leadRoutingRule.updateMany({
        where: { id, version: body.version },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          ...(body.priority !== undefined ? { priority: body.priority } : {}),
          ...(body.conditions ? { conditions: body.conditions } : {}),
          ...(body.actions ? { actions: body.actions } : {}),
          stage: stageOf(r.kind as RuleKind, conditions),
          version: { increment: 1 },
        },
      });
      if (!bumped.count) throw Problem.conflict();
      await this.audited(tx, actor, 'lead_rule.updated', 'lead_routing_rule', id, {
        before: {
          name: r.name,
          enabled: r.enabled,
          priority: r.priority,
          conditions: r.conditions,
          actions: r.actions,
        },
        after: body,
      });
      return tx.leadRoutingRule.findUniqueOrThrow({ where: { id } });
    });
    return this.ruleView(row);
  }

  async deleteRule(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const r = await this.rule(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leadRoutingRule.update({
        where: { id },
        data: { deletedAt: new Date(), enabled: false },
      });
      await this.audited(tx, actor, 'lead_rule.deleted', 'lead_routing_rule', id, { name: r.name });
    });
  }

  /** What would happen to a sample lead: nothing is saved and nobody is assigned. */
  async test(
    actor: StaffActor,
    body: z.output<typeof routingTestSchema>,
  ): Promise<RoutingTestResult> {
    this.leadScope(actor);
    const org = await this.prisma.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timezone: true },
    });
    const settings = await loadRoutingSettings(this.prisma.db, actor.organizationId);
    if (body.ruleId) await this.rule(actor, body.ruleId);
    const result = await this.prisma.db.$transaction(async (tx) => {
      const facts = await enrichFromCatalog(tx, actor.organizationId, {
        ...emptyFacts(body.facts.source),
        ...body.facts,
      });
      return decide(tx, {
        organizationId: actor.organizationId,
        facts,
        settings: body.ruleId
          ? {
              ...settings,
              precedence: settings.precedence.filter(
                (s) => s !== 'existing_customer' && s !== 'default',
              ),
            }
          : settings,
        timeZone: org.timezone,
        currentOwnerId: null,
        onlyRuleId: body.ruleId,
        dryRun: true,
      });
    });
    const names = await this.names(actor, [result.userId]);
    return {
      rule: result.rule
        ? {
            id: result.rule.id,
            name: result.rule.name,
            stage: result.stage === 'queue' ? 'default' : result.stage,
          }
        : null,
      trace: result.trace,
      wouldAssign: result.userId
        ? { userId: result.userId, name: names.get(result.userId) ?? '' }
        : null,
      reason: result.reason,
    };
  }

  // ───────────── Assignment teams ─────────────

  private async pool(actor: StaffActor, id: string) {
    const p = await this.prisma.db.leadPool.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!p) throw Problem.validation([{ path: 'poolId', message: 'Choose an assignment team.' }]);
    return p;
  }

  async listPools(actor: StaffActor): Promise<PoolView[]> {
    this.leadScope(actor);
    const org = await this.prisma.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timezone: true },
    });
    const rows = await this.prisma.db.leadPool.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: { name: 'asc' },
    });
    const all = [...new Set(rows.flatMap((r) => parseMembers(r.members).map((m) => m.userId)))];
    const [names, a, depts] = await Promise.all([
      this.names(actor, all),
      this.prisma.db.$transaction((tx) =>
        availability(tx, actor.organizationId, all, org.timezone, new Date()),
      ),
      this.prisma.db.department.findMany({
        where: { organizationId: actor.organizationId },
        select: { id: true, name: true },
      }),
    ]);
    const dn = new Map(depts.map((d) => [d.id, d.name]));
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      departmentId: p.departmentId,
      departmentName: p.departmentId ? (dn.get(p.departmentId) ?? null) : null,
      method: p.method as DistributionMethod,
      members: parseMembers(p.members).map((m) => ({
        ...m,
        name: names.get(m.userId) ?? '',
        active: a.active.has(m.userId),
        onLeave: a.onLeave.has(m.userId),
        openLeads: a.open.get(m.userId) ?? 0,
      })),
      onlyAvailable: p.onlyAvailable,
      requireSignedIn: p.requireSignedIn,
      enabled: p.enabled,
      version: p.version,
    }));
  }

  private async checkPool(actor: StaffActor, body: Partial<z.output<typeof poolInputSchema>>) {
    if (
      body.departmentId &&
      !(await this.prisma.db.department.count({
        where: { id: body.departmentId, organizationId: actor.organizationId },
      }))
    )
      throw Problem.validation([{ path: 'departmentId', message: 'Choose a department.' }]);
    if (body.members) {
      const ids = body.members.map((m) => m.userId);
      if (new Set(ids).size !== ids.length)
        throw Problem.validation([
          { path: 'members', message: 'Each consultant can be in a team once.' },
        ]);
      const n = await this.prisma.db.user.count({
        where: { id: { in: ids }, organizationId: actor.organizationId, deletedAt: null },
      });
      if (n !== ids.length)
        throw Problem.validation([
          { path: 'members', message: 'Choose consultants from the list.' },
        ]);
    }
  }

  async createPool(actor: StaffActor, body: z.output<typeof poolInputSchema>): Promise<PoolView[]> {
    this.manager(actor);
    await this.checkPool(actor, body);
    await this.prisma.db.$transaction(async (tx) => {
      const p = await tx.leadPool.create({
        data: {
          organizationId: actor.organizationId,
          name: body.name,
          departmentId: body.departmentId,
          method: body.method,
          members: body.members,
          onlyAvailable: body.onlyAvailable,
          requireSignedIn: body.requireSignedIn,
          enabled: body.enabled,
          createdBy: actor.userId,
        },
      });
      await this.audited(tx, actor, 'lead_pool.created', 'lead_pool', p.id, {
        name: p.name,
        method: p.method,
        members: body.members,
      });
    });
    return this.listPools(actor);
  }

  async updatePool(
    actor: StaffActor,
    id: string,
    body: z.output<typeof poolPatchSchema>,
  ): Promise<PoolView[]> {
    this.manager(actor);
    const p = await this.pool(actor, id);
    if (p.version !== body.version) throw Problem.conflict();
    await this.checkPool(actor, body);
    const { version, members, ...rest } = body;
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.leadPool.updateMany({
        where: { id, version },
        data: {
          ...rest,
          ...(members ? { members: members } : {}),
          // A new method starts its turn order afresh.
          ...(rest.method && rest.method !== p.method ? { rrState: {} } : {}),
          version: { increment: 1 },
        },
      });
      if (!r.count) throw Problem.conflict();
      await this.audited(tx, actor, 'lead_pool.updated', 'lead_pool', id, {
        before: { name: p.name, method: p.method, members: p.members, enabled: p.enabled },
        after: body,
      });
    });
    return this.listPools(actor);
  }

  async deletePool(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const p = await this.pool(actor, id);
    const used = await this.prisma.db.leadRoutingRule.count({
      where: {
        organizationId: actor.organizationId,
        deletedAt: null,
        actions: { path: ['poolId'], equals: id },
      },
    });
    if (used) throw Problem.conflict('Rules still use this team: change them first.');
    const settings = await loadRoutingSettings(this.prisma.db, actor.organizationId);
    if (settings.defaultPoolId === id)
      throw Problem.conflict('This is the default team: choose another one first.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leadPool.update({ where: { id }, data: { deletedAt: new Date(), enabled: false } });
      await this.audited(tx, actor, 'lead_pool.deleted', 'lead_pool', id, { name: p.name });
    });
  }

  // ───────────── Escalation ─────────────

  private escalationView(r: Prisma.LeadEscalationRuleGetPayload<object>): EscalationRuleView {
    return {
      id: r.id,
      name: r.name,
      enabled: r.enabled,
      poolId: r.poolId,
      responseMinutes: r.responseMinutes,
      action: r.action as EscalationRuleView['action'],
      supervisorIds: r.supervisorIds,
      maxReassignments: r.maxReassignments,
      workingHoursOnly: r.workingHoursOnly,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async listEscalations(actor: StaffActor): Promise<EscalationRuleView[]> {
    this.leadScope(actor);
    const rows = await this.prisma.db.leadEscalationRule.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: { responseMinutes: 'asc' },
    });
    return rows.map((r) => this.escalationView(r));
  }

  private async checkEscalation(
    actor: StaffActor,
    b: Partial<z.output<typeof escalationRuleInputSchema>>,
  ) {
    if (b.poolId) await this.pool(actor, b.poolId);
    if (b.supervisorIds?.length) {
      const n = await this.prisma.db.user.count({
        where: { id: { in: b.supervisorIds }, organizationId: actor.organizationId },
      });
      if (n !== new Set(b.supervisorIds).size)
        throw Problem.validation([
          { path: 'supervisorIds', message: 'Choose people from the list.' },
        ]);
    }
    if (b.action && b.action !== 'reassign' && b.supervisorIds && !b.supervisorIds.length)
      throw Problem.validation([{ path: 'supervisorIds', message: 'Choose who is told.' }]);
  }

  async createEscalation(
    actor: StaffActor,
    body: z.output<typeof escalationRuleInputSchema>,
  ): Promise<EscalationRuleView> {
    this.manager(actor);
    await this.checkEscalation(actor, body);
    const row = await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.leadEscalationRule.create({
        data: { ...body, organizationId: actor.organizationId, createdBy: actor.userId },
      });
      await this.audited(tx, actor, 'lead_escalation.created', 'lead_escalation_rule', r.id, {
        ...body,
      });
      return r;
    });
    return this.escalationView(row);
  }

  async updateEscalation(
    actor: StaffActor,
    id: string,
    body: z.output<typeof escalationRulePatchSchema>,
  ): Promise<EscalationRuleView> {
    this.manager(actor);
    const r = await this.prisma.db.leadEscalationRule.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!r) throw Problem.notFound();
    if (r.version !== body.version) throw Problem.conflict();
    await this.checkEscalation(actor, body);
    const { version, ...rest } = body;
    const row = await this.prisma.db.$transaction(async (tx) => {
      const n = await tx.leadEscalationRule.updateMany({
        where: { id, version },
        data: { ...rest, version: { increment: 1 } },
      });
      if (!n.count) throw Problem.conflict();
      await this.audited(tx, actor, 'lead_escalation.updated', 'lead_escalation_rule', id, {
        before: this.escalationView(r),
        after: rest,
      });
      return tx.leadEscalationRule.findUniqueOrThrow({ where: { id } });
    });
    return this.escalationView(row);
  }

  async deleteEscalation(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const r = await this.prisma.db.leadEscalationRule.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!r) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leadEscalationRule.update({
        where: { id },
        data: { deletedAt: new Date(), enabled: false },
      });
      await this.audited(tx, actor, 'lead_escalation.deleted', 'lead_escalation_rule', id, {
        name: r.name,
      });
    });
  }

  // ───────────── Leads and logs ─────────────

  private async intakeViews(
    actor: StaffActor,
    rows: Prisma.LeadIntakeGetPayload<object>[],
  ): Promise<IntakeView[]> {
    const names = await this.names(
      actor,
      rows.map((r) => r.assigneeId),
    );
    const contactIds = [
      ...new Set(rows.map((r) => r.contactId).filter((x): x is string => Boolean(x))),
    ];
    const poolIds = [...new Set(rows.map((r) => r.poolId).filter((x): x is string => Boolean(x)))];
    const deptIds = [
      ...new Set(rows.map((r) => r.departmentId).filter((x): x is string => Boolean(x))),
    ];
    const [contacts, pools, depts] = await Promise.all([
      contactIds.length
        ? this.prisma.db.contact.findMany({
            where: { id: { in: contactIds } },
            select: { id: true, displayName: true },
          })
        : [],
      poolIds.length
        ? this.prisma.db.leadPool.findMany({
            where: { id: { in: poolIds } },
            select: { id: true, name: true },
          })
        : [],
      deptIds.length
        ? this.prisma.db.department.findMany({
            where: { id: { in: deptIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);
    const cn = new Map(contacts.map((c) => [c.id, c.displayName]));
    const pn = new Map(pools.map((p) => [p.id, p.name]));
    const dn = new Map(depts.map((d) => [d.id, d.name]));
    return rows.map((r) => {
      const f = (r.facts ?? {}) as Record<string, unknown>;
      const str = (k: string) => (typeof f[k] === 'string' ? f[k] : null);
      return {
        id: r.id,
        source: r.source as LeadSource,
        contactId: r.contactId,
        contactName: r.contactId ? (cn.get(r.contactId) ?? null) : null,
        conversationId: r.conversationId,
        status: r.status as IntakeStatus,
        assignee: r.assigneeId ? { id: r.assigneeId, name: names.get(r.assigneeId) ?? '' } : null,
        department: r.departmentId ? (dn.get(r.departmentId) ?? null) : null,
        pool: r.poolId ? (pn.get(r.poolId) ?? null) : null,
        rule: r.ruleId ? { id: r.ruleId, name: r.ruleName ?? '' } : null,
        stage: (r.stage ?? null) as IntakeView['stage'],
        method: r.method,
        category: r.category,
        priority: (r.priority ?? null) as LeadPriority | null,
        campaignName: str('campaignName') ?? str('utmCampaign'),
        adName: str('adName') ?? str('referralHeadline'),
        adId: str('adId'),
        reason: r.reason,
        repeat: Boolean(r.repeatOfId),
        receivedAt: r.createdAt.toISOString(),
        firstResponseAt: r.firstResponseAt?.toISOString() ?? null,
        escalations: r.escalations,
      };
    });
  }

  async intakes(
    actor: StaffActor,
    q: z.output<typeof intakeQuerySchema>,
  ): Promise<{ rows: IntakeView[]; more: boolean }> {
    const take = 50;
    const rows = await this.prisma.db.leadIntake.findMany({
      where: {
        ...this.leadScope(actor),
        ...(q.status !== 'all' ? { status: q.status } : {}),
        ...(q.source ? { source: q.source } : {}),
        ...(q.assigneeId ? { assigneeId: q.assigneeId } : {}),
        ...(q.ruleId ? { ruleId: q.ruleId } : {}),
        ...(q.from || q.to
          ? {
              createdAt: {
                ...(q.from ? { gte: new Date(q.from) } : {}),
                ...(q.to ? { lt: new Date(q.to) } : {}),
              },
            }
          : {}),
        ...(q.q
          ? {
              OR: [
                { ruleName: { contains: q.q, mode: 'insensitive' } },
                { facts: { path: ['campaignName'], string_contains: q.q } },
                { facts: { path: ['adName'], string_contains: q.q } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * take,
      take: take + 1,
    });
    return { rows: await this.intakeViews(actor, rows.slice(0, take)), more: rows.length > take };
  }

  async events(
    actor: StaffActor,
    intakeId: string | null,
    page = 1,
  ): Promise<{ rows: LeadAssignmentEventView[]; more: boolean }> {
    const scope = this.leadScope(actor);
    if (intakeId) {
      const ok = await this.prisma.db.leadIntake.count({ where: { ...scope, id: intakeId } });
      if (!ok) throw Problem.notFound();
    }
    const take = 100;
    const rows = await this.prisma.db.leadAssignmentEvent.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(intakeId ? { intakeId } : {}),
        ...(scope.departmentId
          ? {
              intakeId: {
                in: (
                  await this.prisma.db.leadIntake.findMany({
                    where: scope,
                    select: { id: true },
                    take: 5000,
                  })
                ).map((r) => r.id),
              },
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * take,
      take: take + 1,
    });
    const names = await this.names(
      actor,
      rows.flatMap((r) => [r.fromUserId, r.toUserId, r.byUserId]),
    );
    const n = (id: string | null) => (id ? (names.get(id) ?? null) : null);
    return {
      rows: rows.slice(0, take).map((r) => ({
        id: r.id,
        intakeId: r.intakeId,
        conversationId: r.conversationId,
        from: n(r.fromUserId),
        to: n(r.toUserId),
        by: r.byUserId ? n(r.byUserId) : null,
        method: r.method,
        reason: r.reason,
        rule: r.ruleName,
        at: r.createdAt.toISOString(),
      })),
      more: rows.length > take,
    };
  }

  /** A manager's override (or taking a lead from the unassigned queue), with the reason. */
  async assign(
    actor: StaffActor,
    intakeId: string,
    body: z.output<typeof manualAssignSchema>,
  ): Promise<IntakeView> {
    const scope = this.leadScope(actor, 'lead_routing.assign');
    const lead = await this.prisma.db.leadIntake.findFirst({ where: { ...scope, id: intakeId } });
    if (!lead) throw Problem.notFound();
    if (body.userId) {
      const u = await this.prisma.db.user.count({
        where: {
          id: body.userId,
          organizationId: actor.organizationId,
          status: 'active',
          deletedAt: null,
          ...visibleUsers(actor),
        },
      });
      if (!u)
        throw Problem.validation([{ path: 'userId', message: 'Choose an active consultant.' }]);
    }
    const now = new Date();
    await this.prisma.db.$transaction(async (tx) => {
      const conv = lead.conversationId
        ? await tx.conversation.findUnique({
            where: { id: lead.conversationId },
            select: { assigneeId: true, channelAccount: { select: { onBusinessApp: true } } },
          })
        : null;
      // A chat on a consultant's own number stays with them (ADR 0034, 0073): only the lead moves.
      const stays = Boolean(conv?.channelAccount.onBusinessApp);
      if (lead.conversationId && !stays) {
        await tx.conversation.update({
          where: { id: lead.conversationId },
          data: { assigneeId: body.userId, version: { increment: 1 } },
        });
        await recordAssignment(tx, {
          organizationId: actor.organizationId,
          conversationId: lead.conversationId,
          from: conv?.assigneeId ?? null,
          to: body.userId,
          by: actor.userId,
          method: 'manual_override',
        });
      }
      if (lead.contactId && body.userId)
        await tx.contact.update({ where: { id: lead.contactId }, data: { ownerId: body.userId } });
      await tx.leadIntake.update({
        where: { id: lead.id },
        data: {
          status: body.userId ? 'assigned' : 'unassigned',
          assigneeId: body.userId,
          assignedAt: body.userId ? now : null,
          method: 'manual',
          stage: 'manual',
          reason: body.reason,
          firstResponseAt: null,
          ...(stays && conv?.assigneeId !== body.userId ? { conversationId: null } : {}),
          pastAssigneeIds: body.userId
            ? [...new Set([...lead.pastAssigneeIds, body.userId])]
            : lead.pastAssigneeIds,
          notifyUserIds: body.userId ? [body.userId] : [],
          notifyKind: 'new',
          notifiedAt: body.userId ? null : now,
        },
      });
      await tx.leadAssignmentEvent.create({
        data: {
          organizationId: actor.organizationId,
          intakeId: lead.id,
          conversationId: lead.conversationId,
          fromUserId: lead.assigneeId,
          toUserId: body.userId,
          byUserId: actor.userId,
          method: 'manual_override',
          reason: body.reason,
        },
      });
      await this.audited(tx, actor, 'lead.manually_assigned', 'lead_intake', lead.id, {
        from: lead.assigneeId,
        to: body.userId,
        reason: body.reason,
      });
    });
    const [v] = await this.intakeViews(actor, [
      await this.prisma.db.leadIntake.findUniqueOrThrow({ where: { id: lead.id } }),
    ]);
    if (!v) throw Problem.notFound();
    return v;
  }

  // ───────────── Dashboard ─────────────

  async dashboard(actor: StaffActor, days: number): Promise<LeadDashboardView> {
    const scope = this.leadScope(actor);
    const since = new Date(Date.now() - days * 86_400_000);
    const settings = await loadRoutingSettings(this.prisma.db, actor.organizationId);
    const rows = await this.prisma.db.leadIntake.findMany({
      where: { ...scope, createdAt: { gte: since } },
      select: {
        id: true,
        source: true,
        status: true,
        method: true,
        stage: true,
        assigneeId: true,
        departmentId: true,
        ruleId: true,
        ruleName: true,
        facts: true,
        contactId: true,
        assignedAt: true,
        firstResponseAt: true,
        repeatOfId: true,
      },
      take: 50_000,
    });
    const won = new Set<string>();
    if (settings.wonStatusIds.length) {
      const ids = [...new Set(rows.map((r) => r.contactId).filter((x): x is string => Boolean(x)))];
      for (let i = 0; i < ids.length; i += 5000) {
        const cs = await this.prisma.db.contact.findMany({
          where: { id: { in: ids.slice(i, i + 5000) }, statusId: { in: settings.wonStatusIds } },
          select: { id: true },
        });
        for (const c of cs) won.add(c.id);
      }
    }
    const conv = (r: (typeof rows)[number]) => (r.contactId && won.has(r.contactId) ? 1 : 0);
    const [deps, names] = await Promise.all([
      this.prisma.db.department.findMany({
        where: { organizationId: actor.organizationId },
        select: { id: true, name: true },
      }),
      this.names(
        actor,
        rows.map((r) => r.assigneeId),
      ),
    ]);
    const dn = new Map(deps.map((d) => [d.id, d.name]));
    const tally = (
      key: (r: (typeof rows)[number]) => { key: string; label: string } | null,
    ): CountRow[] => {
      const m = new Map<string, CountRow>();
      for (const r of rows) {
        const k = key(r);
        if (!k) continue;
        const row = m.get(k.key) ?? { key: k.key, label: k.label, count: 0, converted: 0 };
        row.count++;
        row.converted += conv(r);
        m.set(k.key, row);
      }
      return [...m.values()].sort((a, b) => b.count - a.count).slice(0, 25);
    };
    const fact = (r: (typeof rows)[number], k: string) => {
      const v = (r.facts as Record<string, unknown> | null)?.[k];
      return typeof v === 'string' && v ? v : null;
    };
    const mins = (r: (typeof rows)[number]) =>
      r.assignedAt && r.firstResponseAt
        ? (r.firstResponseAt.getTime() - r.assignedAt.getTime()) / 60_000
        : null;
    const avg = (xs: (number | null)[]) => {
      const ok = xs.filter((x): x is number => x !== null && x >= 0);
      return ok.length ? Math.round(ok.reduce((a, b) => a + b, 0) / ok.length) : null;
    };
    const byConsultant = tally((r) =>
      r.assigneeId ? { key: r.assigneeId, label: names.get(r.assigneeId) ?? '' } : null,
    ).map((c) => ({
      ...c,
      avgResponseMinutes: avg(rows.filter((r) => r.assigneeId === c.key).map(mins)),
    }));
    // Workload: open chats per consultant in the teams.
    const pools = await this.prisma.db.leadPool.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
    });
    const memberIds = [
      ...new Set(pools.flatMap((p) => parseMembers(p.members).map((m) => m.userId))),
    ];
    const org = await this.prisma.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timezone: true },
    });
    const a = await this.prisma.db.$transaction((tx) =>
      availability(tx, actor.organizationId, memberIds, org.timezone, new Date()),
    );
    const memberNames = await this.names(actor, memberIds);
    const events = await this.events(actor, null, 1);
    return {
      days,
      total: rows.length,
      autoAssigned: rows.filter((r) => r.status === 'assigned' && r.method !== 'manual').length,
      manuallyAssigned: rows.filter((r) => r.method === 'manual').length,
      unassigned: rows.filter((r) => r.status === 'unassigned').length,
      duplicates: rows.filter((r) => r.repeatOfId).length,
      avgResponseMinutes: avg(rows.map(mins)),
      conversionRate:
        settings.wonStatusIds.length && rows.length
          ? Math.round((rows.filter((r) => conv(r)).length / rows.length) * 1000) / 10
          : null,
      bySource: tally((r) => ({ key: r.source, label: r.source })),
      byCampaign: tally((r) => {
        const id = fact(r, 'campaignId');
        const name = fact(r, 'campaignName') ?? fact(r, 'utmCampaign');
        return id || name ? { key: id ?? name ?? '', label: name ?? id ?? '' } : null;
      }),
      byAd: tally((r) => {
        const id = fact(r, 'adId');
        const name = fact(r, 'adName') ?? fact(r, 'referralHeadline');
        return id || name ? { key: id ?? name ?? '', label: name ?? id ?? '' } : null;
      }),
      byConsultant,
      byDepartment: tally((r) =>
        r.departmentId ? { key: r.departmentId, label: dn.get(r.departmentId) ?? '' } : null,
      ),
      byRule: tally((r) =>
        r.ruleId
          ? { key: r.ruleId, label: r.ruleName ?? '' }
          : r.stage
            ? { key: r.stage, label: r.stage }
            : null,
      ),
      workload: memberIds
        .map((id) => ({
          userId: id,
          name: memberNames.get(id) ?? '',
          openLeads: a.open.get(id) ?? 0,
          onLeave: a.onLeave.has(id),
        }))
        .sort((x, y) => y.openLeads - x.openLeads),
      recent: events.rows.slice(0, 20),
    };
  }

  // ───────────── Meta campaign sync ─────────────

  async saveMetaAds(
    actor: StaffActor,
    body: z.output<typeof metaAdsSettingsSchema>,
  ): Promise<void> {
    this.manager(actor);
    const key = { organizationId: actor.organizationId, key: META_ADS_SETTINGS_KEY };
    const row = await this.prisma.db.appSetting.findUnique({ where: { organizationId_key: key } });
    const prev = (row?.value ?? null) as StoredMetaAds | null;
    const tokenEnc =
      body.accessToken === null
        ? null
        : body.accessToken
          ? Buffer.from(this.crypto.encrypt(body.accessToken, META_ADS_TOKEN_CONTEXT)).toString(
              'base64',
            )
          : (prev?.tokenEnc ?? null);
    const value: StoredMetaAds = {
      adAccountIds: body.adAccountIds.map((a) => (a.startsWith('act_') ? a : `act_${a}`)),
      tokenEnc,
      syncedAt: prev?.syncedAt ?? null,
      error: prev?.error ?? null,
    };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: { organizationId_key: key },
        create: {
          ...key,
          value: value as unknown as Prisma.InputJsonValue,
          updatedBy: actor.userId,
        },
        update: { value: value as unknown as Prisma.InputJsonValue, updatedBy: actor.userId },
      });
      // The token itself never reaches the log: only that it changed.
      await this.audited(
        tx,
        actor,
        'lead_routing.meta_ads_changed',
        'app_setting',
        actor.organizationId,
        {
          adAccountIds: value.adAccountIds,
          tokenChanged: body.accessToken !== undefined && body.accessToken !== '',
        },
      );
    });
  }

  async syncMeta(
    actor: StaffActor,
  ): Promise<{ campaigns: number; adsets: number; ads: number; forms: number; errors: string[] }> {
    this.manager(actor);
    const r = await syncMetaCatalog(
      {
        prisma: this.prisma.db,
        keyring: this.crypto.keyring,
        graphBase: this.env.META_GRAPH_BASE_URL,
        graphVersion: this.env.META_GRAPH_VERSION,
      },
      actor.organizationId,
    );
    await this.audit.record({
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: 'lead_routing.meta_synced',
      entityType: 'app_setting',
      entityId: actor.organizationId,
      metadata: {
        campaigns: r.campaigns,
        adsets: r.adsets,
        ads: r.ads,
        forms: r.forms,
        errors: r.errors.length,
      },
    });
    return r;
  }

  async catalog(
    actor: StaffActor,
    kind: MetaCatalogItem['kind'] | undefined,
    q: string | undefined,
  ): Promise<MetaCatalogItem[]> {
    this.leadScope(actor);
    const rows = await this.prisma.db.metaAdCatalog.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(kind ? { kind } : {}),
        ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { externalId: q }] } : {}),
      },
      orderBy: { name: 'asc' },
      take: 500,
    });
    return rows.map((r) => ({
      kind: r.kind as MetaCatalogItem['kind'],
      externalId: r.externalId,
      name: r.name,
      campaignId: r.campaignId,
      adsetId: r.adsetId,
      adAccountId: r.adAccountId,
      status: r.status,
    }));
  }

  // ───────────── Intake keys and the intake API ─────────────

  async keys(actor: StaffActor): Promise<IntakeKeyView[]> {
    this.manager(actor);
    const rows = await this.prisma.db.leadIntakeKey.findMany({
      where: { organizationId: actor.organizationId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((k) => ({
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      createdAt: k.createdAt.toISOString(),
      revokedAt: k.revokedAt?.toISOString() ?? null,
    }));
  }

  /** A new key, shown once. */
  async createKey(
    actor: StaffActor,
    body: z.output<typeof intakeKeyInputSchema>,
  ): Promise<{ id: string; key: string }> {
    this.manager(actor);
    const key = `fdl_${randomBytes(24).toString('base64url')}`;
    const row = await this.prisma.db.$transaction(async (tx) => {
      const k = await tx.leadIntakeKey.create({
        data: {
          organizationId: actor.organizationId,
          name: body.name,
          prefix: key.slice(0, 10),
          keyHash: sha256(key),
          createdBy: actor.userId,
        },
      });
      await this.audited(tx, actor, 'lead_intake_key.created', 'lead_intake_key', k.id, {
        name: k.name,
        prefix: k.prefix,
      });
      return k;
    });
    return { id: row.id, key };
  }

  async revokeKey(actor: StaffActor, id: string): Promise<void> {
    this.manager(actor);
    const k = await this.prisma.db.leadIntakeKey.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!k) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leadIntakeKey.update({ where: { id }, data: { revokedAt: new Date() } });
      await this.audited(tx, actor, 'lead_intake_key.revoked', 'lead_intake_key', id, {
        name: k.name,
      });
    });
  }

  /**
   * A lead from a website, landing page or integration. Authenticated by an intake key; the same
   * `externalId` twice is filed once. With a phone number and a WhatsApp number connected the
   * lead gets a chat (the first message to them must then be a template); otherwise a contact.
   */
  async intake(
    authorization: string | undefined,
    body: z.output<typeof leadIntakeSchema>,
  ): Promise<{ id: string; status: IntakeStatus; duplicate: boolean }> {
    const key = /^Bearer\s+(fdl_[A-Za-z0-9_-]{20,})$/.exec(authorization ?? '')?.[1];
    if (!key)
      throw Problem.unauthenticated('Send the intake key as "Authorization: Bearer fdl_…".');
    const k = await this.prisma.db.leadIntakeKey.findUnique({ where: { keyHash: sha256(key) } });
    if (!k || k.revokedAt) throw Problem.unauthenticated('This intake key is not valid.');
    const organizationId = k.organizationId;
    await this.prisma.db.leadIntakeKey.update({
      where: { id: k.id },
      data: { lastUsedAt: new Date() },
    });
    const existing = await this.prisma.db.leadIntake.findUnique({
      where: {
        organizationId_source_sourceRef: {
          organizationId,
          source: body.source,
          sourceRef: `api:${body.externalId}`,
        },
      },
    });
    if (existing)
      return { id: existing.id, status: existing.status as IntakeStatus, duplicate: true };

    const phone = normalizePhone(body.phone);
    const r = await this.prisma.db.$transaction(
      async (tx) => {
        const account = phone
          ? await tx.channelAccount.findFirst({
              where: {
                organizationId,
                enabled: true,
                accessTokenEnc: { not: null },
                phoneNumberId: { not: null },
                onBusinessApp: false,
              },
              orderBy: { createdAt: 'asc' },
            })
          : null;
        let contactId: string | null;
        let conversationId: string | null = null;
        let currentOwnerId: string | null;
        let known = false;
        const display = body.name ?? body.email ?? (phone ? `+${phone}` : 'Website lead');
        if (phone && account) {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${account.phoneNumberId ?? ''}))::text AS locked`;
          known = Boolean(
            await tx.contactIdentity.findFirst({
              where: { organizationId, channel: 'whatsapp', waId: phone },
              select: { id: true },
            }),
          );
          contactId = await resolveContact(tx, account, {
            bsuid: undefined,
            parentBsuid: undefined,
            waId: phone,
            username: undefined,
            profileName: undefined,
          });
          if (!known)
            await tx.contact.update({ where: { id: contactId }, data: { displayName: display } });
          const conv =
            (await tx.conversation.findUnique({
              where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
            })) ??
            (await tx.conversation.create({
              data: {
                organizationId,
                branchId: account.branchId,
                channelAccountId: account.id,
                contactId,
                departmentId: account.departmentId,
                lastMessageAt: new Date(),
                lastMessagePreview: `${body.source === 'website' ? 'Website' : 'New'} lead`,
              },
            }));
          conversationId = conv.id;
          currentOwnerId = conv.assigneeId;
        } else {
          const prior = body.email
            ? await tx.leadIntake.findFirst({
                where: {
                  organizationId,
                  emailHash: sha256(body.email.toLowerCase()),
                  contactId: { not: null },
                },
                orderBy: { createdAt: 'desc' },
              })
            : null;
          if (prior?.contactId) {
            contactId = prior.contactId;
            known = true;
          } else {
            const branch = await tx.branch.findFirstOrThrow({
              where: { organizationId },
              orderBy: { createdAt: 'asc' },
            });
            const c = await tx.contact.create({
              data: { organizationId, branchId: branch.id, displayName: display },
            });
            contactId = c.id;
          }
          const owner = await tx.contact.findUnique({
            where: { id: contactId },
            select: { ownerId: true },
          });
          currentOwnerId = owner?.ownerId ?? null;
        }
        const facts = {
          ...emptyFacts(body.source),
          campaignId: body.campaignId,
          campaignName: body.campaignName,
          adId: body.adId,
          adName: body.adName,
          channelAccountId: account?.id ?? null,
          message: body.message,
          country: body.country?.toUpperCase() ?? countryOfPhone(phone),
          language: body.language,
          service: body.service,
          utmSource: body.utmSource,
          utmMedium: body.utmMedium,
          utmCampaign: body.utmCampaign,
          existingCustomer: known,
        };
        return routeLead(tx, {
          organizationId,
          source: body.source,
          sourceRef: `api:${body.externalId}`,
          facts,
          contactId,
          conversationId,
          channelAccountId: account?.id ?? null,
          currentOwnerId,
          phoneDigits: phone,
          email: body.email,
          details: {
            name: body.name,
            email: body.email,
            phone: body.phone,
            message: body.message,
            pageUrl: body.pageUrl,
            consent: body.consent,
          },
          keyring: this.crypto.keyring,
          alwaysRecord: true,
        });
      },
      { timeout: 30_000 },
    );
    if (!r) throw Problem.conflict();
    const row = await this.prisma.db.leadIntake.findUniqueOrThrow({ where: { id: r.intakeId } });
    return { id: row.id, status: row.status as IntakeStatus, duplicate: !r.created };
  }

  /** Is now inside working hours (shown on the settings screen)? */
  async workingNow(actor: StaffActor): Promise<boolean> {
    this.leadScope(actor);
    const settings = await loadRoutingSettings(this.prisma.db, actor.organizationId);
    const org = await this.prisma.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timezone: true },
    });
    return this.prisma.db.$transaction((tx) =>
      inWorkingHours(tx, actor.organizationId, settings, org.timezone, new Date()),
    );
  }
}
