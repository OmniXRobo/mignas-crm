import {
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  escalationRuleInputSchema,
  escalationRulePatchSchema,
  type EscalationRuleView,
  intakeKeyInputSchema,
  type IntakeKeyView,
  intakeQuerySchema,
  type IntakeView,
  type LeadAssignmentEventView,
  type LeadAutomationOptions,
  leadDashboardQuerySchema,
  type LeadDashboardView,
  leadIntakeSchema,
  manualAssignSchema,
  metaAdsSettingsSchema,
  type MetaCatalogItem,
  poolInputSchema,
  poolPatchSchema,
  type PoolView,
  RULE_KINDS,
  routingRuleInputSchema,
  routingRulePatchSchema,
  type RoutingRuleView,
  type RoutingSettings,
  routingSettingsSchema,
  routingTestSchema,
  type RoutingTestResult,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Can, Public, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { LeadAutomationService } from './lead-automation.service.js';

const ruleQuerySchema = z.object({ kind: z.enum(RULE_KINDS).optional() });
const eventsQuerySchema = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1) });
const catalogQuerySchema = z.object({
  kind: z.enum(['campaign', 'adset', 'ad', 'form']).optional(),
  q: z.string().trim().max(100).optional(),
});

/** Lead automation (ADR 0052). Scope checks (all or department) live in the service. */
@ApiTags('lead-automation')
@Controller('lead-automation')
@RequiresModule('lead_automation')
export class LeadAutomationController {
  constructor(private readonly svc: LeadAutomationService) {}

  @Can('lead_routing.read')
  @Get('options')
  options(@Staff() actor: StaffActor): Promise<LeadAutomationOptions> {
    return this.svc.options(actor);
  }

  @Can('lead_routing.manage')
  @Put('settings')
  @ApiZodBody(routingSettingsSchema)
  settings(
    @Staff() actor: StaffActor,
    @ZodBody(routingSettingsSchema) body: z.output<typeof routingSettingsSchema>,
  ): Promise<RoutingSettings> {
    return this.svc.saveSettings(actor, body);
  }

  @Can('lead_routing.read')
  @Get('working-now')
  async workingNow(@Staff() actor: StaffActor): Promise<{ inWorkingHours: boolean }> {
    return { inWorkingHours: await this.svc.workingNow(actor) };
  }

