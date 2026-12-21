'use client';
import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, BadgeCheck, Briefcase, CalendarClock, FileWarning, FolderOpen, UserPlus, Users } from 'lucide-react';
import { fetcher, qs } from '@/lib/api';
import { useCompanies, useDepartments, useLookups } from '@/lib/hooks';
import { daysLabel, fmtDate } from '@/lib/format';
import { Alert, Card, Loading, PageHeader, Select } from '@/components/ui';

interface Overview {
  asOf: string;
  kpis: { totalEmployees: number; newHires30d: number; openPositions: number; pendingApprovals: number; separations30d: number };
  distributionByCompany: { companyId: string; code: string; name: string; type: string; n: number; percent: number }[];
  headcountByDepartment: { departmentId: string; name: string; company: string; n: number }[];
  headcountByClassification: { classification: string; n: number; percent: number }[];
  activities: { pendingChangeRequests: number; probationReviewsDue: number; contractsExpiring60d: number; incomplete201Files: number; documentsExpiring30d: number };
  probationDue: { id: string; employeeNo: string; name: string; company: string; probationEndDate: string; daysLeft: number }[];
  contractsExpiring: { id: string; employeeNo: string; name: string; company: string; contractEndDate: string; daysLeft: number }[];
  comingInLaterPhases: { label: string; phase: number }[];
}

const COMPANY_COLORS = ['bg-navy-700', 'bg-sage-500', 'bg-navy-400', 'bg-sage-300', 'bg-slate-400'];

