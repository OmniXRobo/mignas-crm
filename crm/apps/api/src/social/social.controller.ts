import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  type MetaCheckView,
  type SocialReconnectView,
  socialAccountPatchSchema,
  socialAiSettingsSchema,
  type SocialAiSettingsView,
  socialAssignSchema,
  socialMetaConnectSchema,
  socialMetaPagesSchema,
  type SocialMetaPagesView,
  type SocialMetaConnectView,
  socialOAuthAppSchema,
  socialPlanInputSchema,
  type SocialPlanView,
  socialPostDecisionSchema,
  socialPostInputSchema,
  socialPostPatchSchema,
  socialPostPhotoFieldsSchema,
  socialPostQuerySchema,
  SOCIAL_PHOTO_MAX_BYTES,
  type SocialPostsView,
  type SocialPostView,
  socialReplySchema,
  type SocialSetupView,
  type SocialThreadDetail,
  socialThreadQuerySchema,
  socialThreadStatusSchema,
  type SocialThreadView,
  type StaffOption,
  socialAiTestSchema,
  type SocialAiTestView,
  type SocialAiUsageView,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Can, Public, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { SocialLiveInterceptor } from './social-live.interceptor.js';
import { SocialInboxService } from './social-inbox.service.js';
import { SocialPostsService, type UploadedPostPhoto } from './social-posts.service.js';
import { SocialSetupService } from './social-setup.service.js';

const versionSchema = z.object({ version: z.number().int().positive() });

/** Settings > Social media (ADR 0047). Record-level checks live in the services. */
@ApiTags('social')
@Controller('social/setup')
@RequiresModule('social')
@UseInterceptors(SocialLiveInterceptor)
export class SocialSetupController {
  constructor(private readonly setup: SocialSetupService) {}

  @Can('social_account.manage')
  @Get()
  view(@Staff() actor: StaffActor): Promise<SocialSetupView> {
    return this.setup.view(actor);
  }

  @Can('social_account.manage')
  @Post('meta')
  @ApiZodBody(socialMetaConnectSchema)
  connectMeta(
    @Staff() actor: StaffActor,
    @ZodBody(socialMetaConnectSchema) body: z.output<typeof socialMetaConnectSchema>,
  ): Promise<SocialMetaConnectView> {
    return this.setup.connectMeta(actor, body);
  }

  /** The Pages a pasted token can connect (ADR 0056); never returns a token. */
  @Can('social_account.manage')
  @Post('meta/pages')
  @HttpCode(200)
  @ApiZodBody(socialMetaPagesSchema)
  metaPages(
    @Staff() actor: StaffActor,
    @ZodBody(socialMetaPagesSchema) body: z.output<typeof socialMetaPagesSchema>,
  ): Promise<SocialMetaPagesView> {
    return this.setup.metaPages(actor, body);
  }

  /** Tests a Page token call by call without saving anything. */
  @Can('social_account.manage')
  @Post('meta/check')
  @HttpCode(200)
  @ApiZodBody(socialMetaConnectSchema)
  checkMeta(
    @Staff() actor: StaffActor,
    @ZodBody(socialMetaConnectSchema) body: z.output<typeof socialMetaConnectSchema>,
  ): Promise<MetaCheckView> {
    return this.setup.checkMeta(actor, body);
  }

