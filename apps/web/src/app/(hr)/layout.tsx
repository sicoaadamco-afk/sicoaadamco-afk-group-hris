'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import clsx from 'clsx';
import {
  Award, BadgeCheck, BarChart3, Briefcase, CalendarClock, CalendarDays, ClipboardCheck, GraduationCap, HeartHandshake, LayoutDashboard, LogOut as Exit,
  Menu, Network, ScrollText, Settings, ShieldCheck, Users, Wallet, Scale, UsersRound,
} from 'lucide-react';
import { useMe } from '@/lib/hooks';
import { Loading } from '@/components/ui';
import { UserMenu } from '@/components/user-menu';

type NavItem = { href: string; label: string; icon: typeof Users; perm?: string; phase?: number };
const NAV: { group: string; items: NavItem[] }[] = [
  { group: '', items: [{ href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard.view' }] },
  {
    group: 'Employee management',
    items: [
      { href: '/employees', label: 'Employees', icon: Users, perm: 'employee.read' },
      { href: '/org-chart', label: 'Organization chart', icon: Network, perm: 'employee.read' },
      { href: '/manpower', label: 'Manpower complement', icon: UsersRound, perm: 'position.read' },
      { href: '/approvals', label: 'Approvals', icon: BadgeCheck, perm: 'changerequest.create|changerequest.approve' },
    ],
  },
  {
    group: 'Coming in later phases',
    items: [
      { href: '#', label: 'Recruitment', icon: Briefcase, phase: 3 },
      { href: '#', label: 'Attendance', icon: CalendarClock, phase: 4 },
      { href: '#', label: 'Leave management', icon: CalendarDays, phase: 4 },
      { href: '#', label: 'Payroll', icon: Wallet, phase: 5 },
      { href: '#', label: 'Benefits', icon: HeartHandshake, phase: 5 },
      { href: '#', label: 'Performance', icon: Award, phase: 6 },
      { href: '#', label: 'Training and development', icon: GraduationCap, phase: 6 },
      { href: '#', label: 'Employee relations', icon: Scale, phase: 7 },
      { href: '#', label: 'Separation and retirement', icon: Exit, phase: 8 },
      { href: '#', label: 'Reports and analytics', icon: BarChart3, phase: 9 },
    ],
  },
  {
    group: 'Administration',
    items: [
      { href: '/admin/organization', label: 'Organization setup', icon: ClipboardCheck, perm: 'org.read' },
      { href: '/admin/settings', label: 'Settings', icon: Settings, perm: 'settings.manage' },
      { href: '/admin/users', label: 'Users and roles', icon: ShieldCheck, perm: 'user.read' },
      { href: '/admin/audit', label: 'Audit trail', icon: ScrollText, perm: 'audit.read' },
    ],
  },
];

export default function HrLayout({ children }: { children: React.ReactNode }) {
  const { me, can, error } = useMe();
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (error) router.replace('/login');
    else if (me?.mustChangePassword) router.replace('/change-password');
    else if (me && !can('employee.read') && !can('org.read') && !can('user.read')) router.replace('/me');
  }, [me, error, can, router]);
  if (!me) return <Loading />;

  const allowed = (perm?: string) => !perm || perm.split('|').some((p) => can(p));

  const sidebar = (
    <nav className="flex h-full flex-col gap-5 overflow-y-auto px-3 py-5" aria-label="Main">
      <Link href="/" className="px-2">
        <div className="text-xs font-semibold tracking-[0.18em] text-navy-300">GROUP HRIS</div>
        <div className="text-sm text-navy-100">Human Resource Management</div>
      </Link>
      {NAV.map((g) => {
        const items = g.items.filter((i) => i.phase || allowed(i.perm));
        if (!items.length) return null;
        return (
          <div key={g.group || 'main'}>
            {g.group && <div className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wider text-navy-400">{g.group}</div>}
            <ul className="space-y-0.5">
              {items.map((i) => {
                const active = i.href !== '#' && path.startsWith(i.href);
                const Icon = i.icon;
                return (
                  <li key={i.label}>
                    {i.phase ? (
                      <span className="flex cursor-default items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-navy-400" title={`Planned for Phase ${i.phase}`}>
                        <Icon className="h-4 w-4" aria-hidden />
                        <span className="flex-1">{i.label}</span>
                        <span className="rounded bg-navy-900/60 px-1.5 text-[10px] font-medium">P{i.phase}</span>
                      </span>
                    ) : (
                      <Link
                        href={i.href}
                        className={clsx('flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm', active ? 'bg-navy-600 text-white' : 'text-navy-100 hover:bg-navy-700')}
                        aria-current={active ? 'page' : undefined}
                      >
                        <Icon className="h-4 w-4" aria-hidden />
                        {i.label}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-64 shrink-0 bg-navy-800 lg:block">
        <div className="sticky top-0 h-screen">{sidebar}</div>
      </aside>
      {open && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="w-64 bg-navy-800">{sidebar}</div>
          <button className="flex-1 bg-slate-900/40" aria-label="Close menu" onClick={() => setOpen(false)} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur lg:px-8">
          <button className="btn-ghost p-1.5 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex-1" />
          <UserMenu me={me} />
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
