import { Module } from '@nestjs/common';
import { ApiKeyAuthService } from './api-key-auth.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { SessionService } from './session.service.js';

@Module({
  controllers: [AuthController],
  providers: [AuthService, SessionService, ApiKeyAuthService],
  exports: [SessionService, ApiKeyAuthService],
})
export class AuthModule {}
