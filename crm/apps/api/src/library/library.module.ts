import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox/inbox.module.js';
import { LibraryController } from './library.controller.js';
import { LibraryService } from './library.service.js';

@Module({
  imports: [InboxModule],
  controllers: [LibraryController],
  providers: [LibraryService],
})
export class LibraryModule {}
