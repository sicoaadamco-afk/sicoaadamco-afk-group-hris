'use client';
import { useLookups } from '@/lib/hooks';
import type { Personal } from '@/lib/types';
import { Field, Select } from './ui';

export const emptyPersonal = (): Personal => ({
  firstName: '', middleName: '', lastName: '', suffix: '', birthDate: '', gender: '', civilStatus: '', email: '', mobile: '', address: '', emergencyName: '', emergencyRelation: '', emergencyPhone: '',
});

/** Turns empty strings into nulls so optional fields validate on the API. */
export function cleanPersonal(p: Personal) {
  const { restricted: _r, ...rest } = p;
  return Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, v === '' ? null : v]));
}

export function PersonalFields({ value, onChange }: { value: Personal; onChange: (p: Personal) => void }) {
  const { list } = useLookups();
  const set = (k: keyof Personal) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Field label="First name *"><input className="input" required value={value.firstName} onChange={set('firstName')} /></Field>
      <Field label="Middle name"><input className="input" value={value.middleName ?? ''} onChange={set('middleName')} /></Field>
      <Field label="Last name *"><input className="input" required value={value.lastName} onChange={set('lastName')} /></Field>
      <Field label="Suffix"><input className="input" value={value.suffix ?? ''} onChange={set('suffix')} placeholder="Jr., III" /></Field>
      <Field label="Birthdate"><input className="input" type="date" value={value.birthDate ?? ''} onChange={set('birthDate')} /></Field>
      <Field label="Gender"><Select value={value.gender ?? ''} onChange={(v) => onChange({ ...value, gender: v })} placeholder="—" options={list('GENDER').map((g) => ({ value: g.code, label: g.label }))} /></Field>
      <Field label="Civil status"><Select value={value.civilStatus ?? ''} onChange={(v) => onChange({ ...value, civilStatus: v })} placeholder="—" options={list('CIVIL_STATUS').map((g) => ({ value: g.code, label: g.label }))} /></Field>
      <Field label="Mobile" hint="e.g. 09171234567"><input className="input" value={value.mobile ?? ''} onChange={set('mobile')} inputMode="tel" /></Field>
      <Field label="Personal email" className="sm:col-span-2"><input className="input" type="email" value={value.email ?? ''} onChange={set('email')} /></Field>
      <Field label="Residential address" className="sm:col-span-2"><input className="input" value={value.address ?? ''} onChange={set('address')} /></Field>
      <Field label="Emergency contact"><input className="input" value={value.emergencyName ?? ''} onChange={set('emergencyName')} /></Field>
      <Field label="Relationship"><input className="input" value={value.emergencyRelation ?? ''} onChange={set('emergencyRelation')} /></Field>
      <Field label="Emergency phone"><input className="input" value={value.emergencyPhone ?? ''} onChange={set('emergencyPhone')} /></Field>
    </div>
  );
}

export const GOV_LABELS = { sss: 'SSS number', philhealth: 'PhilHealth number', pagibig: 'Pag-IBIG MID', tin: 'TIN' } as const;
export const GOV_HINTS = { sss: '34-1234567-8', philhealth: '12-345678901-2', pagibig: '1234-5678-9012', tin: '123-456-789-000' } as const;
export type GovValues = Record<keyof typeof GOV_LABELS, string>;

export function GovIdFields({ value, onChange }: { value: GovValues; onChange: (v: GovValues) => void }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {(Object.keys(GOV_LABELS) as (keyof GovValues)[]).map((k) => (
        <Field key={k} label={GOV_LABELS[k]} hint={GOV_HINTS[k]}>
          <input className="input font-mono" value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })} autoComplete="off" />
        </Field>
      ))}
    </div>
  );
}