  /**
   * Checks a connected Facebook Page or Instagram account with the token it really uses (nothing
   * changes at Meta). A pass clears the account's old error (ADR 0057).
   */
  @Can('social_account.manage')
  @Post('accounts/:id/check')
  @HttpCode(200)
  checkAccount(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<MetaCheckView> {
    return this.setup.checkAccount(actor, id);
  }

  /**
   * Reconnects a Facebook Page or its Instagram account with the Page's saved token: re-checks it,
   * subscribes the Page's webhooks again and rediscovers the Instagram account (ADR 0057).
   */
  /** Check Connection for any platform (ADR 0061). */
  @Can('social_account.manage')
  @Post('accounts/:id/verify')
  @HttpCode(200)
  verify(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<{ ok: boolean; message: string }> {
    return this.setup.verifyAccount(actor, id);
  }

  @Can('social_account.manage')
  @Post('accounts/:id/reconnect')
  @HttpCode(200)
  reconnectAccount(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SocialReconnectView> {
    return this.setup.reconnectAccount(actor, id);
  }

  @Can('social_account.manage')
  @Put('apps')
  @HttpCode(204)
  @ApiZodBody(socialOAuthAppSchema)
  async saveApp(
    @Staff() actor: StaffActor,
    @ZodBody(socialOAuthAppSchema) body: z.output<typeof socialOAuthAppSchema>,
  ): Promise<void> {
    await this.setup.saveApp(actor, body);
  }

  @Can('social_account.manage')
  @Patch('accounts/:id')
  @HttpCode(204)
  @ApiZodBody(socialAccountPatchSchema)
  async patchAccount(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialAccountPatchSchema) body: z.output<typeof socialAccountPatchSchema>,
  ): Promise<void> {
    await this.setup.setEnabled(actor, id, body.enabled);
  }

  @Can('social_account.manage')
  @Delete('accounts/:id')
  @HttpCode(204)
  async disconnect(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.setup.disconnect(actor, id);
  }

  @Can('social_account.manage')
  @Put('ai')
  @ApiZodBody(socialAiSettingsSchema)
  saveAi(
    @Staff() actor: StaffActor,
    @ZodBody(socialAiSettingsSchema) body: z.output<typeof socialAiSettingsSchema>,
  ): Promise<SocialAiSettingsView> {
    return this.setup.saveAi(actor, body);
  }

  /** Test connection with the saved key (ADR 0061). */
  @Can('social_account.manage')
  @Post('ai/test')
  @HttpCode(200)
  @ApiZodBody(socialAiTestSchema)
  testAi(
    @Staff() actor: StaffActor,
    @ZodBody(socialAiTestSchema) body: z.output<typeof socialAiTestSchema>,
  ): Promise<SocialAiTestView> {
    return this.setup.testAi(actor, body.what);
  }

  /** AI use and estimated cost this month (ADR 0061). */
  @Can('social_account.manage')
  @Get('ai/usage')
  aiUsage(@Staff() actor: StaffActor): Promise<SocialAiUsageView> {
    return this.setup.aiUsage(actor);
  }

  /** The logo AI pictures use (ADR 0061). Multipart `file`, a PNG, JPEG or WebP up to 5 MB. */
  @Can('social_account.manage')
  @Post('ai/logo')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  saveLogo(
    @Staff() actor: StaffActor,
    @UploadedFile() file: { buffer: Buffer; size: number } | undefined,
  ): Promise<SocialAiSettingsView> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a logo.' }]);
    return this.setup.saveLogo(actor, new Uint8Array(file.buffer));
  }

  @Can('social_account.manage')
  @Delete('ai/logo')
  removeLogo(@Staff() actor: StaffActor): Promise<SocialAiSettingsView> {
    return this.setup.removeLogo(actor);
  }

  @Get('ai/logo')
  async logo(@Staff() actor: StaffActor, @Res() res: Response): Promise<void> {
    await this.setup.logo(actor, res);
  }
}

/** OAuth sign-in with LinkedIn, X and Google (YouTube). */
@ApiTags('social')
@Controller('social/oauth')
@RequiresModule('social')
export class SocialOAuthController {
  constructor(private readonly setup: SocialSetupService) {}

  @Can('social_account.manage')
  @Post(':platform/start')
  start(@Staff() actor: StaffActor, @Param('platform') platform: string): Promise<{ url: string }> {
    return this.setup.oauthStart(actor, platform);
  }

  /** The platform redirects the browser here (staff cookie is SameSite=Lax, so it comes along). */
  @Can('social_account.manage')
  @Get(':platform/callback')
  @ApiExcludeEndpoint()
  async callback(
    @Staff() actor: StaffActor,
    @Param('platform') platform: string,
    @Query() q: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    res.redirect(303, await this.setup.oauthCallback(actor, platform, q));
  }
}

/** The social inbox: DMs and comments from every connected account. */
@ApiTags('social')
@Controller('social/threads')
@RequiresModule('social')
@UseInterceptors(SocialLiveInterceptor)
export class SocialInboxController {
  constructor(private readonly inbox: SocialInboxService) {}

  @Can('social_inbox.read')
  @Get()
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialThreadQuerySchema)) q: z.output<typeof socialThreadQuerySchema>,
  ): Promise<SocialThreadView[]> {
    return this.inbox.list(actor, q);
  }

  @Can('social_inbox.read')
  @Get('unread')
  unread(@Staff() actor: StaffActor): Promise<{ threads: number }> {
    return this.inbox.unread(actor);
  }

  @Can('social_inbox.assign')
  @Get('staff')
  staff(@Staff() actor: StaffActor): Promise<StaffOption[]> {
    return this.inbox.staff(actor);
  }

  @Can('social_inbox.read')
  @Get(':id')
  detail(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SocialThreadDetail> {
    return this.inbox.detail(actor, id);
  }

  @Can('social_inbox.reply')
  @Post(':id/reply')
  @ApiZodBody(socialReplySchema)
  reply(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialReplySchema) body: z.output<typeof socialReplySchema>,
  ): Promise<SocialThreadDetail> {
    return this.inbox.reply(actor, id, body.text);
  }

  @Can('social_inbox.assign')
  @Put(':id/assignees')
  @HttpCode(204)
  @ApiZodBody(socialAssignSchema)
  async assign(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialAssignSchema) body: z.output<typeof socialAssignSchema>,
  ): Promise<void> {
    await this.inbox.assign(actor, id, body.userIds);
  }

  @Can('social_inbox.reply')
  @Patch(':id/status')
  @HttpCode(204)
  @ApiZodBody(socialThreadStatusSchema)
  async status(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialThreadStatusSchema) body: z.output<typeof socialThreadStatusSchema>,
  ): Promise<void> {
    await this.inbox.setStatus(actor, id, body.status);
  }
}

