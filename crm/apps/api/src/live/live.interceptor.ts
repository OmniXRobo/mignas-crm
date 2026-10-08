import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { LiveTopic } from '@flydesk/shared';
import type { Request } from 'express';
import { type Observable, tap } from 'rxjs';
import { LiveService } from './live.service.js';

/**
 * After a successful change (anything but GET) on the inbox, tells every open staff app to
 * refresh. Calls also refresh the call bar.
 */
@Injectable()
export class LiveInterceptor implements NestInterceptor {
  constructor(private readonly live: LiveService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.method === 'GET' || req.method === 'HEAD') return next.handle();
    const topics: LiveTopic[] = req.path.includes('/inbox/calls') ? ['calls', 'inbox'] : ['inbox'];
    return next.handle().pipe(
      tap(() => {
        this.live.publish(topics);
      }),
    );
  }
}
