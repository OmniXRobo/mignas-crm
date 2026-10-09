import type { ReactNode } from 'react';
import './portal.css';

/** Every client portal page sits on the moving aurora backdrop (portal.css). */
export default function PortalLayout({ children }: { children: ReactNode }) {
  return (
    <div className="px-portal">
      <div className="px-aurora" aria-hidden>
        <span />
        <span />
        <span />
        <span />
      </div>
      {children}
    </div>
  );
}
