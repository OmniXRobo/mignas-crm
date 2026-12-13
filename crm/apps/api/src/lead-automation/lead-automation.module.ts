import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { LeadAutomationController, LeadIntakeController } from './lead-automation.controller.js';
import { LeadAutomationService } from './lead-automation.service.js';

/** Lead assignment, campaign mapping, distribution and escalation (ADR 0052). */
@Module({
  imports: [AuthModule],
  controllers: [LeadAutomationController, LeadIntakeController],
  providers: [LeadAutomationService],
})
export class LeadAutomationModule {}
