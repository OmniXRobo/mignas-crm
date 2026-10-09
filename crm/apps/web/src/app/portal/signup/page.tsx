import { PortalAuthFrame } from '@/components/portal/portal-auth-frame';
import { PortalSignUp } from '@/components/portal/portal-sign-up';

export default function PortalSignUpPage() {
  return (
    <PortalAuthFrame>
      <PortalSignUp />
    </PortalAuthFrame>
  );
}
