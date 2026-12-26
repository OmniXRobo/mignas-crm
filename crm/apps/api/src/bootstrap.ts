import 'reflect-metadata';
import { ConsoleLogger, type INestApplication, type LogLevel } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { originCheck } from './common/origin-check.js';
import { requestContextMiddleware } from './common/request-context.js';
import { ENV, type Env, loadEnv } from './config/env.js';

const LEVELS: LogLevel[] = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'];

/** JSON lines in production (for Loki), readable colour output in development. */
function createLogger(env: Env): ConsoleLogger {
  return new ConsoleLogger({
    json: env.NODE_ENV === 'production',
    logLevels: LEVELS.slice(0, LEVELS.indexOf(env.LOG_LEVEL) + 1),
  });
}

/** Build the Nest app with every production middleware. Shared by main.ts and the tests. */
export async function createApp(options: { logger?: false } = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    logger: options.logger === false ? false : createLogger(loadEnv()),
  });
  const env = app.get<Env>(ENV);
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.use(requestContextMiddleware);
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    }),
  );
  app.use(cookieParser());
  // Machine endpoints (webhooks, the EAs' licence check, the MT5 agent and live feed, connected
  // apps) carry their own credentials, never cookies, so the browser-origin check does not apply to them.
  app.use(
    originCheck(
      [env.STAFF_ORIGIN, env.PORTAL_ORIGIN],
      [
        '/api/v1/webhooks/',
        '/api/v1/licences/check',
        '/api/v1/agent/',
        '/api/v1/live-feed/',
        '/api/v1/external/',
      ],
    ),
  );
  // Meta signs the exact bytes it sends, so its webhook keeps the raw body (payloads up to 3 MB).
  app.use('/api/v1/webhooks/meta', express.raw({ type: () => true, limit: '5mb' }));
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();

  if (env.OPENAPI_ENABLED) {
    const config = new DocumentBuilder()
      .setTitle('FlyDesk API')
      .setVersion('0.1.0')
      .setOpenAPIVersion('3.1.0')
      .addCookieAuth('fd_at')
      .build();
    SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, config));
  }
  return app;
}
