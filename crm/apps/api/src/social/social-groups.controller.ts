import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  groupBulkActionSchema,
  type GroupBulkResult,
  groupBulkSchema,
  type GroupDashboardView,
  groupIdentityInputSchema,
  type GroupIdentityView,
  groupInputSchema,
  type GroupPerformanceView,
  groupQuerySchema,
  groupRecommendSchema,
  type GroupRecommendResult,
  type GroupView,
  holdCreateSchema,
  holdResolveSchema,
  type HoldView,
  socialProtectionSettingsSchema,
} from '@flydesk/shared';
import { z } from 'zod';
import { RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { SocialGroupsService } from './social-groups.service.js';
import { SocialLiveInterceptor } from './social-live.interceptor.js';

const holdQuerySchema = z.object({ status: z.enum(['open', 'all']).default('open') });

/**
 * Facebook and LinkedIn group library, recommendations, limits, publishing holds, the group
 * dashboard and results (ADR 0054). Permissions are checked in SocialGroupsService.
 */
@ApiTags('social-groups')
@Controller('social/group-library')
@RequiresModule('social')
@UseInterceptors(SocialLiveInterceptor)
export class SocialGroupsController {
  constructor(private readonly groups: SocialGroupsService) {}

  @Get()
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(groupQuerySchema)) q: z.output<typeof groupQuerySchema>,
  ): Promise<GroupView[]> {
    return this.groups.list(actor, q);
  }

  @Post()
  @ApiZodBody(groupInputSchema)
  create(
    @Staff() actor: StaffActor,
    @ZodBody(groupInputSchema) body: z.output<typeof groupInputSchema>,
  ): Promise<GroupView> {
    return this.groups.create(actor, body);
  }

  @Post('import')
  @HttpCode(200)
  @ApiZodBody(groupBulkSchema)
  bulkImport(
    @Staff() actor: StaffActor,
    @ZodBody(groupBulkSchema) body: z.output<typeof groupBulkSchema>,
  ): Promise<GroupBulkResult> {
    return this.groups.bulkImport(actor, body);
  }

  @Post('bulk')
  @HttpCode(200)
  @ApiZodBody(groupBulkActionSchema)
  bulk(
    @Staff() actor: StaffActor,
    @ZodBody(groupBulkActionSchema) body: z.output<typeof groupBulkActionSchema>,
  ): Promise<{ changed: number; aiNote: string | null }> {
    return this.groups.bulkAction(actor, body);
  }

  /** The library's groups ranked for one post, with the score, its parts and exclusions. */
  @Post('recommend')
  @HttpCode(200)
  @ApiZodBody(groupRecommendSchema)
  recommend(
    @Staff() actor: StaffActor,
    @ZodBody(groupRecommendSchema) body: z.output<typeof groupRecommendSchema>,
  ): Promise<GroupRecommendResult> {
    return this.groups.recommend(actor, body);
  }

  @Put('settings')
  @HttpCode(204)
  @ApiZodBody(socialProtectionSettingsSchema)
  async settings(
    @Staff() actor: StaffActor,
    @ZodBody(socialProtectionSettingsSchema) body: z.output<typeof socialProtectionSettingsSchema>,
  ): Promise<void> {
    await this.groups.saveSettings(actor, body);
  }

  @Get('dashboard')
  dashboard(@Staff() actor: StaffActor): Promise<GroupDashboardView> {
    return this.groups.dashboard(actor);
  }

  @Get('performance')
  performance(@Staff() actor: StaffActor): Promise<GroupPerformanceView> {
    return this.groups.performance(actor);
  }

  @Get('holds')
  holds(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(holdQuerySchema)) q: z.output<typeof holdQuerySchema>,
  ): Promise<HoldView[]> {
    return this.groups.holds(actor, q.status);
  }

  @Post('holds')
  @ApiZodBody(holdCreateSchema)
  createHold(
    @Staff() actor: StaffActor,
    @ZodBody(holdCreateSchema) body: z.output<typeof holdCreateSchema>,
  ): Promise<HoldView> {
    return this.groups.createHold(actor, body);
  }

  @Post('holds/:id/resolve')
  @HttpCode(204)
  @ApiZodBody(holdResolveSchema)
  async resolve(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(holdResolveSchema) body: z.output<typeof holdResolveSchema>,
  ): Promise<void> {
    await this.groups.resolveHold(actor, id, body);
  }

  /** Posting accounts: the Facebook Page, Facebook profile or LinkedIn profile that joined groups. */
  @Get('identities')
  identities(@Staff() actor: StaffActor): Promise<GroupIdentityView[]> {
    return this.groups.identities(actor);
  }

  @Post('identities')
  @ApiZodBody(groupIdentityInputSchema)
  createIdentity(
    @Staff() actor: StaffActor,
    @ZodBody(groupIdentityInputSchema) body: z.output<typeof groupIdentityInputSchema>,
  ): Promise<GroupIdentityView> {
    return this.groups.createIdentity(actor, body);
  }

  @Put('identities/:id')
  @ApiZodBody(groupIdentityInputSchema)
  updateIdentity(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(groupIdentityInputSchema) body: z.output<typeof groupIdentityInputSchema>,
  ): Promise<GroupIdentityView> {
    return this.groups.updateIdentity(actor, id, body);
  }

  @Delete('identities/:id')
  @HttpCode(204)
  async removeIdentity(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.groups.removeIdentity(actor, id);
  }

  @Put(':id')
  @ApiZodBody(groupInputSchema)
  update(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(groupInputSchema) body: z.output<typeof groupInputSchema>,
  ): Promise<GroupView> {
    return this.groups.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.groups.remove(actor, id);
  }
}
