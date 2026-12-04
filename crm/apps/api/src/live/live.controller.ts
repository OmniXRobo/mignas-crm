import { Controller, Get, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type LiveTopic, scopeFilter } from '@flydesk/shared';
import type { Request, Response } from 'express';
import { Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { LiveService } from './live.service.js';

/** Keeps proxies from closing a quiet stream. */
const HEARTBEAT_MS = 25_000;
/** Browsers reconnect after this long if the stream drops. */
const RETRY_MS = 3_000;
/** Bursts (a webhook with many messages) reach the browser as one update. */
const COALESCE_MS = 250;

/**
 * Live updates for the staff app as Server-Sent Events (ADR 0020): `event: inbox` or
 * `event: calls`, with no data. The browser refetches what it shows, so permissions apply as
 * usual and nothing private travels on this stream.
 */
@ApiTags('live')
@Controller('live')
export class LiveController {
  constructor(private readonly live: LiveService) {}

  @Get()
  stream(@Staff() actor: StaffActor, @Req() req: Request, @Res() res: Response): void {
    const allowed = new Set<LiveTopic>();
    if (scopeFilter(actor, 'conversation.read')) {
      allowed.add('inbox');
      allowed.add('typing');
    }
    if (scopeFilter(actor, 'conversation.reply')) allowed.add('calls');
    if (scopeFilter(actor, 'social_inbox.read') || scopeFilter(actor, 'social_post.create'))
      allowed.add('social');
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // Tells nginx-style proxies not to buffer; Caddy streams event streams on its own.
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write(`retry: ${String(RETRY_MS)}\n`);
    res.write(`event: ready\ndata: ${JSON.stringify({ topics: [...allowed] })}\n\n`);

    const pending = new Set<LiveTopic>();
    let timer: NodeJS.Timeout | null = null;
    const flush = () => {
      timer = null;
      for (const t of pending) res.write(`event: ${t}\ndata: {}\n\n`);
      pending.clear();
    };
    const off = this.live.listen((topics) => {
      for (const t of topics) if (allowed.has(t)) pending.add(t);
      if (pending.size && !timer) timer = setTimeout(flush, COALESCE_MS);
    });
    const beat = setInterval(() => {
      res.write(': keep-alive\n\n');
    }, HEARTBEAT_MS);
    req.on('close', () => {
      off();
      clearInterval(beat);
      if (timer) clearTimeout(timer);
    });
  }
}
