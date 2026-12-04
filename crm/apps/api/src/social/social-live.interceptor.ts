import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { type Observable, tap } from 'rxjs';
import { LiveService } from '../live/live.service.js';

/** After a successful change in the social inbox or posts, tells open staff apps to refresh. */
@Injectable()
export class SocialLiveInterceptor implements NestInterceptor {
  constructor(private readonly live: LiveService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.method === 'GET' || req.method === 'HEAD') return next.handle();
    return next.handle().pipe(
      tap(() => {
        this.live.publish(['social']);
      }),
    );
  }
}
