import { Logger } from '@nestjs/common';
import { createApp } from './bootstrap.js';
import { ENV, type Env } from './config/env.js';

const app = await createApp();
const env = app.get<Env>(ENV);
await app.listen(env.PORT, '0.0.0.0');
new Logger('Bootstrap').log(`FlyDesk API listening on :${env.PORT} (${env.NODE_ENV})`);
