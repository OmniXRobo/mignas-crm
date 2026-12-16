import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { MailFolder, MailServerSettings } from '@flydesk/shared';
import { ImapFlow, type ListResponse } from 'imapflow';
import { createTransport, type Transporter } from 'nodemailer';
import { ENV, type Env } from '../config/env.js';
import { MailHostError, resolveMailHost } from './mail-host.js';

/** What it takes to open one person's mailbox. The password is decrypted only for this. */
export interface MailCredentials {
  userId: string;
  address: string;
  password: string;
  server: MailServerSettings;
}

/** The server refused the address and password. */
export class MailAuthError extends Error {}
/** The server could not be reached, or broke off. */
export class MailNetworkError extends Error {}

const SPECIAL_USE: Record<string, MailFolder> = {
  '\\Inbox': 'inbox',
  '\\Sent': 'sent',
  '\\Drafts': 'drafts',
  '\\Junk': 'junk',
  '\\Trash': 'trash',
  '\\Archive': 'archive',
};

export interface Pooled {
  client: ImapFlow;
  fingerprint: string;
  lastUsed: number;
  folders: Map<MailFolder, string> | null;
}

const IDLE_CLOSE_MS = 2 * 60_000;
const TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 };

function fingerprint(c: MailCredentials): string {
  return createHash('sha256')
    .update(JSON.stringify([c.address, c.password, c.server.imapHost, c.server.imapPort, c.userId]))
    .digest('base64url');
}

function isAuthFailure(e: unknown): boolean {
  return Boolean(
    e && typeof e === 'object' && (e as { authenticationFailed?: boolean }).authenticationFailed,
  );
}

/**
 * IMAP connections, one per person, kept open for two idle minutes so moving between folders
 * and messages does not sign in again each time (ADR 0065). SMTP opens per message.
 */
@Injectable()
export class MailConnections implements OnModuleDestroy {
  private readonly pool = new Map<string, Pooled>();
  private readonly opening = new Map<string, Promise<Pooled>>();
  private readonly logger = new Logger('MailConnections');
  private readonly sweeper: NodeJS.Timeout;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.sweeper = setInterval(() => {
      this.sweep();
    }, 30_000);
    this.sweeper.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.sweeper);
    await Promise.all([...this.pool.keys()].map((k) => this.drop(k)));
  }

  /** Signs in once to IMAP and SMTP with fresh connections, without keeping either. */
  async verify(c: MailCredentials): Promise<void> {
    const client = await this.open(c);
    await client.logout().catch(() => undefined);
    const smtp = await this.smtp(c);
    try {
      await smtp.verify();
    } catch (e) {
      throw this.smtpError(e);
    } finally {
      smtp.close();
    }
  }

  /** Runs `fn` on the person's open IMAP connection; reconnects once if it had gone stale. */
  async withImap<T>(
    c: MailCredentials,
    fn: (client: ImapFlow, p: Pooled) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const p = await this.get(c);
      try {
        const out = await fn(p.client, p);
        p.lastUsed = Date.now();
        return out;
      } catch (e) {
        if (p.client.usable || attempt > 0) throw e;
        await this.drop(c.userId);
      }
    }
  }

  /** The server's folder for a role (Sent, Trash…), by special-use flag or well-known name. */
  async folderPath(client: ImapFlow, p: Pooled, folder: MailFolder): Promise<string | null> {
    if (folder === 'inbox') return 'INBOX';
    if (!p.folders) {
      const list: ListResponse[] = await client.list();
      p.folders = new Map();
      for (const box of list) {
        const role = box.specialUse ? SPECIAL_USE[box.specialUse] : undefined;
        if (role && !p.folders.has(role)) p.folders.set(role, box.path);
      }
    }
    return p.folders.get(folder) ?? null;
  }

  async smtp(c: MailCredentials): Promise<Transporter> {
    const address = await this.resolve(c.server.smtpHost);
    return createTransport({
      host: address,
      port: c.server.smtpPort,
      secure: c.server.smtpSecurity === 'tls',
      requireTLS: true,
      auth: { user: c.address, pass: c.password },
      tls: {
        servername: c.server.smtpHost,
        rejectUnauthorized: this.env.MAIL_TLS_REJECT_UNAUTHORIZED,
      },
      ...TIMEOUTS,
    });
  }

  smtpError(e: unknown): Error {
    const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
    const response =
      e && typeof e === 'object' ? (e as { responseCode?: unknown }).responseCode : undefined;
    if (code === 'EAUTH' || response === 535)
      return new MailAuthError('The mail server refused the address and password for sending.');
    if (e instanceof MailHostError) return new MailNetworkError(e.message);
    if (code === 'EENVELOPE' || (typeof response === 'number' && response >= 500))
      return new Error(e instanceof Error ? e.message : 'The mail server refused the message.');
    return new MailNetworkError('The mail server for sending could not be reached.');
  }

  async drop(userId: string): Promise<void> {
    const p = this.pool.get(userId);
    this.pool.delete(userId);
    if (p)
      await p.client.logout().catch(() => {
        p.client.close();
      });
  }

  private sweep(): void {
    const now = Date.now();
    for (const [k, p] of this.pool)
      if (now - p.lastUsed > IDLE_CLOSE_MS || !p.client.usable) void this.drop(k);
  }

  private async get(c: MailCredentials): Promise<Pooled> {
    const fp = fingerprint(c);
    const have = this.pool.get(c.userId);
    if (have && have.fingerprint === fp && have.client.usable) return have;
    if (have) await this.drop(c.userId);
    let pending = this.opening.get(c.userId);
    if (!pending) {
      pending = this.open(c)
        .then((client) => {
          const p: Pooled = { client, fingerprint: fp, lastUsed: Date.now(), folders: null };
          client.on('error', (err: Error) => {
            this.logger.warn(`IMAP connection error: ${err.message}`);
          });
          client.on('close', () => {
            if (this.pool.get(c.userId) === p) this.pool.delete(c.userId);
          });
          this.pool.set(c.userId, p);
          return p;
        })
        .finally(() => this.opening.delete(c.userId));
      this.opening.set(c.userId, pending);
    }
    return pending;
  }

  private async open(c: MailCredentials): Promise<ImapFlow> {
    let host: string;
    try {
      host = await this.resolve(c.server.imapHost);
    } catch (e) {
      throw new MailNetworkError(e instanceof Error ? e.message : 'The mail server was not found.');
    }
    const client = new ImapFlow({
      host,
      servername: c.server.imapHost,
      port: c.server.imapPort,
      secure: true,
      auth: { user: c.address, pass: c.password },
      logger: false,
      disableAutoIdle: true,
      tls: {
        servername: c.server.imapHost,
        rejectUnauthorized: this.env.MAIL_TLS_REJECT_UNAUTHORIZED,
      },
      ...TIMEOUTS,
    });
    client.on('error', () => undefined);
    try {
      await client.connect();
    } catch (e) {
      client.close();
      if (isAuthFailure(e))
        throw new MailAuthError('The mail server refused the address and password.');
      throw new MailNetworkError(
        `The mail server ${c.server.imapHost} could not be reached on port ${String(c.server.imapPort)}.`,
      );
    }
    return client;
  }

  private resolve(host: string): Promise<string> {
    return resolveMailHost(host, this.env.MAIL_ALLOW_PRIVATE_HOSTS);
  }
}
