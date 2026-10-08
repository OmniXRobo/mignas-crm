import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { PROBLEM_TYPES, type ProblemDetails } from '@flydesk/shared';
import type { Request, Response } from 'express';
import { Problem } from './problem.js';
import { requestContext } from './request-context.js';

/** Every error leaves the API as application/problem+json with a correlation ID. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const requestId = requestContext.get()?.requestId ?? 'unknown';
    const body = this.toProblem(exception, requestId, req.originalUrl);
    if (body.status >= 500) this.logger.error({ requestId, err: exception });
    res.status(body.status).type('application/problem+json').json(body);
  }

  private toProblem(exception: unknown, requestId: string, instance: string): ProblemDetails {
    if (exception instanceof Problem) {
      return {
        type: exception.type,
        title: exception.title,
        status: exception.getStatus(),
        ...(exception.detail ? { detail: exception.detail } : {}),
        ...(exception.errors ? { errors: exception.errors } : {}),
        instance,
        requestId,
      };
    }
    if (exception instanceof ThrottlerException) {
      return {
        type: PROBLEM_TYPES.rateLimited,
        title: 'Too many attempts. Try again shortly',
        status: 429,
        instance,
        requestId,
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const type =
        status === 404
          ? PROBLEM_TYPES.notFound
          : status === 401
            ? PROBLEM_TYPES.unauthenticated
            : status === 403
              ? PROBLEM_TYPES.forbidden
              : status < 500
                ? PROBLEM_TYPES.validation
                : PROBLEM_TYPES.internal;
      return { type, title: exception.message, status, instance, requestId };
    }
    return {
      type: PROBLEM_TYPES.internal,
      title: 'Something went wrong on our side',
      status: 500,
      instance,
      requestId,
    };
  }
}
