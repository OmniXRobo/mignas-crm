import { Injectable } from '@nestjs/common';
import { type InterviewReminderResult, type interviewReminderFieldsSchema } from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { InboxService } from '../inbox/inbox.service.js';
import { TemplatesService } from '../inbox/templates.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RecruitmentService } from './recruitment.service.js';

type ReminderInput = z.output<typeof interviewReminderFieldsSchema>;

/**
 * WhatsApp interview reminders (ADR 0022). The reminder is an approved WhatsApp template sent to
 * the candidate's mobile through the normal chat, so their answer lands in Chats like any other
 * message. The interview remembers when the last reminder went out.
 */
@Injectable()
export class InterviewRemindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly recruitment: RecruitmentService,
    private readonly inbox: InboxService,
    private readonly templates: TemplatesService,
  ) {}

  async send(
    actor: StaffActor,
    interviewId: string,
    input: ReminderInput,
    file: { buffer: Buffer; mimetype: string; originalname: string; size: number } | undefined,
  ): Promise<InterviewReminderResult> {
    const interview = await this.prisma.db.hrInterview.findFirst({
      where: { id: interviewId, organizationId: actor.organizationId },
    });
    if (!interview) throw Problem.notFound();
    // HR access to this candidate, with the right to change their application.
    const app = await this.recruitment.loadApplication(actor, interview.applicationId, true);
    if (interview.status !== 'scheduled')
      throw Problem.conflict('Only a scheduled interview can be reminded.');
    if (!app.candidate.phoneE164)
      throw Problem.validation([
        { path: 'phone', message: "Add the candidate's mobile number first." },
      ]);
    const chat = await this.inbox.startChat(actor, {
      channelAccountId: input.channelAccountId,
      phone: app.candidate.phoneE164,
      name: app.candidate.fullName,
    });
    const m = await this.templates.send(actor, chat.conversationId, input.data, file);
    const sent = m.status !== 'failed';
    await this.prisma.db.$transaction(async (tx) => {
      if (sent) {
        await tx.hrInterview.update({
          where: { id: interview.id },
          data: { reminderSentAt: new Date(), version: { increment: 1 } },
        });
        await tx.hrApplicationEvent.create({
          data: {
            applicationId: app.id,
            note: `WhatsApp reminder sent for ${interview.round}`,
            actorId: actor.userId,
          },
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: sent ? 'hr.interview_reminder_sent' : 'hr.interview_reminder_failed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'hr_interview',
        entityId: interview.id,
        metadata: { conversationId: chat.conversationId, messageId: m.id, status: m.status },
      });
    });
    return { conversationId: chat.conversationId, status: m.status, error: m.error };
  }
}
