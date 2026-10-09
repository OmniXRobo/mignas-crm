import { PortalAuthFrame } from '@/components/portal/portal-auth-frame';
import { PortalSignIn } from '@/components/portal/portal-sign-in';

export default function PortalLogin() {
  return (
    <PortalAuthFrame>
      <PortalSignIn />
    </PortalAuthFrame>
  );
}
