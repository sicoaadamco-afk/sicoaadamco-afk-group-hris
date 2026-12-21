'use client';
import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Check, X } from 'lucide-react';
import { apiFetch, ApiError, fetcher, qs } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import type { ChangeRequest, Page } from '@/lib/types';
import { Alert, Badge, Card, Empty, Field, Loading, Modal, PageHeader, Pager, Spinner, statusTone, Tabs } from '@/components/ui';
import { ChangeSummary } from '@/components/change-summary';

type View = 'pending' | 'mine' | 'all';

export default function ApprovalsPage() {
  const [view, setView] = useState<View>('pending');
  const [page, setPage] = useState(1);
  const params = view === 'pending' ? { status: 'PENDING' } : view === 'mine' ? { mine: 'true' } : {};
  const { data, error, mutate } = useSWR<Page<ChangeRequest> & { labels: Record<string, string> }>(`/change-requests${qs({ ...params, page, pageSize: 20 })}`, fetcher);
  const [deciding, setDeciding] = useState<{ r: ChangeRequest; action: 'approve' | 'reject' } | null>(null);
  const [remarks, setRemarks] = useState('');
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function decide() {
    if (!deciding) return;
    setBusy(true);
    try {
      await apiFetch(`/change-requests/${deciding.r.id}/${deciding.action}`, { method: 'POST', json: remarks ? { remarks } : {} });
      setMsg({ tone: 'success', text: `${deciding.r.referenceNo} ${deciding.action === 'approve' ? 'approved; the master file was updated' : 'rejected'}.` });
      setDeciding(null);
      setRemarks('');
      mutate();
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof ApiError ? err.message : 'Could not save the decision' });
      setDeciding(null);
    } finally {
      setBusy(false);
    }
  }

  async function cancel(r: ChangeRequest) {
    try {
      await apiFetch(`/change-requests/${r.id}/cancel`, { method: 'POST' });
      mutate();
    } catch (err) {
      setMsg({ tone: 'error', text: err instanceof ApiError ? err.message : 'Could not cancel' });
    }
  }

  return (
    <>
      <PageHeader title="Approvals" subtitle="Master-file changes need a second person to approve them. You cannot approve requests you filed or changes to your own record." />
      <Tabs<View> value={view} onChange={(v) => { setView(v); setPage(1); }} tabs={[{ id: 'pending', label: 'Pending' }, { id: 'mine', label: 'My requests' }, { id: 'all', label: 'All' }]} />
      {msg && <div className="mb-4"><Alert tone={msg.tone} onClose={() => setMsg(null)}>{msg.text}</Alert></div>}
      {error && <Alert>{error.message}</Alert>}
      {!data ? <Loading /> : data.items.length === 0 ? <Card><Empty title={view === 'pending' ? 'Nothing waiting for approval' : 'No requests'} /></Card> : (
        <div className="space-y-4">
          {data.items.map((r) => (
            <Card
              key={r.id}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <Link href={`/employees/${r.employeeId}`} className="text-navy-700 hover:underline">{r.employeeName}</Link>
                  <span className="font-normal text-slate-500">{r.employeeNo} · {r.companyCode}</span>
                  <Badge tone={statusTone(r.status)}>{r.status.toLowerCase()}</Badge>
                </span>
              }
              actions={
                <div className="flex gap-2">
                  {r.canDecide && (
                    <>
                      <button className="btn-danger py-1.5" onClick={() => setDeciding({ r, action: 'reject' })}><X className="h-4 w-4" /> Reject</button>
                      <button className="btn-success py-1.5" onClick={() => setDeciding({ r, action: 'approve' })}><Check className="h-4 w-4" /> Approve</button>
                    </>
                  )}
                  {r.canCancel && <button className="btn-ghost py-1.5" onClick={() => cancel(r)}>Withdraw</button>}
                  {r.status === 'PENDING' && !r.canDecide && !r.canCancel && <span className="text-xs text-slate-500">Awaiting another approver</span>}
                </div>
              }
            >
              <ChangeSummary r={r} labels={data.labels} />
              <p className="mt-3 text-xs text-slate-500">
                {r.referenceNo} · requested by {r.requestedBy} on {fmtDateTime(r.createdAt)}
                {r.decidedAt ? ` · decided ${fmtDateTime(r.decidedAt)}` : ''}
                {r.decisionRemarks ? ` · “${r.decisionRemarks}”` : ''}
              </p>
            </Card>
          ))}
          <Card bodyClass="p-0"><Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} /></Card>
        </div>
      )}
      <Modal
        open={!!deciding}
        title={deciding?.action === 'approve' ? `Approve ${deciding.r.referenceNo}` : `Reject ${deciding?.r.referenceNo ?? ''}`}
        onClose={() => setDeciding(null)}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setDeciding(null)}>Cancel</button>
            <button className={deciding?.action === 'approve' ? 'btn-success' : 'btn-danger'} disabled={busy || (deciding?.action === 'reject' && remarks.length < 5)} onClick={decide}>
              {busy && <Spinner />} {deciding?.action === 'approve' ? 'Approve' : 'Reject'}
            </button>
          </>
        }
      >
        {deciding && <ChangeSummary r={deciding.r} labels={data?.labels} />}
        <Field label={deciding?.action === 'reject' ? 'Reason for rejecting *' : 'Remarks'} className="mt-4">
          <textarea className="input" rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
        </Field>
      </Modal>
    </>
  );
}
