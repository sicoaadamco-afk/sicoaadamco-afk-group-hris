'use client';
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { Download, Plus, Search } from 'lucide-react';
import { fetcher, qs } from '@/lib/api';
import { useCompanies, useDepartments, useLookups, useMe } from '@/lib/hooks';
import { fmtDate, tenure } from '@/lib/format';
import type { EmployeeRow, Page } from '@/lib/types';
import { Alert, Badge, Card, Empty, Loading, PageHeader, Pager, Select, statusTone } from '@/components/ui';

function EmployeeDirectory() {
  const params = useSearchParams();
  const router = useRouter();
  const { can } = useMe();
  const { list, label } = useLookups();
  const { data: companies } = useCompanies();
  const [f, setF] = useState(() => ({
    q: params.get('q') ?? '',
    companyId: params.get('companyId') ?? '',
    departmentId: params.get('departmentId') ?? '',
    status: params.get('status') ?? 'ACTIVE,ON_LEAVE,SUSPENDED',
    classification: params.get('classification') ?? '',
    incomplete201: params.get('incomplete201') ?? '',
    page: Number(params.get('page') ?? 1),
  }));
  const [search, setSearch] = useState(f.q);
  const { data: departments } = useDepartments(f.companyId || undefined);
  useEffect(() => {
    const t = setTimeout(() => setF((x) => (x.q === search ? x : { ...x, q: search, page: 1 })), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    router.replace(`/employees${qs({ ...f, page: f.page > 1 ? f.page : undefined })}`, { scroll: false });
  }, [f, router]);

  const query = qs({ ...f, pageSize: 25 });
  const { data, error, isLoading } = useSWR<Page<EmployeeRow>>(`/employees${query}`, fetcher, { keepPreviousData: true });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch, page: 1 }));
  const statusOptions = [{ value: 'ACTIVE,ON_LEAVE,SUSPENDED', label: 'Current employees' }, ...list('EMPLOYMENT_STATUS').map((s) => ({ value: s.code, label: s.label }))];

  return (
    <>
      <PageHeader
        title="Employees"
        subtitle="Employee master file. Records are scoped to the companies and departments you are assigned."
        actions={
          <>
            {can('report.export') && (
              <a className="btn-secondary" href={`/api/employees/export.xlsx${qs({ ...f, page: undefined })}`}>
                <Download className="h-4 w-4" /> Export to Excel
              </a>
            )}
            {can('employee.create') && (
              <Link className="btn-primary" href="/employees/new">
                <Plus className="h-4 w-4" /> Add employee
              </Link>
            )}
          </>
        }
      />
      <Card bodyClass="p-0">
        <div className="grid gap-3 border-b border-slate-100 p-4 md:grid-cols-2 xl:grid-cols-5">
          <div className="relative xl:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" aria-hidden />
            <input className="input pl-9" placeholder="Search name, employee no. or position" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search employees" />
          </div>
          {(companies?.length ?? 0) > 1 ? (
            <Select ariaLabel="Company" value={f.companyId} onChange={(v) => set({ companyId: v, departmentId: '' })} placeholder="All companies" options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} />
          ) : (
            <Select ariaLabel="Department" value={f.departmentId} onChange={(v) => set({ departmentId: v })} placeholder="All departments" options={(departments ?? []).map((d) => ({ value: d.id, label: d.name }))} />
          )}
          <Select ariaLabel="Status" value={f.status} onChange={(v) => set({ status: v })} placeholder="Any status" options={statusOptions} />
          <Select ariaLabel="Classification" value={f.classification} onChange={(v) => set({ classification: v })} placeholder="Any classification" options={list('EMPLOYMENT_CLASSIFICATION').map((s) => ({ value: s.code, label: s.label }))} />
          {(companies?.length ?? 0) > 1 && f.companyId && (
            <Select ariaLabel="Department" value={f.departmentId} onChange={(v) => set({ departmentId: v })} placeholder="All departments" options={(departments ?? []).map((d) => ({ value: d.id, label: d.name }))} />
          )}
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={f.incomplete201 === 'true'} onChange={(e) => set({ incomplete201: e.target.checked ? 'true' : '' })} /> Incomplete 201 file only
          </label>
        </div>
        {error && (
          <div className="p-4">
            <Alert>{error.message}</Alert>
          </div>
        )}
        {!data && isLoading && <Loading />}
        {data && data.items.length === 0 && <Empty title="No employees match these filters" />}
        {data && data.items.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50">
                <tr>
                  <th className="th">Employee</th>
                  <th className="th">Company</th>
                  <th className="th">Department / position</th>
                  <th className="th">Classification</th>
                  <th className="th">Hired</th>
                  <th className="th">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((e) => (
                  <tr key={e.id} className="cursor-pointer hover:bg-slate-50" onClick={() => router.push(`/employees/${e.id}`)}>
                    <td className="td">
                      <Link href={`/employees/${e.id}`} className="font-medium text-navy-700 hover:underline" onClick={(ev) => ev.stopPropagation()}>
                        {e.fullName}
                      </Link>
                      <div className="text-xs text-slate-500">{e.employeeNo}</div>
                    </td>
                    <td className="td">{e.companyName}</td>
                    <td className="td">
                      <div>{e.departmentName}</div>
                      <div className="text-xs text-slate-500">{e.positionTitle ?? 'No position'}</div>
                    </td>
                    <td className="td">{label('EMPLOYMENT_CLASSIFICATION', e.classification)}</td>
                    <td className="td whitespace-nowrap">
                      <div>{fmtDate(e.dateHired)}</div>
                      <div className="text-xs text-slate-500">{tenure(e.dateHired)}</div>
                    </td>
                    <td className="td">
                      <Badge tone={statusTone(e.status)}>{label('EMPLOYMENT_STATUS', e.status)}</Badge>
                      {e.archivedAt && <span className="ml-1"><Badge>Archived</Badge></span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(p) => setF((x) => ({ ...x, page: p }))} />}
      </Card>
    </>
  );
}

export default function EmployeesPage() {
  return (
    <Suspense fallback={<Loading />}>
      <EmployeeDirectory />
    </Suspense>
  );
}
