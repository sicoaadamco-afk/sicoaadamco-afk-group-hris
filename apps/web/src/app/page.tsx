'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useMe } from '@/lib/hooks';
import { Loading } from '@/components/ui';

/** Sends each user to their home: the HR workspace or employee self-service. */
export default function Home() {
  const router = useRouter();
  const { me, can, error } = useMe();
  useEffect(() => {
    if (error) router.replace('/login');
    if (!me) return;
    if (me.mustChangePassword) router.replace('/change-password');
    else if (can('dashboard.view')) router.replace('/dashboard');
    else if (can('employee.read')) router.replace('/employees');
    else router.replace('/me');
  }, [me, error, can, router]);
  return <Loading />;
}
