'use client';
import { use, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { ArrowLeft, Download, Eye, FileUp, History, Pencil, Send } from 'lucide-react';
import { apiFetch, ApiError, fetcher } from '@/lib/api';
import { useCompanies, useDepartments, useDocumentTypes, useLocations, useLookups, useSalaryGrades } from '@/lib/hooks';
import { daysLabel, fmtBytes, fmtDate, fmtDateTime, tenure } from '@/lib/format';
import type { ChangeRequest, EmployeeDetail, Page, Personal } from '@/lib/types';
import { Alert, Badge, Card, Detail, Empty, Field, Loading, Modal, Select, Spinner, statusTone, Tabs } from '@/components/ui';
import { cleanPersonal, GOV_LABELS, GovIdFields, PersonalFields, type GovValues } from '@/components/employee-forms';
import { EmployeePicker } from '@/components/employee-picker';
import { ChangeSummary } from '@/components/change-summary';

type Tab = 'overview' | 'personal' | 'gov' | 'documents' | 'history' | 'requests';

export default function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: e, error, mutate } = useSWR<EmployeeDetail>(`/employees/${id}`, fetcher);
  const { label } = useLookups();
  const [tab, setTab] = useState<Tab>('overview');
  const [changeOpen, setChangeOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (error) return <Alert>{error.message}</Alert>;
  if (!e) return <Loading />;
  const em = e.employment;

  return (
    <>
      <Link href="/employees" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-4 w-4" /> Employees
      </Link>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-navy-100 text-lg font-semibold text-navy-700">
            {e.personal.firstName[0]}
            {e.personal.lastName[0]}
          </div>
          <div>
            <h1 className="text-2xl font-semibold">{e.fullName}</h1>
            <p className="text-sm text-slate-500">
              {e.employeeNo} · {em.positionTitle ?? 'No position'} · {em.departmentName}, {em.companyName}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge tone={statusTone(em.status)}>{label('EMPLOYMENT_STATUS', em.status)}</Badge>
              <Badge tone="navy">{label('EMPLOYMENT_CLASSIFICATION', em.classification)}</Badge>
              {e.archivedAt && <Badge>Archived {fmtDate(e.archivedAt)}</Badge>}
              {e.pendingChangeRequests > 0 && <Badge tone="amber">{e.pendingChangeRequests} change pending approval</Badge>}
            </div>
          </div>
        </div>
        {e.can.requestChange && !e.archivedAt && (
          <button className="btn-primary" onClick={() => setChangeOpen(true)}>
            <Send className="h-4 w-4" /> Request employment change
          </button>
        )}
      </div>
      {notice && (
        <div className="mb-4">
          <Alert tone="success" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        </div>
      )}
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'overview', label: 'Overview' },
          { id: 'personal', label: 'Personal' },
          { id: 'gov', label: 'Government IDs' },
          ...(e.can.viewDocuments ? [{ id: 'documents' as const, label: '201 file' }] : []),
          { id: 'history', label: 'Employment history' },
          ...(e.can.requestChange || e.can.approve ? [{ id: 'requests' as const, label: 'Change requests', count: e.pendingChangeRequests }] : []),
        ]}
      />
      {tab === 'overview' && <Overview e={e} />}
      {tab === 'personal' && <PersonalTab e={e} onSaved={() => { mutate(); setNotice('Personal information saved.'); }} />}
      {tab === 'gov' && <GovTab e={e} onRequested={(ref) => { mutate(); setNotice(`Change request ${ref} sent for approval.`); }} />}
      {tab === 'documents' && <DocumentsTab e={e} onChanged={() => mutate()} />}
      {tab === 'history' && <HistoryTab id={e.id} />}
      {tab === 'requests' && <RequestsTab id={e.id} />}
      <ChangeModal
        open={changeOpen}
        e={e}
        onClose={() => setChangeOpen(false)}
        onDone={(ref) => {
          setChangeOpen(false);
          mutate();
          setNotice(`Change request ${ref} sent for approval. The record updates once it is approved.`);
        }}
      />
    </>
  );
}