/** AI posts, their approval, and posting plans. */
@ApiTags('social')
@Controller('social')
@RequiresModule('social')
@UseInterceptors(SocialLiveInterceptor)
export class SocialPostsController {
  constructor(private readonly posts: SocialPostsService) {}

  @Get('posts')
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialPostQuerySchema)) q: z.output<typeof socialPostQuerySchema>,
  ): Promise<SocialPostsView> {
    return this.posts.list(actor, q);
  }

  @Get('posts/waiting')
  waiting(@Staff() actor: StaffActor): Promise<{ posts: number }> {
    return this.posts.waiting(actor);
  }

  @Can('social_post.create')
  @Post('posts')
  @ApiZodBody(socialPostInputSchema)
  create(
    @Staff() actor: StaffActor,
    @ZodBody(socialPostInputSchema) body: z.output<typeof socialPostInputSchema>,
  ): Promise<SocialPostView> {
    return this.posts.create(actor, body);
  }

  @Get('posts/:id')
  get(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SocialPostView> {
    return this.posts.get(actor, id);
  }

  @Patch('posts/:id')
  @ApiZodBody(socialPostPatchSchema)
  patch(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialPostPatchSchema) body: z.output<typeof socialPostPatchSchema>,
  ): Promise<SocialPostView> {
    return this.posts.patch(actor, id, body);
  }

  @Can('social_post.approve')
  @Post('posts/:id/decision')
  @ApiZodBody(socialPostDecisionSchema)
  decide(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialPostDecisionSchema) body: z.output<typeof socialPostDecisionSchema>,
  ): Promise<SocialPostView> {
    return this.posts.decide(actor, id, body);
  }

  @Can('social_post.create')
  @Post('posts/:id/regenerate')
  @ApiZodBody(versionSchema)
  regenerate(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(versionSchema) body: z.output<typeof versionSchema>,
  ): Promise<SocialPostView> {
    return this.posts.regenerate(actor, id, body.version);
  }

  @Can('social_post.create')
  @Delete('posts/:id')
  @HttpCode(204)
  async remove(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.posts.remove(actor, id);
  }

  /** Our own photo for the post (JPEG, PNG or WebP), cut to each platform's size. */
  @Can('social_post.create')
  @Post('posts/:id/photo')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: SOCIAL_PHOTO_MAX_BYTES, files: 1 } }),
  )
  uploadPhoto(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedPostPhoto | undefined,
    @Body(new ZodPipe(socialPostPhotoFieldsSchema))
    fields: z.output<typeof socialPostPhotoFieldsSchema>,
  ): Promise<SocialPostView> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a photo.' }]);
    return this.posts.uploadPhoto(actor, id, fields.version, file);
  }

  @Can('social_post.create')
  @Delete('posts/:id/photo')
  removePhoto(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(socialPostPhotoFieldsSchema))
    q: z.output<typeof socialPostPhotoFieldsSchema>,
  ): Promise<SocialPostView> {
    return this.posts.removePhoto(actor, id, q.version);
  }

  @Get('targets/:id/image')
  async image(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.posts.image(actor, id, res);
  }

  @Get('plans')
  plans(@Staff() actor: StaffActor): Promise<SocialPlanView[]> {
    return this.posts.plans(actor);
  }

  @Can('social_post.create')
  @Post('plans')
  @ApiZodBody(socialPlanInputSchema)
  createPlan(
    @Staff() actor: StaffActor,
    @ZodBody(socialPlanInputSchema) body: z.output<typeof socialPlanInputSchema>,
  ): Promise<SocialPlanView> {
    return this.posts.savePlan(actor, null, body);
  }

  @Can('social_post.create')
  @Put('plans/:id')
  @ApiZodBody(socialPlanInputSchema)
  updatePlan(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialPlanInputSchema) body: z.output<typeof socialPlanInputSchema>,
  ): Promise<SocialPlanView> {
    return this.posts.savePlan(actor, id, body);
  }

  @Can('social_post.create')
  @Delete('plans/:id')
  @HttpCode(204)
  async deletePlan(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.posts.deletePlan(actor, id);
  }
}

/**
 * Post images under a short-lived random name, for Instagram to fetch while a post is published.
 * Public by necessity; the name is 192 random bits and is erased right after publishing.
 */
@ApiTags('social')
@Controller('social/media')
@Public()
@SkipThrottle()
export class SocialMediaController {
  constructor(private readonly posts: SocialPostsService) {}

  @Get(':file')
  @ApiExcludeEndpoint()
  async media(@Param('file') file: string, @Res() res: Response): Promise<void> {
    // `<name>.jpg`, `<name>.mp4`, or `<name>-<n>.jpg` for the nth extra photo of a carousel.
    const m = /^([A-Za-z0-9_-]{32})(?:-([1-9]\d?))?\.(jpg|mp4)$/.exec(file);
    if (!m?.[1]) throw Problem.notFound();
    await this.posts.publicImage(m[1], res, m[3] === 'mp4', m[2] ? Number(m[2]) : 0);
  }
}
