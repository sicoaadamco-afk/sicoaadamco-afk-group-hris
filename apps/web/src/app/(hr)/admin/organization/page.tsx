'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { fetcher } from '@/lib/api';
import { useCompanies, useMe } from '@/lib/hooks';
import type { Company, Department, Division, Location } from '@/lib/types';
import { PageHeader, Select, Tabs } from '@/components/ui';
import { CrudTable } from '@/components/crud';

type Tab = 'companies' | 'departments' | 'divisions' | 'locations';
const LOCATION_TYPES = ['HEAD_OFFICE', 'BRANCH', 'WAREHOUSE', 'MANUFACTURING', 'SERVICE_CENTER', 'FARM', 'LABORATORY', 'FIELD', 'OTHER'];
const nice = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

export default function OrganizationPage() {
  const { can } = useMe();
  const [tab, setTab] = useState<Tab>('companies');
  const { data: companies, mutate: mCo } = useCompanies();
  const [companyId, setCompanyId] = useState('');
  const cid = companyId || companies?.[0]?.id || '';
  const { data: departments, mutate: mDe } = useSWR<Department[]>(cid ? `/departments?companyId=${cid}` : null, fetcher);
  const { data: divisions, mutate: mDi } = useSWR<Division[]>(cid ? `/divisions?companyId=${cid}` : null, fetcher);
  const { data: locations, mutate: mLo } = useSWR<Location[]>(cid ? `/locations?companyId=${cid}` : null, fetcher);
  const edit = can('org.manage');
  const coName = (id: string | null) => companies?.find((c) => c.id === id)?.name ?? '—';

  return (
    <>
      <PageHeader
        title="Organization setup"
        subtitle="Companies, divisions, departments and work locations. Changes are recorded in the audit trail; nothing is deleted, only deactivated."
        actions={tab !== 'companies' && (companies?.length ?? 0) > 1 && <div className="w-52"><Select ariaLabel="Company" value={cid} onChange={setCompanyId} options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} /></div>}
      />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'companies', label: 'Companies' }, { id: 'divisions', label: 'Divisions' }, { id: 'departments', label: 'Departments' }, { id: 'locations', label: 'Branches and locations' }]} />
      {tab === 'companies' && (
        <CrudTable<Company>
          title="Companies" rows={companies} endpoint="/companies" canEdit={edit} onSaved={() => mCo()}
          blank={{ type: 'SUBSIDIARY', isActive: true, parentId: companies?.find((c) => c.type === 'PARENT')?.id ?? null }}
          columns={[
            { label: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span> },
            { label: 'Name', render: (r) => <><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500">{r.industry}</div></> },
            { label: 'Type', render: (r) => (r.type === 'PARENT' ? 'Parent company' : `Subsidiary of ${coName(r.parentId)}`) },
          ]}
          fields={[
            { key: 'code', label: 'Code', required: true, upper: true, lockOnEdit: true, hint: 'Prefix of employee numbers; cannot change later' },
            { key: 'name', label: 'Name', required: true },
            { key: 'legalName', label: 'Registered name' },
            { key: 'type', label: 'Type', type: 'select', required: true, options: [{ value: 'PARENT', label: 'Parent company' }, { value: 'SUBSIDIARY', label: 'Subsidiary' }] },
            { key: 'parentId', label: 'Parent company', type: 'select', options: (companies ?? []).filter((c) => c.type === 'PARENT').map((c) => ({ value: c.id, label: c.name })) },
            { key: 'tin', label: 'Company TIN' },
            { key: 'industry', label: 'Business lines', type: 'textarea' },
            { key: 'address', label: 'Address', type: 'textarea' },
            { key: 'isActive', label: 'Active', type: 'checkbox' },
          ]}
        />
      )}
      {tab === 'divisions' && (
        <CrudTable<Division>
          title="Divisions" rows={divisions} endpoint="/divisions" canEdit={edit} onSaved={() => mDi()} blank={{ companyId: cid, isActive: true }}
          columns={[{ label: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span> }, { label: 'Name', render: (r) => r.name }]}
          fields={[{ key: 'companyId', label: 'Company', type: 'select', required: true, lockOnEdit: true, options: (companies ?? []).map((c) => ({ value: c.id, label: c.name })) }, { key: 'code', label: 'Code', required: true, upper: true }, { key: 'name', label: 'Name', required: true }, { key: 'isActive', label: 'Active', type: 'checkbox' }]}
        />
      )}
      {tab === 'departments' && (
        <CrudTable<Department>
          title="Departments" rows={departments} endpoint="/departments" canEdit={edit} onSaved={() => mDe()} blank={{ companyId: cid, isActive: true }}
          columns={[
            { label: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span> },
            { label: 'Name', render: (r) => r.name },
            { label: 'Division', render: (r) => divisions?.find((d) => d.id === r.divisionId)?.name ?? '—' },
          ]}
          fields={[
            { key: 'companyId', label: 'Company', type: 'select', required: true, lockOnEdit: true, options: (companies ?? []).map((c) => ({ value: c.id, label: c.name })) },
            { key: 'divisionId', label: 'Division', type: 'select', options: (divisions ?? []).map((d) => ({ value: d.id, label: d.name })) },
            { key: 'code', label: 'Code', required: true, upper: true },
            { key: 'name', label: 'Name', required: true },
            { key: 'parentId', label: 'Parent department', type: 'select', options: (departments ?? []).map((d) => ({ value: d.id, label: d.name })) },
            { key: 'isActive', label: 'Active', type: 'checkbox' },
          ]}
        />
      )}
      {tab === 'locations' && (
        <CrudTable<Location>
          title="Locations" rows={locations} endpoint="/locations" canEdit={edit} onSaved={() => mLo()} blank={{ companyId: cid, type: 'BRANCH', isActive: true }}
          columns={[{ label: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span> }, { label: 'Name', render: (r) => r.name }, { label: 'Type', render: (r) => nice(r.type) }, { label: 'Address', render: (r) => r.address ?? '—' }]}
          fields={[
            { key: 'companyId', label: 'Company', type: 'select', required: true, lockOnEdit: true, options: (companies ?? []).map((c) => ({ value: c.id, label: c.name })) },
            { key: 'type', label: 'Type', type: 'select', required: true, options: LOCATION_TYPES.map((t) => ({ value: t, label: nice(t) })) },
            { key: 'code', label: 'Code', required: true, upper: true },
            { key: 'name', label: 'Name', required: true },
            { key: 'address', label: 'Address', type: 'textarea' },
            { key: 'isActive', label: 'Active', type: 'checkbox' },
          ]}
        />
      )}
    </>
  );
}
