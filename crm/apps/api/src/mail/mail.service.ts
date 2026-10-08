import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { ENV, type Env } from '../config/env.js';
import { Problem } from '../common/problem.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** SMTP sender. Without SMTP_URL, sending fails with a "Not configured" problem (never fake success). */
@Injectable()
export class MailService {
  private readonly transport: Transporter | null;
  private readonly logger = new Logger('MailService');

  constructor(@Inject(ENV) private readonly env: Env) {
    this.transport = env.SMTP_URL ? createTransport(env.SMTP_URL) : null;
  }

  get configured(): boolean {
    return this.transport !== null;
  }

  async send(message: MailMessage): Promise<void> {
    if (!this.transport) {
      throw Problem.notConfigured(
        'Email sending is not configured. Set SMTP_URL (see docs/DEPLOYMENT.md).',
      );
    }
    await this.transport.sendMail({ from: this.env.MAIL_FROM, ...message });
    this.logger.log(
      `Sent "${message.subject}" to ${message.to.replace(/(^.).*(@.*$)/, '$1***$2')}`,
    );
  }
}
