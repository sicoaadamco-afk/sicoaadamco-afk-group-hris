'use client';
import { Fragment, useState } from 'react';
import useSWR from 'swr';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { fetcher, qs } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { Page } from '@/lib/types';
import { Card, Empty, Field, Loading, PageHeader, Pager } from '@/components/ui';

interface Entry { id: number; occurredAt: string; userEmail: string | null; action: string; entity: string; entityId: string | null; before: unknown; after: unknown; approvalRef: string | null; remarks: string | null; ipAddress: string | null }

export default function AuditPage() {
  const [f, setF] = useState({ action: '', user: '', entityId: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const { data } = useSWR<Page<Entry>>(`/audit-logs${qs({ ...f, page, pageSize: 50 })}`, fetcher, { keepPreviousData: true });
  const [open, setOpen] = useState<Set<number>>(new Set());
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => { setF({ ...f, [k]: e.target.value }); setPage(1); };

  return (
    <>
      <PageHeader title="Audit trail" subtitle="Append-only record of sign-ins, data access and every change, with before and after values. Entries cannot be edited or deleted." />
      <Card bodyClass="p-0">
        <div className="grid gap-3 border-b border-slate-100 p-4 sm:grid-cols-5">
          <Field label="Action"><input className="input" placeholder="e.g. employee." value={f.action} onChange={set('action')} /></Field>
          <Field label="User email"><input className="input" value={f.user} onChange={set('user')} /></Field>
          <Field label="Record id"><input className="input" value={f.entityId} onChange={set('entityId')} /></Field>
          <Field label="From"><input className="input" type="date" value={f.from} onChange={set('from')} /></Field>
          <Field label="To"><input className="input" type="date" value={f.to} onChange={set('to')} /></Field>
        </div>
        {!data ? <Loading /> : data.items.length === 0 ? <Empty title="No entries" /> : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th w-8" /><th className="th">When</th><th className="th">User</th><th className="th">Action</th><th className="th">Record</th><th className="th">Approval ref.</th><th className="th">IP</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((e) => {
                  const hasDetail = !!(e.before || e.after || e.remarks);
                  const isOpen = open.has(e.id);
                  return (
                    <Fragment key={e.id}>
                      <tr className={hasDetail ? 'cursor-pointer hover:bg-slate-50' : ''} onClick={() => hasDetail && setOpen((s) => { const n = new Set(s); n.has(e.id) ? n.delete(e.id) : n.add(e.id); return n; })}>
                        <td className="td text-slate-400">{hasDetail && (isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />)}</td>
                        <td className="td whitespace-nowrap">{fmtDateTime(e.occurredAt)}</td>
                        <td className="td">{e.userEmail ?? '—'}</td>
                        <td className="td font-mono text-xs">{e.action}</td>
                        <td className="td text-xs text-slate-500">{e.entity}{e.entityId ? ` · ${e.entityId.slice(0, 8)}…` : ''}</td>
                        <td className="td text-xs">{e.approvalRef ?? ''}</td>
                        <td className="td text-xs text-slate-500">{e.ipAddress}</td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-slate-50/60">
                          <td />
                          <td colSpan={6} className="px-4 pb-4">
                            {e.remarks && <p className="mb-2 text-sm">Remarks: {e.remarks}</p>}
                            <div className="grid gap-3 md:grid-cols-2">
                              {(['before', 'after'] as const).map((k) => e[k] ? (
                                <div key={k}><div className="label">{k}</div><pre className="overflow-x-auto rounded border border-slate-200 bg-white p-2 text-xs">{JSON.stringify(e[k], null, 2)}</pre></div>
                              ) : null)}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      </Card>
    </>
  );
}
