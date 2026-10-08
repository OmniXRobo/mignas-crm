import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { StaffSignIn } from '@/components/auth/staff-sign-in';
import { AuthFrame } from '@/components/auth/auth-frame';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth');
  return { title: t('signIn') };
}

export default function LoginPage() {
  return (
    <AuthFrame>
      <Suspense>
        <StaffSignIn />
      </Suspense>
    </AuthFrame>
  );
}
