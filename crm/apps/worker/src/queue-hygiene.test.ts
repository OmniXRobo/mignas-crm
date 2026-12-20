import { describe, expect, it } from 'vitest';
import { KEEP_FINISHED, pruneFinishedJobs, type PruneRedis } from './queue-hygiene.js';

/** An in-memory stand-in for the few Redis commands the clean-up uses. */
function fakeRedis(sets: Record<string, string[]>, keys: Set<string>): PruneRedis {
  return {
    zcard: (k) => Promise.resolve(sets[k]?.length ?? 0),
    zrange: (k, a, b) => Promise.resolve((sets[k] ?? []).slice(a, b + 1)),
    unlink: (...ks) => {
      let n = 0;
      for (const k of ks) if (keys.delete(k)) n++;
      return Promise.resolve(n);
    },
    zrem: (k, ...ms) => {
      const before = sets[k]?.length ?? 0;
      sets[k] = (sets[k] ?? []).filter((m) => !ms.includes(m));
      return Promise.resolve(before - sets[k].length);
    },
  };
}

describe('pruneFinishedJobs', () => {
  it('keeps the newest finished jobs and deletes the rest with their data', async () => {
    const done = Array.from({ length: 2500 }, (_, i) => String(i + 1));
    const failed = Array.from({ length: 1010 }, (_, i) => `f${String(i)}`);
    const keys = new Set([...done, ...failed].map((id) => `bull:social:${id}`));
    const sets = { 'bull:social:completed': [...done], 'bull:social:failed': [...failed] };
    const removed = await pruneFinishedJobs(fakeRedis(sets, keys), ['social', 'push'], 'bull', 500);
    expect(removed).toEqual({
      social: 2500 - KEEP_FINISHED.completed + 1010 - KEEP_FINISHED.failed,
      push: 0,
    });
    expect(sets['bull:social:completed']).toEqual(done.slice(-KEEP_FINISHED.completed));
    expect(sets['bull:social:failed']).toEqual(failed.slice(-KEEP_FINISHED.failed));
    expect(keys.has('bull:social:1')).toBe(false);
    expect(keys.has('bull:social:2500')).toBe(true);
  });
});
