import { Inject, Injectable } from '@nestjs/common';
import type { SocialDeps } from '@flydesk/social';
import { ENV, type Env } from '../config/env.js';
import { MediaService } from '../media/media.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** What @flydesk/social needs from the API: database, field key, storage and platform settings. */
@Injectable()
export class SocialDepsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: FieldCrypto,
    private readonly media: MediaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  get deps(): SocialDeps {
    return {
      prisma: this.prisma.db,
      keyring: this.crypto.keyring,
      store: this.media.configured ? this.media.storage() : null,
      graphBase: this.env.META_GRAPH_BASE_URL,
      graphVersion: this.env.META_GRAPH_VERSION,
      linkedinVersion: this.env.LINKEDIN_API_VERSION,
      publicApiUrl: null,
      bufferApiUrl: this.env.BUFFER_API_URL,
      bufferUploadsUrl: this.env.BUFFER_UPLOADS_URL,
    };
  }

  get staffOrigin(): string {
    return this.env.STAFF_ORIGIN.replace(/\/$/, '');
  }
}
