import type { Prisma } from '@flydesk/db';
import type { ClientFieldView } from '@flydesk/shared';

/** A contact's stored values, keeping only text values. */
export function fieldValues(json: Prisma.JsonValue | null | undefined): Record<string, string> {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(json)) if (typeof v === 'string' && v) out[k] = v;
  return out;
}

export function toFieldView(r: {
  id: string;
  label: string;
  kind: string;
  options: Prisma.JsonValue;
  onCard: boolean;
  position: number;
}): ClientFieldView {
  return {
    id: r.id,
    label: r.label,
    kind: r.kind === 'choice' ? 'choice' : 'text',
    options: Array.isArray(r.options) ? r.options.filter((o) => typeof o === 'string') : [],
    onCard: r.onCard,
    position: r.position,
  };
}
