'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, KeyRound, LogOut, UserRound } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import type { Me } from '@/lib/types';

export function UserMenu({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  async function logout() {
    try {
      await apiFetch('/auth/logout', { method: 'POST' });
    } finally {
      location.href = '/login';
    }
  }
  return (
    <div className="relative">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-slate-100" aria-expanded={open}>
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-navy-100 text-xs font-semibold text-navy-700">
          {me.displayName
            .split(' ')
            .map((s) => s[0])
            .slice(0, 2)
            .join('')}
        </span>
        <span className="hidden text-left sm:block">
          <span className="block font-medium leading-tight">{me.displayName}</span>
          <span className="block text-xs leading-tight text-slate-500">{me.roles.map((r) => r.role.replace(/_/g, ' ').toLowerCase()).filter((r) => r !== 'employee').join(', ') || 'employee'}</span>
        </span>
        <ChevronDown className="h-4 w-4 text-slate-400" />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-56 rounded-md border border-slate-200 bg-white py-1 text-sm shadow-lg" onMouseLeave={() => setOpen(false)}>
          {me.employeeId && (
            <Link href="/me" className="flex items-center gap-2 px-3 py-2 hover:bg-slate-50">
              <UserRound className="h-4 w-4" /> My profile
            </Link>
          )}
          <Link href="/change-password" className="flex items-center gap-2 px-3 py-2 hover:bg-slate-50">
            <KeyRound className="h-4 w-4" /> Change password
          </Link>
          <button onClick={logout} className="flex w-full items-center gap-2 px-3 py-2 text-left text-red-700 hover:bg-red-50">
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
