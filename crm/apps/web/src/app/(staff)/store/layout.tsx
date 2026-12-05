import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { enabledModules } from '@/lib/modules';

/**
 * The EA store pages belong to the optional `ea_store` module (ADR 0036). With it off they are not
 * found, as the API already answers for their data, instead of showing empty store screens.
 */
export default async function StoreLayout({ children }: { children: ReactNode }) {
  const modules = await enabledModules();
  if (modules !== null && !modules.includes('ea_store')) notFound();
  return children;
}
