import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';

export interface CreateClientOptions {
  connectionString: string;
  /** Max pool size per process. PgBouncer sits in front in staging/production. */
  max?: number;
}

export function createPrismaClient({
  connectionString,
  max = 10,
}: CreateClientOptions): PrismaClient {
  const adapter = new PrismaPg({ connectionString, max });
  return new PrismaClient({ adapter });
}
