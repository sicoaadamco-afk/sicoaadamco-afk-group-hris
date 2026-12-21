'use client';
import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { X } from 'lucide-react';
import { fetcher, qs } from '@/lib/api';
import type { EmployeeRow, Page } from '@/lib/types';

/** Search-as-you-type employee picker (used for supervisors). */
export function EmployeePicker({ value, valueLabel, onChange, companyId, excludeId }: { value: string; valueLabel?: string | null; onChange: (id: string, label: string) => void; companyId?: string; excludeId?: string }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data } = useSWR<Page<EmployeeRow>>(open && debounced.length >= 2 ? `/employees${qs({ q: debounced, pageSize: 8, status: 'ACTIVE,ON_LEAVE' })}` : null, fetcher);

  if (value) {
    return (
      <div className="input flex items-center justify-between">
        <span>{valueLabel ?? 'Selected'}</span>
        <button type="button" className="text-slate-400 hover:text-slate-700" onClick={() => onChange('', '')} aria-label="Clear supervisor">
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }
  return (
    <div className="relative">
      <input className="input" placeholder="Type at least 2 letters to search" value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} aria-label="Search supervisor" />
      {open && data && (
        <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-md border border-slate-200 bg-white py-1 text-sm shadow-lg">
          {data.items.filter((e) => e.id !== excludeId).length === 0 && <li className="px-3 py-2 text-slate-500">No matches</li>}
          {data.items
            .filter((e) => e.id !== excludeId)
            .map((e) => (
              <li key={e.id}>
                <button type="button" className="w-full px-3 py-2 text-left hover:bg-slate-50" onMouseDown={() => onChange(e.id, e.fullName)}>
                  <span className="font-medium">{e.fullName}</span>
                  <span className="block text-xs text-slate-500">
                    {e.positionTitle ?? e.departmentName} · {e.companyCode}
                    {companyId && e.companyCode && ''}
                  </span>
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