function Kpi({ label, value, icon: Icon, href }: { label: string; value: number; icon: typeof Users; href?: string }) {
  const body = (
    <div className="card flex items-center gap-4 p-5 transition hover:border-navy-200">
      <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-navy-50 text-navy-700">
        <Icon className="h-5 w-5" aria-hidden />
      </div>
      <div>
        <div className="text-3xl font-semibold tabular-nums text-slate-900">{value.toLocaleString()}</div>
        <div className="text-sm text-slate-500">{label}</div>
      </div>
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

export default function DashboardPage() {
  const [companyId, setCompanyId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const { data: companies } = useCompanies();
  const { data: departments } = useDepartments(companyId || undefined);
  const { label } = useLookups();
  const { data, error, isLoading } = useSWR<Overview>(`/dashboard${qs({ companyId, departmentId })}`, fetcher);
  const scopeLabel = companyId ? companies?.find((c) => c.id === companyId)?.name : (companies?.length ?? 0) > 1 ? 'All companies' : companies?.[0]?.name;

  return (
    <>
      <PageHeader
        title="HR Overview"
        subtitle={`Consolidated workforce overview · ${scopeLabel ?? ''}${data ? ` · as of ${fmtDate(data.asOf)}` : ''}`}
        actions={
          <>
            {(companies?.length ?? 0) > 1 && (
              <div className="w-48">
                <Select ariaLabel="Company" value={companyId} onChange={(v) => { setCompanyId(v); setDepartmentId(''); }} placeholder="All companies" options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} />
              </div>
            )}
            <div className="w-52">
              <Select ariaLabel="Department" value={departmentId} onChange={setDepartmentId} placeholder="All departments" options={(departments ?? []).map((d) => ({ value: d.id, label: d.name }))} />
            </div>
          </>
        }
      />
      {error && <Alert>{error.message}</Alert>}
      {isLoading && <Loading />}
      {data && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Employees" value={data.kpis.totalEmployees} icon={Users} href="/employees" />
            <Kpi label="New hires (30 days)" value={data.kpis.newHires30d} icon={UserPlus} />
            <Kpi label="Open positions" value={data.kpis.openPositions} icon={Briefcase} href="/manpower" />
            <Kpi label="Pending approvals" value={data.kpis.pendingApprovals} icon={BadgeCheck} href="/approvals" />
          </div>

          <div className="grid items-start gap-6 lg:grid-cols-5">
            <Card title="Workforce distribution" className="lg:col-span-3">
              {data.distributionByCompany.length === 0 ? (
                <p className="text-sm text-slate-500">No active employees in this view.</p>
              ) : (
                <>
                  <div className="mb-5 flex h-3 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                    {data.distributionByCompany.map((c, i) => (
                      <div key={c.companyId} className={COMPANY_COLORS[i % COMPANY_COLORS.length]} style={{ width: `${c.percent}%` }} />
                    ))}
                  </div>
                  <ul className="space-y-3">
                    {data.distributionByCompany.map((c, i) => (
                      <li key={c.companyId} className="flex items-center gap-3">
                        <span className={`h-2.5 w-2.5 rounded-full ${COMPANY_COLORS[i % COMPANY_COLORS.length]}`} aria-hidden />
                        <span className="flex-1 text-sm">
                          {c.name} <span className="text-slate-400">· {c.type === 'PARENT' ? 'Parent company' : 'Subsidiary'}</span>
                        </span>
                        <span className="w-14 text-right text-sm tabular-nums text-slate-500">{c.n}</span>
                        <span className="w-14 text-right text-sm font-semibold tabular-nums">{c.percent}%</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>

            <Card title="Pending HR activities" className="lg:col-span-2" bodyClass="p-0">
              <ul className="divide-y divide-slate-100 text-sm">
                {[
                  { icon: BadgeCheck, label: 'Master-file changes awaiting approval', n: data.activities.pendingChangeRequests, href: '/approvals' },
                  { icon: CalendarClock, label: 'Probation reviews due (30 days)', n: data.activities.probationReviewsDue, href: '/employees?classification=PROBATIONARY' },
                  { icon: AlertTriangle, label: 'Contracts expiring (60 days)', n: data.activities.contractsExpiring60d, href: '/employees?classification=CONTRACTUAL,PROJECT_BASED,SEASONAL,CONSULTANT' },
                  { icon: FolderOpen, label: 'Incomplete 201 files', n: data.activities.incomplete201Files, href: '/employees?incomplete201=true' },
                  { icon: FileWarning, label: 'Documents expiring (30 days)', n: data.activities.documentsExpiring30d },
                ].map((a) => {
                  const row = (
                    <div className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
                      <a.icon className="h-4 w-4 text-slate-400" aria-hidden />
                      <span className="flex-1">{a.label}</span>
                      <span className={`min-w-[2rem] rounded-full px-2 py-0.5 text-center text-sm font-semibold tabular-nums ${a.n ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-500'}`}>{a.n}</span>
                    </div>
                  );
                  return <li key={a.label}>{a.href ? <Link href={a.href}>{row}</Link> : row}</li>;
                })}
                {data.comingInLaterPhases.map((p) => (
                  <li key={p.label} className="flex items-center gap-3 px-5 py-3 text-slate-400">
                    <span className="h-4 w-4" />
                    <span className="flex-1">{p.label}</span>
                    <span className="text-xs">Phase {p.phase}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-5">
            <Card title="Headcount by department (top 10)" className="lg:col-span-3">
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.headcountByDepartment.map((d) => ({ ...d, label: `${d.name} (${d.company})` }))} layout="vertical" margin={{ left: 10, right: 20 }}>
                    <CartesianGrid horizontal={false} stroke="#e2e8f0" />
                    <XAxis type="number" allowDecimals={false} tick={{ fontSize: 12, fill: '#64748b' }} />
                    <YAxis type="category" dataKey="label" width={190} tick={{ fontSize: 12, fill: '#334155' }} />
                    <Tooltip cursor={{ fill: '#f1f5f9' }} />
                    <Bar dataKey="n" name="Employees" fill="#1e3a5f" radius={[0, 4, 4, 0]} barSize={16} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>
            <Card title="By employment classification" className="lg:col-span-2">
              <ul className="space-y-3">
                {data.headcountByClassification.map((c) => (
                  <li key={c.classification}>
                    <div className="mb-1 flex justify-between text-sm">
                      <span>{label('EMPLOYMENT_CLASSIFICATION', c.classification)}</span>
                      <span className="tabular-nums text-slate-500">
                        {c.n} · {c.percent}%
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100">
                      <div className="h-2 rounded-full bg-sage-500" style={{ width: `${c.percent}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
              <p className="mt-5 text-xs text-slate-500">{data.kpis.separations30d} separation{data.kpis.separations30d === 1 ? '' : 's'} recorded in the last 30 days.</p>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Probation reviews due" bodyClass="p-0">
              <DueList rows={data.probationDue.map((p) => ({ ...p, date: p.probationEndDate }))} empty="No probation reviews due in the next 30 days." />
            </Card>
            <Card title="Contracts expiring" bodyClass="p-0">
              <DueList rows={data.contractsExpiring.map((p) => ({ ...p, date: p.contractEndDate }))} empty="No contracts expiring in the next 60 days." />
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

function DueList({ rows, empty }: { rows: { id: string; employeeNo: string; name: string; company: string; date: string; daysLeft: number }[]; empty: string }) {
  if (!rows.length) return <p className="px-5 py-6 text-sm text-slate-500">{empty}</p>;
  return (
    <table className="w-full">
      <tbody className="divide-y divide-slate-100">
        {rows.map((r) => (
          <tr key={r.id} className="hover:bg-slate-50">
            <td className="td">
              <Link href={`/employees/${r.id}`} className="font-medium text-navy-700 hover:underline">
                {r.name}
              </Link>
              <div className="text-xs text-slate-500">
                {r.employeeNo} · {r.company}
              </div>
            </td>
            <td className="td text-right">
              <div>{fmtDate(r.date)}</div>
              <div className={`text-xs ${r.daysLeft < 0 ? 'font-medium text-red-600' : r.daysLeft <= 14 ? 'text-amber-700' : 'text-slate-500'}`}>{daysLabel(r.daysLeft)}</div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
