import { Global, Module } from '@nestjs/common';
import { LiveController } from './live.controller.js';
import { LiveInterceptor } from './live.interceptor.js';
import { LiveService } from './live.service.js';

@Global()
@Module({
  controllers: [LiveController],
  providers: [LiveService, LiveInterceptor],
  exports: [LiveService, LiveInterceptor],
})
export class LiveModule {}
