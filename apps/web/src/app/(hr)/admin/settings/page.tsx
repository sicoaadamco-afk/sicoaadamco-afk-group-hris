'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { fetcher } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import type { DocumentType, Lookup, SalaryGrade } from '@/lib/types';
import { Badge, PageHeader, Select, Tabs } from '@/components/ui';
import { CrudTable } from '@/components/crud';

type Tab = 'lookups' | 'documents' | 'grades';
const CATEGORIES = [
  ['EMPLOYMENT_CLASSIFICATION', 'Employment classifications', 'meta: {"probationMonths": 6} marks probation; {"requiresContractEnd": true} requires an end date'],
  ['EMPLOYMENT_STATUS', 'Employment statuses', 'meta: {"countsAsActive": true} counts in headcount; {"separated": true} marks separation'],
  ['MOVEMENT_TYPE', 'Movement types', ''],
  ['SEPARATION_TYPE', 'Separation types', ''],
  ['CIVIL_STATUS', 'Civil status', ''],
  ['GENDER', 'Gender', ''],
];

export default function SettingsPage() {
  const { can } = useMe();
  const [tab, setTab] = useState<Tab>('lookups');
  const [category, setCategory] = useState(CATEGORIES[0][0]);
  const { data: lookups, mutate: mL } = useSWR<Lookup[]>('/lookups', fetcher);
  const { data: docTypes, mutate: mD } = useSWR<DocumentType[]>('/document-types', fetcher);
  const { data: grades, mutate: mG } = useSWR<SalaryGrade[]>('/salary-grades', fetcher);
  const edit = can('settings.manage');
  const cat = CATEGORIES.find((c) => c[0] === category)!;

  return (
    <>
      <PageHeader title="Settings" subtitle="Configurable lists and rules. The system reads these instead of hard-coded values." />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[{ id: 'lookups', label: 'Lists and rules' }, { id: 'documents', label: '201 document types' }, { id: 'grades', label: 'Salary grades' }]} />
      {tab === 'lookups' && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="w-72"><Select ariaLabel="List" value={category} onChange={setCategory} options={CATEGORIES.map(([v, l]) => ({ value: v, label: l }))} /></div>
            {cat[2] && <p className="text-xs text-slate-500">{cat[2]}</p>}
          </div>
          <CrudTable<Lookup>
            title={cat[1]} rows={lookups?.filter((l) => l.category === category)} endpoint="/lookups" canEdit={edit} onSaved={() => mL()}
            blank={{ category, isActive: true, sortOrder: (lookups?.filter((l) => l.category === category).length ?? 0) + 1 }}
            columns={[
              { label: 'Code', render: (r) => <span className="font-mono text-xs">{r.code}</span> },
              { label: 'Label', render: (r) => r.label },
              { label: 'Rules', render: (r) => (r.meta ? <code className="text-xs text-slate-600">{JSON.stringify(r.meta)}</code> : '—') },
            ]}
            fields={[
              { key: 'category', label: 'List', type: 'select', required: true, lockOnEdit: true, options: CATEGORIES.map(([v, l]) => ({ value: v, label: l })) },
              { key: 'code', label: 'Code', required: true, upper: true, lockOnEdit: true, hint: 'Stored on records; cannot change later' },
              { key: 'label', label: 'Label', required: true },
              { key: 'sortOrder', label: 'Sort order', type: 'number' },
              { key: 'meta', label: 'Rules (JSON)', type: 'json' },
              { key: 'isActive', label: 'Active', type: 'checkbox' },
            ]}
          />
        </>
      )}
      {tab === 'documents' && (
        <CrudTable<DocumentType>
          title="Document types" rows={docTypes} endpoint="/document-types" canEdit={edit} onSaved={() => mD()} blank={{ isActive: true, requiredFor201: false, hasExpiry: false, isSensitive: false, sortOrder: (docTypes?.length ?? 0) + 1 }}
          columns={[
            { label: 'Document', render: (r) => <><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500">{r.category}</div></> },
            { label: 'Rules', render: (r) => <div className="flex flex-wrap gap-1">{r.requiredFor201 && <Badge tone="navy">Required for 201</Badge>}{r.hasExpiry && <Badge tone="amber">Expires</Badge>}{r.isSensitive && <Badge tone="red">Sensitive</Badge>}</div> },
          ]}
          fields={[
            { key: 'code', label: 'Code', required: true, upper: true, lockOnEdit: true },
            { key: 'name', label: 'Name', required: true },
            { key: 'category', label: '201 section', required: true },
            { key: 'sortOrder', label: 'Sort order', type: 'number' },
            { key: 'requiredFor201', label: 'Required for a complete 201 file', type: 'checkbox' },
            { key: 'hasExpiry', label: 'Has an expiry date (monitored)', type: 'checkbox' },
            { key: 'isSensitive', label: 'Sensitive (only users with sensitive-document access)', type: 'checkbox' },
            { key: 'isActive', label: 'Active', type: 'checkbox' },
          ]}
        />
      )}
      {tab === 'grades' && (
        <CrudTable<SalaryGrade>
          title="Salary grades" rows={grades} endpoint="/salary-grades" canEdit={edit} onSaved={() => mG()} blank={{ isActive: true, level: (grades?.length ?? 0) + 1 }}
          columns={[
            { label: 'Grade', render: (r) => <span className="font-medium">{r.code}</span> },
            { label: 'Name', render: (r) => r.name },
            { label: 'Level', render: (r) => r.level, className: 'text-right' },
            { label: 'Monthly range (PHP)', render: (r) => (r.minMonthly ? `${Number(r.minMonthly).toLocaleString()} – ${Number(r.maxMonthly ?? 0).toLocaleString()}` : '—'), className: 'text-right' },
          ]}
          fields={[
            { key: 'code', label: 'Code', required: true, upper: true },
            { key: 'name', label: 'Name', required: true },
            { key: 'level', label: 'Level', type: 'number', required: true },
            { key: 'minMonthly', label: 'Minimum monthly' },
            { key: 'maxMonthly', label: 'Maximum monthly' },
            { key: 'isActive', label: 'Active', type: 'checkbox' },
          ]}
        />
      )}
    </>
  );
}
