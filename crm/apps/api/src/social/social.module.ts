import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { LiveModule } from '../live/live.module.js';
import { MediaModule } from '../media/media.module.js';
import {
  SocialInboxController,
  SocialMediaController,
  SocialOAuthController,
  SocialPostsController,
  SocialSetupController,
} from './social.controller.js';
import { SocialBufferController } from './social-buffer.controller.js';
import { SocialBufferService } from './social-buffer.service.js';
import { SocialDepsService } from './social-deps.service.js';
import { SocialGroupsController } from './social-groups.controller.js';
import { SocialGroupsService } from './social-groups.service.js';
import { SocialLibraryController } from './social-library.controller.js';
import { SocialLibraryService } from './social-library.service.js';
import { SocialInboxService } from './social-inbox.service.js';
import { SocialLiveInterceptor } from './social-live.interceptor.js';
import { SocialPostsService } from './social-posts.service.js';
import { SocialSetupService } from './social-setup.service.js';

/**
 * Social media accounts, inbox and AI posts (ADR 0047), library (0051), groups (0054) and X
 * publishing through Buffer (0070).
 */
@Module({
  imports: [AuthModule, MediaModule, LiveModule],
  controllers: [
    SocialSetupController,
    SocialOAuthController,
    SocialInboxController,
    SocialPostsController,
    SocialMediaController,
    SocialLibraryController,
    SocialGroupsController,
    SocialBufferController,
  ],
  providers: [
    SocialDepsService,
    SocialSetupService,
    SocialInboxService,
    SocialPostsService,
    SocialLiveInterceptor,
    SocialLibraryService,
    SocialGroupsService,
    SocialBufferService,
  ],
  exports: [SocialBufferService],
})
export class SocialModule {}
