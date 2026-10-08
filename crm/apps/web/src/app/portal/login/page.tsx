import { AuthFrame } from '@/components/auth/auth-frame';
import { PortalSignIn } from '@/components/portal/portal-sign-in';

export default function PortalLogin() {
  return (
    <AuthFrame>
      <PortalSignIn />
    </AuthFrame>
  );
}
