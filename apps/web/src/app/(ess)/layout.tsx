'use client';
import Link from 'next/link';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useMe } from '@/lib/hooks';
import { Loading } from '@/components/ui';
import { UserMenu } from '@/components/user-menu';

/** Employee self-service has its own, simpler interface, separate from the HR workspace. */
export default function EssLayout({ children }: { children: React.ReactNode }) {
  const { me, can, error } = useMe();
  const router = useRouter();
  useEffect(() => {
    if (error) router.replace('/login');
    else if (me?.mustChangePassword) router.replace('/change-password');
  }, [me, error, router]);
  if (!me) return <Loading />;
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4">
          <div>
            <div className="text-xs font-semibold tracking-[0.18em] text-navy-600">GROUP HRIS</div>
            <div className="text-sm text-slate-600">Employee self-service</div>
          </div>
          <div className="flex items-center gap-3">
            {(can('dashboard.view') || can('employee.read')) && <Link href="/" className="btn-secondary py-1.5">HR workspace</Link>}
            <UserMenu me={me} />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
    </div>
  );
}
