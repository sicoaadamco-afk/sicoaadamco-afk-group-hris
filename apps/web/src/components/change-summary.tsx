'use client';
import { ArrowRight } from 'lucide-react';
import { useLookups } from '@/lib/hooks';
import { fmtDate } from '@/lib/format';
import type { ChangeRequest } from '@/lib/types';

const FIELD_LABELS: Record<string, string> = {
  companyId: 'Company', departmentId: 'Department', positionId: 'Position', locationId: 'Work location', supervisorId: 'Supervisor', salaryGradeId: 'Salary grade',
  classification: 'Classification', status: 'Status', regularizationDate: 'Regularization date', contractEndDate: 'Contract end', separationDate: 'Separation date',
  sss: 'SSS number', philhealth: 'PhilHealth number', pagibig: 'Pag-IBIG MID', tin: 'TIN',
};

export function ChangeSummary({ r, labels = {} }: { r: ChangeRequest; labels?: Record<string, string> }) {
  const { label } = useLookups();
  const show = (k: string, v: unknown) => {
    if (v === null || v === undefined || v === '') return <span className="text-slate-400">none</span>;
    const s = String(v);
    if (k === 'classification') return label('EMPLOYMENT_CLASSIFICATION', s);
    if (k === 'status') return label('EMPLOYMENT_STATUS', s);
    if (k.endsWith('Date')) return fmtDate(s);
    return labels[s] ?? s;
  };
  const keys = Object.keys(r.after);
  return (
    <div className="space-y-2">
      <p className="text-sm">
        <span className="font-medium">{r.movementType ? label('MOVEMENT_TYPE', r.movementType) : 'Government number update'}</span>
        {r.effectiveDate && <span className="text-slate-500"> · effective {fmtDate(r.effectiveDate)}</span>}
      </p>
      <table className="text-sm">
        <tbody>
          {keys.map((k) => (
            <tr key={k}>
              <td className="py-0.5 pr-4 text-slate-500">{FIELD_LABELS[k] ?? k}</td>
              <td className="py-0.5 pr-2">{show(k, r.before[k] ?? r.before[`${k}Last4`])}</td>
              <td className="py-0.5 pr-2 text-slate-400"><ArrowRight className="h-3.5 w-3.5" /></td>
              <td className="py-0.5 font-medium">{show(k, r.after[k])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-slate-600">Reason: {r.reason}</p>
    </div>
  );
}