  @Can('lead_routing.read')
  @Get('dashboard')
  dashboard(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(leadDashboardQuerySchema)) q: z.output<typeof leadDashboardQuerySchema>,
  ): Promise<LeadDashboardView> {
    return this.svc.dashboard(actor, q.days);
  }

  // Rules, campaign mappings and WhatsApp mappings

  @Can('lead_routing.read')
  @Get('rules')
  rules(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(ruleQuerySchema)) q: z.output<typeof ruleQuerySchema>,
  ): Promise<RoutingRuleView[]> {
    return this.svc.listRules(actor, q.kind);
  }

  @Can('lead_routing.manage')
  @Post('rules')
  @ApiZodBody(routingRuleInputSchema)
  createRule(
    @Staff() actor: StaffActor,
    @ZodBody(routingRuleInputSchema) body: z.output<typeof routingRuleInputSchema>,
  ): Promise<RoutingRuleView> {
    return this.svc.createRule(actor, body);
  }

  @Can('lead_routing.manage')
  @Patch('rules/:id')
  @ApiZodBody(routingRulePatchSchema)
  updateRule(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(routingRulePatchSchema) body: z.output<typeof routingRulePatchSchema>,
  ): Promise<RoutingRuleView> {
    return this.svc.updateRule(actor, id, body);
  }

  @Can('lead_routing.manage')
  @Delete('rules/:id')
  @HttpCode(204)
  async deleteRule(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.svc.deleteRule(actor, id);
  }

  /** Try a sample lead against one rule (even a switched-off one) or all active rules. */
  @Can('lead_routing.read')
  @Post('rules/test')
  @HttpCode(200)
  @ApiZodBody(routingTestSchema)
  test(
    @Staff() actor: StaffActor,
    @ZodBody(routingTestSchema) body: z.output<typeof routingTestSchema>,
  ): Promise<RoutingTestResult> {
    return this.svc.test(actor, body);
  }

  // Assignment teams

  @Can('lead_routing.read')
  @Get('pools')
  pools(@Staff() actor: StaffActor): Promise<PoolView[]> {
    return this.svc.listPools(actor);
  }

  @Can('lead_routing.manage')
  @Post('pools')
  @ApiZodBody(poolInputSchema)
  createPool(
    @Staff() actor: StaffActor,
    @ZodBody(poolInputSchema) body: z.output<typeof poolInputSchema>,
  ): Promise<PoolView[]> {
    return this.svc.createPool(actor, body);
  }

  @Can('lead_routing.manage')
  @Patch('pools/:id')
  @ApiZodBody(poolPatchSchema)
  updatePool(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(poolPatchSchema) body: z.output<typeof poolPatchSchema>,
  ): Promise<PoolView[]> {
    return this.svc.updatePool(actor, id, body);
  }

  @Can('lead_routing.manage')
  @Delete('pools/:id')
  @HttpCode(204)
  async deletePool(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.svc.deletePool(actor, id);
  }

  // Escalation

  @Can('lead_routing.read')
  @Get('escalations')
  escalations(@Staff() actor: StaffActor): Promise<EscalationRuleView[]> {
    return this.svc.listEscalations(actor);
  }

  @Can('lead_routing.manage')
  @Post('escalations')
  @ApiZodBody(escalationRuleInputSchema)
  createEscalation(
    @Staff() actor: StaffActor,
    @ZodBody(escalationRuleInputSchema) body: z.output<typeof escalationRuleInputSchema>,
  ): Promise<EscalationRuleView> {
    return this.svc.createEscalation(actor, body);
  }

  @Can('lead_routing.manage')
  @Patch('escalations/:id')
  @ApiZodBody(escalationRulePatchSchema)
  updateEscalation(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(escalationRulePatchSchema) body: z.output<typeof escalationRulePatchSchema>,
  ): Promise<EscalationRuleView> {
    return this.svc.updateEscalation(actor, id, body);
  }

  @Can('lead_routing.manage')
  @Delete('escalations/:id')
  @HttpCode(204)
  async deleteEscalation(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.svc.deleteEscalation(actor, id);
  }

  // Leads, history and overrides

  @Can('lead_routing.read')
  @Get('leads')
  leads(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(intakeQuerySchema)) q: z.output<typeof intakeQuerySchema>,
  ): Promise<{ rows: IntakeView[]; more: boolean }> {
    return this.svc.intakes(actor, q);
  }

  @Can('lead_routing.read')
  @Get('leads/:id/history')
  history(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<{ rows: LeadAssignmentEventView[]; more: boolean }> {
    return this.svc.events(actor, id);
  }

  @Can('lead_routing.assign')
  @Post('leads/:id/assign')
  @ApiZodBody(manualAssignSchema)
  assign(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(manualAssignSchema) body: z.output<typeof manualAssignSchema>,
  ): Promise<IntakeView> {
    return this.svc.assign(actor, id, body);
  }

  @Can('lead_routing.read')
  @Get('logs')
  logs(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(eventsQuerySchema)) q: z.output<typeof eventsQuerySchema>,
  ): Promise<{ rows: LeadAssignmentEventView[]; more: boolean }> {
    return this.svc.events(actor, null, q.page);
  }

  // Meta campaign sync

  @Can('lead_routing.manage')
  @Put('meta-ads')
  @HttpCode(204)
  @ApiZodBody(metaAdsSettingsSchema)
  async metaAds(
    @Staff() actor: StaffActor,
    @ZodBody(metaAdsSettingsSchema) body: z.output<typeof metaAdsSettingsSchema>,
  ): Promise<void> {
    await this.svc.saveMetaAds(actor, body);
  }

  @Can('lead_routing.manage')
  @Post('meta-ads/sync')
  @HttpCode(200)
  sync(
    @Staff() actor: StaffActor,
  ): Promise<{ campaigns: number; adsets: number; ads: number; forms: number; errors: string[] }> {
    return this.svc.syncMeta(actor);
  }

  @Can('lead_routing.read')
  @Get('catalog')
  catalog(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(catalogQuerySchema)) q: z.output<typeof catalogQuerySchema>,
  ): Promise<MetaCatalogItem[]> {
    return this.svc.catalog(actor, q.kind, q.q);
  }

  // Intake keys

  @Can('lead_routing.manage')
  @Get('keys')
  keys(@Staff() actor: StaffActor): Promise<IntakeKeyView[]> {
    return this.svc.keys(actor);
  }

  @Can('lead_routing.manage')
  @Post('keys')
  @ApiZodBody(intakeKeyInputSchema)
  createKey(
    @Staff() actor: StaffActor,
    @ZodBody(intakeKeyInputSchema) body: z.output<typeof intakeKeyInputSchema>,
  ): Promise<{ id: string; key: string }> {
    return this.svc.createKey(actor, body);
  }

  @Can('lead_routing.manage')
  @Delete('keys/:id')
  @HttpCode(204)
  async revokeKey(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.svc.revokeKey(actor, id);
  }
}

/**
 * Leads from websites, landing pages and integrations: `Authorization: Bearer <intake key>`.
 * Under /webhooks so no browser Origin is needed; no cookies are read.
 */
@ApiTags('lead-automation')
@Controller('webhooks/leads')
@Public()
@RequiresModule('lead_automation')
export class LeadIntakeController {
  constructor(private readonly svc: LeadAutomationService) {}

  @Post()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @ApiZodBody(leadIntakeSchema)
  async intake(
    @Headers('authorization') authorization: string | undefined,
    @ZodBody(leadIntakeSchema) body: z.output<typeof leadIntakeSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ id: string; status: string; duplicate: boolean }> {
    const r = await this.svc.intake(authorization, body);
    res.status(r.duplicate ? 200 : 201);
    return r;
  }
}
