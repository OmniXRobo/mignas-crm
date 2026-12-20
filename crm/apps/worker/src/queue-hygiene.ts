import type { DefaultJobOptions } from 'bullmq';

/**
 * Finished jobs are kept only briefly. The repeating sweeps run every few seconds, and BullMQ keeps
 * every finished job unless told otherwise: on 2026-12-18 that filled Redis to its memory limit
 * (noeviction), Redis refused every queue command, and social posts, pushes and sweeps stopped.
 */
export const JOB_RETENTION: DefaultJobOptions = {
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 1000, age: 7 * 86_400 },
};

/** How many finished jobs of each kind the startup clean-up leaves per queue. */
export const KEEP_FINISHED = { completed: 200, failed: 1000 } as const;

/** The Redis commands the clean-up needs (an ioredis client has them all). */
export interface PruneRedis {
  zcard(key: string): Promise<number>;
  zrange(key: string, start: number, stop: number): Promise<string[]>;
  unlink(...keys: string[]): Promise<number>;
  zrem(key: string, ...members: string[]): Promise<number>;
}

/**
 * Deletes the oldest finished jobs beyond what is kept, with plain UNLINK and ZREM. Those are
 * allowed even when Redis is out of memory, unlike BullMQ's own clean scripts, so a full Redis
 * recovers on the next start. Returns how many jobs were removed per queue.
 */
export async function pruneFinishedJobs(
  redis: PruneRedis,
  queues: readonly string[],
  prefix = 'bull',
  batch = 1000,
): Promise<Record<string, number>> {
  const removed: Record<string, number> = {};
  for (const queue of queues) {
    let n = 0;
    for (const state of ['completed', 'failed'] as const) {
      const key = `${prefix}:${queue}:${state}`;
      for (;;) {
        const extra = (await redis.zcard(key)) - KEEP_FINISHED[state];
        if (extra <= 0) break;
        // Oldest first: the set is scored by the time each job finished.
        const ids = await redis.zrange(key, 0, Math.min(extra, batch) - 1);
        if (!ids.length) break;
        await redis.unlink(
          ...ids.flatMap((id) => [`${prefix}:${queue}:${id}`, `${prefix}:${queue}:${id}:logs`]),
        );
        await redis.zrem(key, ...ids);
        n += ids.length;
      }
    }
    removed[queue] = n;
  }
  return removed;
}