function Overview({ e }: { e: EmployeeDetail }) {
  const { label } = useLookups();
  const em = e.employment;
  const m = e.monitoring;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card title="Employment details" className="lg:col-span-2">
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
          <Detail label="Company">{em.companyName}</Detail>
          <Detail label="Department">{em.departmentName}</Detail>
          <Detail label="Position">{em.positionTitle}</Detail>
          <Detail label="Work location">{em.locationName}</Detail>
          <Detail label="Immediate supervisor">{em.supervisorId ? <Link className="text-navy-700 hover:underline" href={`/employees/${em.supervisorId}`}>{em.supervisorName}</Link> : '—'}</Detail>
          <Detail label="Salary grade">{e.can.viewPersonal ? em.salaryGradeCode ?? '—' : 'Restricted'}</Detail>
          <Detail label="Classification">{label('EMPLOYMENT_CLASSIFICATION', em.classification)}</Detail>
          <Detail label="Date hired">{fmtDate(em.dateHired)} <span className="text-slate-500">({tenure(em.dateHired)})</span></Detail>
          <Detail label="Regularization date">{fmtDate(em.regularizationDate)}</Detail>
          {em.contractEndDate && <Detail label="Contract end">{fmtDate(em.contractEndDate)}</Detail>}
          {em.separationDate && <Detail label="Separation date">{fmtDate(em.separationDate)}</Detail>}
        </dl>
      </Card>
      <div className="space-y-6">
        <Card title="Monitoring">
          <ul className="space-y-3 text-sm">
            {m.probationEndDate && (
              <li className="flex justify-between gap-2">
                <span>Probation review</span>
                <span className={m.probationDaysLeft! <= 30 ? 'font-medium text-amber-700' : 'text-slate-600'}>
                  {fmtDate(m.probationEndDate)} · {daysLabel(m.probationDaysLeft)}
                </span>
              </li>
            )}
            {m.contractDaysLeft !== null && (
              <li className="flex justify-between gap-2">
                <span>Contract end</span>
                <span className={m.contractDaysLeft <= 60 ? 'font-medium text-amber-700' : 'text-slate-600'}>{daysLabel(m.contractDaysLeft)}</span>
              </li>
            )}
            {!m.probationEndDate && m.contractDaysLeft === null && <li className="text-slate-500">No probation or contract deadlines.</li>}
          </ul>
        </Card>
        {e.documents201 && (
          <Card title="201 file completeness">
            <div className="mb-2 flex items-end justify-between">
              <span className="text-3xl font-semibold tabular-nums">{e.documents201.percent}%</span>
              <span className="text-sm text-slate-500">
                {e.documents201.complete} of {e.documents201.required} required
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-100">
              <div className={`h-2 rounded-full ${e.documents201.percent === 100 ? 'bg-sage-500' : 'bg-amber-400'}`} style={{ width: `${e.documents201.percent}%` }} />
            </div>
            {[...e.documents201.missing.map((d) => `Missing: ${d}`), ...e.documents201.expired.map((d) => `Expired: ${d}`)].length > 0 && (
              <ul className="mt-3 space-y-1 text-sm text-amber-800">
                {e.documents201.missing.map((d) => <li key={d}>Missing: {d}</li>)}
                {e.documents201.expired.map((d) => <li key={d}>Expired: {d}</li>)}
              </ul>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}

function PersonalTab({ e, onSaved }: { e: EmployeeDetail; onSaved: () => void }) {
  const { label } = useLookups();
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState<Personal>(e.personal);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const p = e.personal;

  if (p.restricted) return <Card><Alert tone="info">Personal details are restricted for your role. Name and gender only.</Alert></Card>;

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/employees/${e.id}/personal`, { method: 'PATCH', json: { ...cleanPersonal(form), version: e.version } });
      setEdit(false);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  if (edit)
    return (
      <form onSubmit={save}>
        <Card title="Edit personal information" actions={<span className="text-xs text-slate-500">Changes are recorded in the audit trail</span>}>
          {error && <div className="mb-4"><Alert>{error}</Alert></div>}
          <PersonalFields value={form} onChange={setForm} />
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => { setEdit(false); setForm(e.personal); }}>Cancel</button>
            <button className="btn-primary" disabled={busy}>{busy && <Spinner />} Save</button>
          </div>
        </Card>
      </form>
    );

  return (
    <Card title="Personal information" actions={e.can.updatePersonal && !e.archivedAt && <button className="btn-secondary py-1.5" onClick={() => setEdit(true)}><Pencil className="h-4 w-4" /> Edit</button>}>
      <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
        <Detail label="Full name">{[p.firstName, p.middleName, p.lastName, p.suffix].filter(Boolean).join(' ')}</Detail>
        <Detail label="Birthdate">{fmtDate(p.birthDate)}</Detail>
        <Detail label="Gender">{label('GENDER', p.gender)}</Detail>
        <Detail label="Civil status">{label('CIVIL_STATUS', p.civilStatus)}</Detail>
        <Detail label="Mobile">{p.mobile || '—'}</Detail>
        <Detail label="Personal email">{p.email || '—'}</Detail>
        <div className="sm:col-span-2"><Detail label="Address">{p.address || '—'}</Detail></div>
        <Detail label="Emergency contact">{p.emergencyName || '—'}</Detail>
        <Detail label="Relationship">{p.emergencyRelation || '—'}</Detail>
        <Detail label="Emergency phone">{p.emergencyPhone || '—'}</Detail>
      </dl>
    </Card>
  );
}

function GovTab({ e, onRequested }: { e: EmployeeDetail; onRequested: (ref: string) => void }) {
  const [revealed, setRevealed] = useState<Record<string, string | null> | null>(null);
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<GovValues>({ sss: '', philhealth: '', pagibig: '', tin: '' });
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function reveal() {
    try {
      setRevealed(await apiFetch(`/employees/${e.id}/gov-ids/reveal`, { method: 'POST' }));
      setTimeout(() => setRevealed(null), 60_000);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reveal');
    }
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const govIds = Object.fromEntries(Object.entries(vals).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()]));
      const r = await apiFetch<{ referenceNo: string }>(`/employees/${e.id}/change-requests`, { method: 'POST', json: { changeType: 'GOV_IDS', govIds, reason } });
      setOpen(false);
      onRequested(r.referenceNo);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not submit');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="Government and statutory numbers"
      actions={
        <div className="flex gap-2">
          {e.can.revealGovIds && !revealed && <button className="btn-secondary py-1.5" onClick={reveal}><Eye className="h-4 w-4" /> Show full numbers</button>}
          {e.can.requestChange && !e.archivedAt && <button className="btn-secondary py-1.5" onClick={() => setOpen(true)}><Pencil className="h-4 w-4" /> Request update</button>}
        </div>
      }
    >
      {error && !open && <div className="mb-4"><Alert>{error}</Alert></div>}
      <dl className="grid gap-4 sm:grid-cols-4">
        {(Object.keys(GOV_LABELS) as (keyof typeof GOV_LABELS)[]).map((k) => (
          <Detail key={k} label={GOV_LABELS[k]}>
            <span className="font-mono">{revealed ? revealed[k] ?? 'Not on file' : e.govIds[k].masked ?? 'Not on file'}</span>
          </Detail>
        ))}
      </dl>
      <p className="mt-4 text-xs text-slate-500">{revealed ? 'Full numbers are hidden again after one minute. This view was logged.' : 'Numbers are encrypted at rest. Viewing full numbers is logged in the audit trail.'}</p>
      <Modal
        open={open}
        title="Request government number update"
        onClose={() => setOpen(false)}
        wide
        footer={<><button className="btn-secondary" onClick={() => setOpen(false)}>Cancel</button><button className="btn-primary" disabled={busy || reason.length < 5} onClick={submit}>{busy && <Spinner />} Submit for approval</button></>}
      >
        {error && <div className="mb-4"><Alert>{error}</Alert></div>}
        <p className="mb-4 text-sm text-slate-500">Fill in only the numbers that change. An HR approver other than you must approve the update.</p>
        <GovIdFields value={vals} onChange={setVals} />
        <Field label="Reason and supporting document *" className="mt-4">
          <textarea className="input" rows={2} value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="e.g. Employee submitted SSS E-1 form" />
        </Field>
      </Modal>
    </Card>
  );
}

interface Doc { id: string; documentTypeId: string; documentType: string; category: string; isSensitive: boolean; fileName: string; sizeBytes: number; issuedAt: string | null; expiresAt: string | null; version: number; supersededAt: string | null; uploadedBy: string; createdAt: string; remarks: string | null }

function DocumentsTab({ e, onChanged }: { e: EmployeeDetail; onChanged: () => void }) {
  const [history, setHistory] = useState(false);
  const { data: docs, mutate } = useSWR<Doc[]>(`/employees/${e.id}/documents${history ? '?history=true' : ''}`, fetcher);
  const { data: types } = useDocumentTypes();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ documentTypeId: '', issuedAt: '', expiresAt: '', remarks: '' });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const type = types?.find((t) => t.id === form.documentTypeId);
  const today = new Date().toISOString().slice(0, 10);

  async function upload() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.append('file', file);
    Object.entries(form).forEach(([k, v]) => v && fd.append(k, v));
    try {
      await apiFetch(`/employees/${e.id}/documents`, { method: 'POST', body: fd });
      setOpen(false);
      setFile(null);
      setForm({ documentTypeId: '', issuedAt: '', expiresAt: '', remarks: '' });
      mutate();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title="201 file"
      bodyClass="p-0"
      actions={
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-sm text-slate-600"><input type="checkbox" checked={history} onChange={(ev) => setHistory(ev.target.checked)} /> Show replaced versions</label>
          {e.can.uploadDocuments && !e.archivedAt && <button className="btn-primary py-1.5" onClick={() => setOpen(true)}><FileUp className="h-4 w-4" /> Upload</button>}
        </div>
      }
    >
      {!docs ? <Loading /> : docs.length === 0 ? <Empty title="No documents on file" /> : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Document</th><th className="th">File</th><th className="th">Expires</th><th className="th">Uploaded</th><th className="th" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {docs.map((d) => (
                <tr key={d.id} className={d.supersededAt ? 'text-slate-400' : ''}>
                  <td className="td">
                    <div className="font-medium">{d.documentType} {d.isSensitive && <Badge tone="red">Sensitive</Badge>}</div>
                    <div className="text-xs text-slate-500">{d.category}{d.version > 1 ? ` · version ${d.version}` : ''}{d.supersededAt ? ` · replaced ${fmtDate(d.supersededAt)}` : ''}</div>
                  </td>
                  <td className="td">{d.fileName}<div className="text-xs text-slate-500">{fmtBytes(d.sizeBytes)}</div></td>
                  <td className="td whitespace-nowrap">{d.expiresAt ? <span className={d.expiresAt < today ? 'font-medium text-red-600' : ''}>{fmtDate(d.expiresAt)}</span> : '—'}</td>
                  <td className="td whitespace-nowrap">{fmtDate(d.createdAt)}<div className="text-xs text-slate-500">{d.uploadedBy}</div></td>
                  <td className="td text-right"><a className="btn-ghost px-2 py-1" href={`/api/documents/${d.id}/download`} aria-label={`Download ${d.fileName}`}><Download className="h-4 w-4" /></a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={open} title="Upload to 201 file" onClose={() => setOpen(false)} footer={<><button className="btn-secondary" onClick={() => setOpen(false)}>Cancel</button><button className="btn-primary" disabled={busy || !file || !form.documentTypeId} onClick={upload}>{busy && <Spinner />} Upload</button></>}>
        {error && <div className="mb-4"><Alert>{error}</Alert></div>}
        <div className="space-y-4">
          <Field label="Document type *"><Select value={form.documentTypeId} onChange={(v) => setForm({ ...form, documentTypeId: v })} placeholder="Select…" options={(types ?? []).filter((t) => t.isActive).map((t) => ({ value: t.id, label: `${t.name}${t.requiredFor201 ? ' (required)' : ''}` }))} /></Field>
          <Field label="File *" hint="PDF, JPG, PNG or DOCX. A new upload replaces the current version; older versions are kept."><input type="file" className="input" accept=".pdf,.jpg,.jpeg,.png,.docx" onChange={(ev) => setFile(ev.target.files?.[0] ?? null)} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Issued on"><input type="date" className="input" value={form.issuedAt} onChange={(ev) => setForm({ ...form, issuedAt: ev.target.value })} /></Field>
            <Field label={type?.hasExpiry ? 'Expires on *' : 'Expires on'}><input type="date" className="input" value={form.expiresAt} onChange={(ev) => setForm({ ...form, expiresAt: ev.target.value })} /></Field>
          </div>
          <Field label="Remarks"><input className="input" value={form.remarks} onChange={(ev) => setForm({ ...form, remarks: ev.target.value })} /></Field>
        </div>
      </Modal>
    </Card>
  );
}

interface HistoryRow { id: string; effectiveDate: string; movementType: string; companyCode: string; companyName: string; departmentName: string; positionTitle: string | null; locationName: string | null; classification: string; status: string; remarks: string | null }

function HistoryTab({ id }: { id: string }) {
  const { data } = useSWR<HistoryRow[]>(`/employees/${id}/history`, fetcher);
  const { label } = useLookups();
  if (!data) return <Loading />;
  return (
    <Card title="Employment history" bodyClass="p-5">
      <ol className="relative space-y-6 border-l border-slate-200 pl-6">
        {data.map((h) => (
          <li key={h.id} className="relative">
            <span className="absolute -left-[31px] top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 border-white bg-navy-600 ring-1 ring-navy-200" />
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium">{label('MOVEMENT_TYPE', h.movementType)}</span>
              <span className="text-sm text-slate-500">{fmtDate(h.effectiveDate)}</span>
            </div>
            <p className="text-sm text-slate-600">
              {h.positionTitle ?? 'No position'} · {h.departmentName} · <span className="font-medium">{h.companyName}</span>
              {h.locationName ? ` · ${h.locationName}` : ''}
            </p>
            <p className="text-xs text-slate-500">{label('EMPLOYMENT_CLASSIFICATION', h.classification)} · {label('EMPLOYMENT_STATUS', h.status)}{h.remarks ? ` · ${h.remarks}` : ''}</p>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function RequestsTab({ id }: { id: string }) {
  const { data } = useSWR<Page<ChangeRequest> & { labels: Record<string, string> }>(`/change-requests?employeeId=${id}&pageSize=50`, fetcher);
  if (!data) return <Loading />;
  if (!data.items.length) return <Card><Empty title="No change requests for this employee" /></Card>;
  return (
    <div className="space-y-4">
      {data.items.map((r) => (
        <Card key={r.id} title={<span className="flex items-center gap-2"><History className="h-4 w-4 text-slate-400" />{r.referenceNo}<Badge tone={statusTone(r.status)}>{r.status.toLowerCase()}</Badge></span>}>
          <ChangeSummary r={r} labels={data.labels} />
          <p className="mt-3 text-xs text-slate-500">Requested by {r.requestedBy} on {fmtDateTime(r.createdAt)}{r.decidedAt ? ` · decided ${fmtDateTime(r.decidedAt)}` : ''}{r.decisionRemarks ? ` · “${r.decisionRemarks}”` : ''}</p>
        </Card>
      ))}
    </div>
  );
}

function ChangeModal({ open, e, onClose, onDone }: { open: boolean; e: EmployeeDetail; onClose: () => void; onDone: (ref: string) => void }) {
  const em = e.employment;
  const { list } = useLookups();
  const { data: companies } = useCompanies();
  const { data: grades } = useSalaryGrades();
  const initial = () => ({
    companyId: em.companyId, departmentId: em.departmentId, positionId: em.positionId ?? '', locationId: em.locationId ?? '', supervisorId: em.supervisorId ?? '', supervisorLabel: em.supervisorName ?? '',
    salaryGradeId: em.salaryGradeId ?? '', classification: em.classification, status: em.status, regularizationDate: em.regularizationDate ?? '', contractEndDate: em.contractEndDate ?? '', separationDate: em.separationDate ?? '',
  });
  const [f, setF] = useState(initial);
  const [movementType, setMovementType] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: departments } = useDepartments(f.companyId);
  const { data: locations } = useLocations(f.companyId);
  const { data: positions } = useSWR<{ items: { id: string; title: string; departmentId: string; isActive: boolean }[] }>(open ? `/positions?companyId=${f.companyId}` : null, fetcher);
  const separated = !!list('EMPLOYMENT_STATUS').find((s) => s.code === f.status)?.meta?.separated;
  const needsContract = !!list('EMPLOYMENT_CLASSIFICATION').find((s) => s.code === f.classification)?.meta?.requiresContractEnd;

  async function submit() {
    setBusy(true);
    setError(null);
    const base = initial();
    const changes: Record<string, string | null> = {};
    (Object.keys(base) as (keyof ReturnType<typeof initial>)[]).forEach((k) => {
      if (k === 'supervisorLabel') return;
      if ((f[k] ?? '') !== (base[k] ?? '')) changes[k] = f[k] === '' ? null : f[k];
    });
    try {
      const r = await apiFetch<{ referenceNo: string }>(`/employees/${e.id}/change-requests`, { method: 'POST', json: { changeType: 'EMPLOYMENT', movementType, effectiveDate, employment: changes, reason } });
      setF(initial());
      setReason('');
      setMovementType('');
      onDone(r.referenceNo);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not submit');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="Request employment change" onClose={onClose} wide footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !movementType || reason.length < 5} onClick={submit}>{busy && <Spinner />} Submit for approval</button></>}>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      <p className="mb-4 text-sm text-slate-500">Change only the fields that are moving. The master file is updated when an approver other than you approves the request, and the change is added to the employment history.</p>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Movement type *"><Select value={movementType} onChange={setMovementType} placeholder="Select…" options={list('MOVEMENT_TYPE').filter((m) => m.code !== 'HIRE').map((m) => ({ value: m.code, label: m.label }))} /></Field>
        <Field label="Effective date *"><input type="date" className="input" value={effectiveDate} onChange={(ev) => setEffectiveDate(ev.target.value)} /></Field>
        <div />
        <Field label="Company"><Select value={f.companyId} onChange={(v) => setF({ ...f, companyId: v, departmentId: '', positionId: '', locationId: '' })} options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} /></Field>
        <Field label="Department"><Select value={f.departmentId} onChange={(v) => setF({ ...f, departmentId: v, positionId: '' })} placeholder="Select…" options={(departments ?? []).filter((d) => d.isActive).map((d) => ({ value: d.id, label: d.name }))} /></Field>
        <Field label="Position"><Select value={f.positionId} onChange={(v) => setF({ ...f, positionId: v })} placeholder="—" options={(positions?.items ?? []).filter((p) => p.isActive && p.departmentId === f.departmentId).map((p) => ({ value: p.id, label: p.title }))} /></Field>
        <Field label="Work location"><Select value={f.locationId} onChange={(v) => setF({ ...f, locationId: v })} placeholder="—" options={(locations ?? []).map((l) => ({ value: l.id, label: l.name }))} /></Field>
        <Field label="Supervisor" className="sm:col-span-2"><EmployeePicker value={f.supervisorId} valueLabel={f.supervisorLabel} excludeId={e.id} onChange={(id, lbl) => setF({ ...f, supervisorId: id, supervisorLabel: lbl })} /></Field>
        <Field label="Classification"><Select value={f.classification} onChange={(v) => setF({ ...f, classification: v })} options={list('EMPLOYMENT_CLASSIFICATION').map((c) => ({ value: c.code, label: c.label }))} /></Field>
        <Field label="Status"><Select value={f.status} onChange={(v) => setF({ ...f, status: v })} options={list('EMPLOYMENT_STATUS').map((c) => ({ value: c.code, label: c.label }))} /></Field>
        <Field label="Salary grade"><Select value={f.salaryGradeId} onChange={(v) => setF({ ...f, salaryGradeId: v })} placeholder="—" options={(grades ?? []).map((g) => ({ value: g.id, label: g.code }))} /></Field>
        <Field label="Regularization date"><input type="date" className="input" value={f.regularizationDate} onChange={(ev) => setF({ ...f, regularizationDate: ev.target.value })} /></Field>
        {needsContract && <Field label="Contract end date"><input type="date" className="input" value={f.contractEndDate} onChange={(ev) => setF({ ...f, contractEndDate: ev.target.value })} /></Field>}
        {separated && <Field label="Separation date *"><input type="date" className="input" value={f.separationDate} onChange={(ev) => setF({ ...f, separationDate: ev.target.value })} /></Field>}
      </div>
      <Field label="Reason *" className="mt-4"><textarea className="input" rows={2} value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="Basis for the change, e.g. memo or evaluation reference" /></Field>
    </Modal>
  );
}
