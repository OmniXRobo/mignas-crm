import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import type { TestProject } from 'vitest/node';
import { ObjectStore } from '@flydesk/inbox';

export const S3_TEST = {
  accessKey: 'flydesk-test',
  secretKey: 'flydesk-test-secret',
  bucket: 'flydesk-media',
};

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    /** Migrated but never seeded: what a fresh server looks like before `db:seed`. */
    unseededDatabaseUrl: string;
    smtpUrl: string;
    mailpitApi: string;
    encryptionKey: string;
    s3Endpoint: string;
  }
}

const dbPackage = resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/db');

let pg: StartedPostgreSqlContainer | undefined;
let mailpit: StartedTestContainer | undefined;
let minio: StartedTestContainer | undefined;

/** Real Postgres 16 + Mailpit, migrated and seeded exactly as production would be. */
export async function setup(project: TestProject): Promise<void> {
  [pg, mailpit, minio] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine').start(),
    new GenericContainer('axllent/mailpit:v1.27')
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forListeningPorts())
      .start(),
    new GenericContainer('pgsty/minio:RELEASE.2026-08-04T00-00-00Z')
      .withEnvironment({
        MINIO_ROOT_USER: S3_TEST.accessKey,
        MINIO_ROOT_PASSWORD: S3_TEST.secretKey,
      })
      .withCommand(['server', '/data'])
      .withExposedPorts(9000)
      .withWaitStrategy(Wait.forHttp('/minio/health/live', 9000))
      .start(),
  ]);
  const s3Endpoint = `http://${minio.getHost()}:${String(minio.getMappedPort(9000))}`;
  const store = new ObjectStore({ endpoint: s3Endpoint, region: 'us-east-1', ...S3_TEST });
  await store.ensureBucket();
  store.destroy();
  const databaseUrl = pg.getConnectionUri();
  const env = { ...process.env, DATABASE_URL: databaseUrl };
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: dbPackage,
    env,
    stdio: 'pipe',
  });
  execFileSync('pnpm', ['exec', 'tsx', 'src/seed.ts'], {
    cwd: dbPackage,
    env: {
      ...env,
      FOUNDER_EMAIL: 'founder@demo.test',
      FOUNDER_NAME: 'Test Founder',
      FOUNDER_INITIAL_PASSWORD: 'correct horse battery',
    },
    stdio: 'pipe',
  });
  const unseeded = new URL(databaseUrl);
  unseeded.pathname = '/unseeded';
  const created = await pg.exec(['psql', '-U', pg.getUsername(), '-c', 'CREATE DATABASE unseeded']);
  if (created.exitCode !== 0) throw new Error(`create unseeded database: ${created.output}`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: dbPackage,
    env: { ...process.env, DATABASE_URL: unseeded.toString() },
    stdio: 'pipe',
  });
  project.provide('databaseUrl', databaseUrl);
  project.provide('unseededDatabaseUrl', unseeded.toString());
  project.provide('smtpUrl', `smtp://${mailpit.getHost()}:${mailpit.getMappedPort(1025)}`);
  project.provide('mailpitApi', `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`);
  project.provide('s3Endpoint', s3Endpoint);
  project.provide('encryptionKey', randomBytes(32).toString('base64'));
}

export async function teardown(): Promise<void> {
  await Promise.all([pg?.stop(), mailpit?.stop(), minio?.stop()]);
}
