'use client';

import type { MeResponse, PermissionKey } from '@flydesk/shared';
import { createContext, useContext } from 'react';

export const MeContext = createContext<MeResponse | null>(null);

/** The signed-in staff member. Only usable inside the staff shell. */
export function useMe(): MeResponse & { can: (key: PermissionKey) => boolean } {
  const me = useContext(MeContext);
  if (!me) throw new Error('useMe outside the staff shell');
  return { ...me, can: (key) => me.permissions.includes(key) };
}
