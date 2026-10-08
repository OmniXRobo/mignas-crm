import { Global, Module } from '@nestjs/common';
import { MediaService } from './media.service.js';

/** File storage and the virus scanner, shared by chats, the EA store and the client portal. */
@Global()
@Module({
  providers: [MediaService],
  exports: [MediaService],
})
export class MediaModule {}
