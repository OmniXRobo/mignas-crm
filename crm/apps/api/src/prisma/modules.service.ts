import { Injectable } from '@nestjs/common';
import { MODULE_KEYS, MODULES, type ModuleKey, moduleFlagKey } from '@flydesk/shared';
import { PrismaService } from './prisma.service.js';

const TTL_MS = 10_000;

/**
 * Which optional business modules are switched off (ADR 0036). Read from the `module.<key>`
 * feature flags and cached briefly per organization, since every request asks. A module whose
 * flag row is missing falls back to its default, so a database seeded before the module existed
 * keeps its old behaviour.
 */
@Injectable()
export class ModulesService {
  private readonly cache = new Map<string, { at: number; disabled: ModuleKey[] }>();
  private readonly flags = new Map<string, { at: number; on: boolean }>();

  constructor(private readonly prisma: PrismaService) {}

  async disabled(organizationId: string): Promise<ModuleKey[]> {
    const hit = this.cache.get(organizationId);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.disabled;
    const rows = await this.prisma.db.featureFlag.findMany({
      where: { organizationId, key: { in: MODULE_KEYS.map(moduleFlagKey) } },
      select: { key: true, enabled: true },
    });
    const state = new Map(rows.map((r) => [r.key, r.enabled]));
    const disabled = MODULE_KEYS.filter(
      (m) => !(state.get(moduleFlagKey(m)) ?? MODULES[m].defaultEnabled),
    );
    this.cache.set(organizationId, { at: Date.now(), disabled });
    return disabled;
  }

  async enabled(organizationId: string, key: ModuleKey): Promise<boolean> {
    return !(await this.disabled(organizationId)).includes(key);
  }

  /** Any other on/off setting kept as a feature flag; a missing row means `fallback`. */
  async flag(organizationId: string, key: string, fallback: boolean): Promise<boolean> {
    const id = `${organizationId}:${key}`;
    const hit = this.flags.get(id);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.on;
    const row = await this.prisma.db.featureFlag.findUnique({
      where: { organizationId_key: { organizationId, key } },
      select: { enabled: true },
    });
    const on = row?.enabled ?? fallback;
    this.flags.set(id, { at: Date.now(), on });
    return on;
  }

  /** Forget the cached state, after a flag changes. */
  invalidate(organizationId: string): void {
    this.cache.delete(organizationId);
    for (const k of this.flags.keys()) if (k.startsWith(`${organizationId}:`)) this.flags.delete(k);
  }
}
