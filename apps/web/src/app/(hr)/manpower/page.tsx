'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { Pencil, Plus } from 'lucide-react';
import { apiFetch, ApiError, fetcher, qs } from '@/lib/api';
import { useCompanies, useDepartments, useMe, useSalaryGrades } from '@/lib/hooks';
import { Alert, Badge, Card, Field, Loading, Modal, PageHeader, Select, Spinner } from '@/components/ui';

interface Pos { id: string; code: string; title: string; jobClassification: string | null; approvedHeadcount: number; isActive: boolean; reportsToId: string | null; description: string | null; companyId: string; companyCode: string; departmentId: string; departmentName: string; salaryGradeId: string | null; salaryGrade: string | null; actual: number; vacancies: number; overComplement: number; utilization: number | null }
interface Resp { items: Pos[]; totals: { approved: number; actual: number; vacancies: number; overComplement: number; utilization: number | null } }

const blank = { id: '', companyId: '', departmentId: '', code: '', title: '', jobClassification: 'Rank and File', salaryGradeId: '', reportsToId: '', approvedHeadcount: 1, description: '', isActive: true };

export default function ManpowerPage() {
  const { can } = useMe();
  const { data: companies } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const { data: departments } = useDepartments(companyId || undefined);
  const { data, error, mutate } = useSWR<Resp>(`/positions${qs({ companyId, departmentId })}`, fetcher);
  const [edit, setEdit] = useState<typeof blank | null>(null);

  const byDept = new Map<string, Pos[]>();
  for (const p of data?.items ?? []) byDept.set(`${p.companyCode} · ${p.departmentName}`, [...(byDept.get(`${p.companyCode} · ${p.departmentName}`) ?? []), p]);

  return (
    <>
      <PageHeader
        title="Manpower complement"
        subtitle="Approved headcount per position compared with actual active employees."
        actions={
          <>
            {(companies?.length ?? 0) > 1 && <div className="w-48"><Select ariaLabel="Company" value={companyId} onChange={(v) => { setCompanyId(v); setDepartmentId(''); }} placeholder="All companies" options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} /></div>}
            <div className="w-52"><Select ariaLabel="Department" value={departmentId} onChange={setDepartmentId} placeholder="All departments" options={(departments ?? []).map((d) => ({ value: d.id, label: d.name }))} /></div>
            {can('position.manage') && <button className="btn-primary" onClick={() => setEdit({ ...blank, companyId: companyId || companies?.[0]?.id || '' })}><Plus className="h-4 w-4" /> New position</button>}
          </>
        }
      />
      {error && <Alert>{error.message}</Alert>}
      {!data ? <Loading /> : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-4">
            {[['Approved headcount', data.totals.approved], ['Actual headcount', data.totals.actual], ['Vacancies', data.totals.vacancies], ['Utilization', data.totals.utilization === null ? '—' : `${data.totals.utilization}%`]].map(([l, v]) => (
              <div key={l} className="card p-5"><div className="text-2xl font-semibold tabular-nums">{v}</div><div className="text-sm text-slate-500">{l}</div></div>
            ))}
          </div>
          <div className="space-y-6">
            {[...byDept.entries()].map(([dept, rows]) => (
              <Card key={dept} title={dept} bodyClass="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-slate-50"><tr><th className="th">Position</th><th className="th">Level</th><th className="th">Grade</th><th className="th text-right">Approved</th><th className="th text-right">Actual</th><th className="th text-right">Vacant</th><th className="th" /></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.map((p) => (
                        <tr key={p.id} className={p.isActive ? '' : 'text-slate-400'}>
                          <td className="td"><div className="font-medium">{p.title}</div><div className="text-xs text-slate-500">{p.code}{!p.isActive && ' · inactive'}</div></td>
                          <td className="td">{p.jobClassification ?? '—'}</td>
                          <td className="td">{p.salaryGrade ?? '—'}</td>
                          <td className="td text-right tabular-nums">{p.approvedHeadcount}</td>
                          <td className="td text-right tabular-nums">{p.actual}</td>
                          <td className="td text-right">{p.vacancies ? <Badge tone="amber">{p.vacancies}</Badge> : p.overComplement ? <Badge tone="red">+{p.overComplement} over</Badge> : <span className="text-slate-400">0</span>}</td>
                          <td className="td text-right">{can('position.manage') && <button className="btn-ghost px-2 py-1" aria-label={`Edit ${p.title}`} onClick={() => setEdit({ ...blank, ...p, salaryGradeId: p.salaryGradeId ?? '', reportsToId: p.reportsToId ?? '', description: p.description ?? '', jobClassification: p.jobClassification ?? '' })}><Pencil className="h-4 w-4" /></button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
      {edit && <PositionModal value={edit} positions={data?.items ?? []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); mutate(); }} />}
    </>
  );
}

function PositionModal({ value, positions, onClose, onSaved }: { value: typeof blank; positions: Pos[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(value);
  const { data: companies } = useCompanies();
  const { data: departments } = useDepartments(f.companyId || undefined);
  const { data: grades } = useSalaryGrades();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    const { id, ...body } = f;
    try {
      await apiFetch(id ? `/positions/${id}` : '/positions', { method: id ? 'PATCH' : 'POST', json: { ...body, code: body.code.toUpperCase(), approvedHeadcount: Number(body.approvedHeadcount), salaryGradeId: body.salaryGradeId || null, reportsToId: body.reportsToId || null, description: body.description || undefined, jobClassification: body.jobClassification || undefined } });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open title={f.id ? 'Edit position' : 'New position'} onClose={onClose} wide footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !f.title || !f.code || !f.departmentId} onClick={save}>{busy && <Spinner />} Save</button></>}>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Company *"><Select value={f.companyId} disabled={!!f.id} onChange={(v) => setF({ ...f, companyId: v, departmentId: '' })} placeholder="Select…" options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} /></Field>
        <Field label="Department *"><Select value={f.departmentId} onChange={(v) => setF({ ...f, departmentId: v })} placeholder="Select…" options={(departments ?? []).map((d) => ({ value: d.id, label: d.name }))} /></Field>
        <Field label="Position title *"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Code *" hint="Unique within the company, e.g. SALES-03"><input className="input uppercase" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        <Field label="Job level"><Select value={f.jobClassification} onChange={(v) => setF({ ...f, jobClassification: v })} placeholder="—" options={['Rank and File', 'Supervisory', 'Managerial', 'Executive'].map((x) => ({ value: x, label: x }))} /></Field>
        <Field label="Salary grade"><Select value={f.salaryGradeId} onChange={(v) => setF({ ...f, salaryGradeId: v })} placeholder="—" options={(grades ?? []).map((g) => ({ value: g.id, label: `${g.code} · ${g.name}` }))} /></Field>
        <Field label="Reports to"><Select value={f.reportsToId} onChange={(v) => setF({ ...f, reportsToId: v })} placeholder="—" options={positions.filter((p) => p.companyId === f.companyId && p.id !== f.id).map((p) => ({ value: p.id, label: `${p.title} (${p.departmentName})` }))} /></Field>
        <Field label="Approved headcount *"><input className="input" type="number" min={0} value={f.approvedHeadcount} onChange={(e) => setF({ ...f, approvedHeadcount: Number(e.target.value) })} /></Field>
        <Field label="Position description" className="sm:col-span-2"><textarea className="input" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label>
      </div>
    </Modal>
  );
}
