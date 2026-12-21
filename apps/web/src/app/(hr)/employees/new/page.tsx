'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { ArrowLeft } from 'lucide-react';
import { apiFetch, ApiError, fetcher } from '@/lib/api';
import { useCompanies, useDepartments, useLocations, useLookups, useSalaryGrades } from '@/lib/hooks';
import type { Personal } from '@/lib/types';
import { Alert, Card, Field, PageHeader, Select, Spinner } from '@/components/ui';
import { cleanPersonal, emptyPersonal, GovIdFields, PersonalFields, type GovValues } from '@/components/employee-forms';
import { EmployeePicker } from '@/components/employee-picker';

interface PositionsResp {
  items: { id: string; title: string; departmentId: string; vacancies: number; isActive: boolean }[];
}

export default function NewEmployeePage() {
  const router = useRouter();
  const { list } = useLookups();
  const { data: companies } = useCompanies();
  const { data: grades } = useSalaryGrades();
  const [personal, setPersonal] = useState<Personal>(emptyPersonal());
  const [gov, setGov] = useState<GovValues>({ sss: '', philhealth: '', pagibig: '', tin: '' });
  const [emp, setEmp] = useState({ companyId: '', departmentId: '', locationId: '', positionId: '', supervisorId: '', supervisorLabel: '', salaryGradeId: '', classification: 'PROBATIONARY', status: 'ACTIVE', dateHired: new Date().toISOString().slice(0, 10), contractEndDate: '' });
  const { data: departments } = useDepartments(emp.companyId || undefined);
  const { data: locations } = useLocations(emp.companyId || undefined);
  const { data: positions } = useSWR<PositionsResp>(emp.companyId ? `/positions?companyId=${emp.companyId}` : null, fetcher);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cls = list('EMPLOYMENT_CLASSIFICATION').find((c) => c.code === emp.classification);
  const needsContract = !!cls?.meta?.requiresContractEnd;
  const deptPositions = useMemo(() => (positions?.items ?? []).filter((p) => p.isActive && (!emp.departmentId || p.departmentId === emp.departmentId)), [positions, emp.departmentId]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const nz = (v: string) => (v ? v : null);
    try {
      const r = await apiFetch<{ id: string }>('/employees', {
        method: 'POST',
        json: {
          personal: cleanPersonal(personal),
          employment: {
            companyId: emp.companyId,
            departmentId: emp.departmentId,
            locationId: nz(emp.locationId),
            positionId: nz(emp.positionId),
            supervisorId: nz(emp.supervisorId),
            salaryGradeId: nz(emp.salaryGradeId),
            classification: emp.classification,
            status: emp.status,
            dateHired: emp.dateHired,
            contractEndDate: needsContract ? nz(emp.contractEndDate) : null,
          },
          govIds: Object.fromEntries(Object.entries(gov).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
        },
      });
      router.push(`/employees/${r.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
      setBusy(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  return (
    <form onSubmit={submit}>
      <Link href="/employees" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ArrowLeft className="h-4 w-4" /> Employees
      </Link>
      <PageHeader title="Add employee" subtitle="An employee number is assigned automatically from the company code and hire year." />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        <Card title="Employment">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Company *">
              <Select required value={emp.companyId} onChange={(v) => setEmp({ ...emp, companyId: v, departmentId: '', locationId: '', positionId: '' })} placeholder="Select…" options={(companies ?? []).filter((c) => c.isActive).map((c) => ({ value: c.id, label: c.name }))} />
            </Field>
            <Field label="Department *">
              <Select required disabled={!emp.companyId} value={emp.departmentId} onChange={(v) => setEmp({ ...emp, departmentId: v, positionId: '' })} placeholder="Select…" options={(departments ?? []).filter((d) => d.isActive).map((d) => ({ value: d.id, label: d.name }))} />
            </Field>
            <Field label="Position">
              <Select disabled={!emp.companyId} value={emp.positionId} onChange={(v) => setEmp({ ...emp, positionId: v })} placeholder="—" options={deptPositions.map((p) => ({ value: p.id, label: `${p.title}${p.vacancies ? ` (${p.vacancies} open)` : ' (no vacancy)'}` }))} />
            </Field>
            <Field label="Work location">
              <Select disabled={!emp.companyId} value={emp.locationId} onChange={(v) => setEmp({ ...emp, locationId: v })} placeholder="—" options={(locations ?? []).filter((l) => l.isActive).map((l) => ({ value: l.id, label: l.name }))} />
            </Field>
            <Field label="Classification *">
              <Select required value={emp.classification} onChange={(v) => setEmp({ ...emp, classification: v })} options={list('EMPLOYMENT_CLASSIFICATION').map((c) => ({ value: c.code, label: c.label }))} />
            </Field>
            <Field label="Status *">
              <Select required value={emp.status} onChange={(v) => setEmp({ ...emp, status: v })} options={list('EMPLOYMENT_STATUS').filter((s) => s.meta?.countsAsActive).map((c) => ({ value: c.code, label: c.label }))} />
            </Field>
            <Field label="Date hired *">
              <input className="input" type="date" required value={emp.dateHired} onChange={(e) => setEmp({ ...emp, dateHired: e.target.value })} />
            </Field>
            {needsContract ? (
              <Field label="Contract end date *">
                <input className="input" type="date" required value={emp.contractEndDate} onChange={(e) => setEmp({ ...emp, contractEndDate: e.target.value })} />
              </Field>
            ) : (
              <Field label="Salary grade">
                <Select value={emp.salaryGradeId} onChange={(v) => setEmp({ ...emp, salaryGradeId: v })} placeholder="—" options={(grades ?? []).map((g) => ({ value: g.id, label: `${g.code} · ${g.name}` }))} />
              </Field>
            )}
            <Field label="Immediate supervisor" className="sm:col-span-2">
              <EmployeePicker value={emp.supervisorId} valueLabel={emp.supervisorLabel} onChange={(id, label) => setEmp({ ...emp, supervisorId: id, supervisorLabel: label })} />
            </Field>
            {needsContract && (
              <Field label="Salary grade">
                <Select value={emp.salaryGradeId} onChange={(v) => setEmp({ ...emp, salaryGradeId: v })} placeholder="—" options={(grades ?? []).map((g) => ({ value: g.id, label: `${g.code} · ${g.name}` }))} />
              </Field>
            )}
          </div>
        </Card>
        <Card title="Personal information">
          <PersonalFields value={personal} onChange={setPersonal} />
        </Card>
        <Card title="Government numbers">
          <p className="mb-4 text-sm text-slate-500">Stored encrypted. Later changes to these numbers need approval.</p>
          <GovIdFields value={gov} onChange={setGov} />
        </Card>
        <div className="flex justify-end gap-2">
          <Link href="/employees" className="btn-secondary">
            Cancel
          </Link>
          <button className="btn-primary" disabled={busy}>
            {busy && <Spinner />} Save employee
          </button>
        </div>
      </div>
    </form>
  );
}
