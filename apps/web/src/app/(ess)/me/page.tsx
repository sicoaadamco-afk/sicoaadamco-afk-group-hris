'use client';
import useSWR from 'swr';
import { Download } from 'lucide-react';
import { fetcher } from '@/lib/api';
import { useLookups } from '@/lib/hooks';
import { fmtDate, tenure } from '@/lib/format';
import type { EmployeeDetail } from '@/lib/types';
import { Alert, Badge, Card, Detail, Empty, Loading, statusTone } from '@/components/ui';

interface Doc { id: string; documentType: string; fileName: string; expiresAt: string | null; createdAt: string }

export default function MyProfilePage() {
  const { data, error } = useSWR<{ employee: EmployeeDetail | null }>('/me/profile', fetcher);
  const { data: docs } = useSWR<Doc[]>('/me/documents', fetcher);
  const { label } = useLookups();
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return <Loading />;
  const e = data.employee;
  if (!e) return <Card><Empty title="Your account is not linked to an employee record">Ask HR to link your user account to your employee record.</Empty></Card>;
  const em = e.employment;
  const p = e.personal;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Hello, {p.firstName}</h1>
        <p className="text-sm text-slate-500">{e.employeeNo} · {em.positionTitle ?? 'No position'} · {em.departmentName}, {em.companyName}</p>
        <div className="mt-2 flex gap-1.5"><Badge tone={statusTone(em.status)}>{label('EMPLOYMENT_STATUS', em.status)}</Badge><Badge tone="navy">{label('EMPLOYMENT_CLASSIFICATION', em.classification)}</Badge></div>
      </div>
      <Card title="Employment">
        <dl className="grid gap-4 sm:grid-cols-3">
          <Detail label="Company">{em.companyName}</Detail>
          <Detail label="Department">{em.departmentName}</Detail>
          <Detail label="Position">{em.positionTitle}</Detail>
          <Detail label="Immediate supervisor">{em.supervisorName}</Detail>
          <Detail label="Work location">{em.locationName}</Detail>
          <Detail label="Date hired">{fmtDate(em.dateHired)} ({tenure(em.dateHired)})</Detail>
          <Detail label="Regularization date">{fmtDate(em.regularizationDate)}</Detail>
          {em.contractEndDate && <Detail label="Contract end">{fmtDate(em.contractEndDate)}</Detail>}
        </dl>
      </Card>
      <div className="grid gap-6 md:grid-cols-2">
        <Card title="Personal information">
          <dl className="grid gap-4 sm:grid-cols-2">
            <Detail label="Birthdate">{fmtDate(p.birthDate)}</Detail>
            <Detail label="Civil status">{label('CIVIL_STATUS', p.civilStatus)}</Detail>
            <Detail label="Mobile">{p.mobile || '—'}</Detail>
            <Detail label="Email">{p.email || '—'}</Detail>
            <div className="sm:col-span-2"><Detail label="Address">{p.address || '—'}</Detail></div>
            <Detail label="Emergency contact">{p.emergencyName ? `${p.emergencyName} (${p.emergencyRelation ?? ''})` : '—'}</Detail>
            <Detail label="Emergency phone">{p.emergencyPhone || '—'}</Detail>
          </dl>
          <p className="mt-4 text-xs text-slate-500">To correct your information, contact HR. Online update requests arrive with the self-service module.</p>
        </Card>
        <Card title="Government numbers">
          <dl className="grid gap-4 sm:grid-cols-2">
            <Detail label="SSS"><span className="font-mono">{e.govIds.sss.masked ?? 'Not on file'}</span></Detail>
            <Detail label="PhilHealth"><span className="font-mono">{e.govIds.philhealth.masked ?? 'Not on file'}</span></Detail>
            <Detail label="Pag-IBIG"><span className="font-mono">{e.govIds.pagibig.masked ?? 'Not on file'}</span></Detail>
            <Detail label="TIN"><span className="font-mono">{e.govIds.tin.masked ?? 'Not on file'}</span></Detail>
          </dl>
        </Card>
      </div>
      <Card title="My documents" bodyClass="p-0">
        {!docs ? <Loading /> : docs.length === 0 ? <Empty title="No documents on file" /> : (
          <ul className="divide-y divide-slate-100">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center justify-between px-5 py-3 text-sm">
                <span><span className="font-medium">{d.documentType}</span><span className="block text-xs text-slate-500">{d.fileName} · filed {fmtDate(d.createdAt)}{d.expiresAt ? ` · expires ${fmtDate(d.expiresAt)}` : ''}</span></span>
                <a className="btn-ghost px-2 py-1" href={`/api/documents/${d.id}/download`} aria-label={`Download ${d.documentType}`}><Download className="h-4 w-4" /></a>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
