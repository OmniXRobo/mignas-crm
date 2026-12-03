import type { ModuleKey } from '@flydesk/shared';

const apiUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

/**
 * Server-side: which optional modules are on (ADR 0036), re-checked every 30 seconds. If the API
 * cannot be reached the page renders as before and the API itself still refuses the routes.
 */
export async function enabledModules(): Promise<ModuleKey[] | null> {
  try {
    const res = await fetch(`${apiUrl}/api/v1/modules`, { next: { revalidate: 30 } });
    if (!res.ok) return null;
    return ((await res.json()) as { enabled: ModuleKey[] }).enabled;
  } catch {
    return null;
  }
}
