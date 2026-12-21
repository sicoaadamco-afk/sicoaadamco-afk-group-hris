'use client';
import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { Alert, Badge, Card, Empty, Field, Modal, Select, Spinner } from './ui';

export type FieldDef<T> = {
  key: keyof T & string;
  label: string;
  type?: 'text' | 'number' | 'select' | 'checkbox' | 'textarea' | 'json';
  options?: { value: string; label: string }[];
  required?: boolean;
  upper?: boolean;
  lockOnEdit?: boolean;
  hint?: string;
};

export type ColumnDef<T> = { label: string; render: (row: T) => React.ReactNode; className?: string };

/** Table plus create/edit modal for simple configuration records. */
export function CrudTable<T extends { id: string; isActive?: boolean }>({
  title, rows, columns, fields, endpoint, canEdit, blank, onSaved, toPayload,
}: {
  title: string;
  rows: T[] | undefined;
  columns: ColumnDef<T>[];
  fields: FieldDef<T>[];
  endpoint: string;
  canEdit: boolean;
  blank: Partial<T>;
  onSaved: () => void;
  toPayload?: (v: Record<string, unknown>) => Record<string, unknown>;
}) {
  const [edit, setEdit] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!edit) return;
    setBusy(true);
    setError(null);
    const { id, ...rest } = edit;
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      let v = rest[f.key];
      if (f.type === 'number') v = v === '' || v === null || v === undefined ? undefined : Number(v);
      if (f.type === 'json' && typeof v === 'string') {
        try { v = v.trim() ? JSON.parse(v) : undefined; } catch { setError(`${f.label} must be valid JSON`); setBusy(false); return; }
      }
      if (f.upper && typeof v === 'string') v = v.toUpperCase();
      if (v === '') v = f.type === 'select' && !f.required ? null : undefined;
      if (v !== undefined) body[f.key] = v;
    }
    try {
      await apiFetch(id ? `${endpoint}/${id}` : endpoint, { method: id ? 'PATCH' : 'POST', json: toPayload ? toPayload(body) : body });
      setEdit(null);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title={title}
      bodyClass="p-0"
      actions={canEdit && <button className="btn-primary py-1.5" onClick={() => { setError(null); setEdit({ ...blank }); }}><Plus className="h-4 w-4" /> Add</button>}
    >
      {!rows ? null : rows.length === 0 ? <Empty title="Nothing here yet" /> : (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr>{columns.map((c) => <th key={c.label} className={`th ${c.className ?? ''}`}>{c.label}</th>)}<th className="th" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={r.id} className={r.isActive === false ? 'text-slate-400' : ''}>
                  {columns.map((c) => <td key={c.label} className={`td ${c.className ?? ''}`}>{c.render(r)}</td>)}
                  <td className="td text-right whitespace-nowrap">
                    {r.isActive === false && <span className="mr-2"><Badge>Inactive</Badge></span>}
                    {canEdit && (
                      <button className="btn-ghost px-2 py-1" aria-label="Edit" onClick={() => {
                        setError(null);
                        const v: Record<string, unknown> = { ...r };
                        fields.filter((f) => f.type === 'json').forEach((f) => (v[f.key] = r[f.key] ? JSON.stringify(r[f.key]) : ''));
                        setEdit(v);
                      }}>
                        <Pencil className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={!!edit} title={edit?.id ? `Edit ${title.toLowerCase().replace(/s$/, '')}` : `Add ${title.toLowerCase().replace(/s$/, '')}`} onClose={() => setEdit(null)} footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" disabled={busy} onClick={save}>{busy && <Spinner />} Save</button></>}>
        {error && <div className="mb-4"><Alert>{error}</Alert></div>}
        {edit && (
          <div className="grid gap-4 sm:grid-cols-2">
            {fields.map((f) => {
              const v = edit[f.key];
              const set = (nv: unknown) => setEdit({ ...edit, [f.key]: nv });
              const disabled = !!(f.lockOnEdit && edit.id);
              if (f.type === 'checkbox')
                return <label key={f.key} className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} /> {f.label}</label>;
              return (
                <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`} hint={f.hint} className={f.type === 'textarea' || f.type === 'json' ? 'sm:col-span-2' : ''}>
                  {f.type === 'select' ? (
                    <Select value={(v as string) ?? ''} onChange={set} disabled={disabled} placeholder={f.required ? 'Select…' : '—'} options={f.options ?? []} />
                  ) : f.type === 'textarea' || f.type === 'json' ? (
                    <textarea className="input font-mono text-xs" rows={3} value={(v as string) ?? ''} onChange={(e) => set(e.target.value)} />
                  ) : (
                    <input className={`input ${f.upper ? 'uppercase' : ''}`} type={f.type === 'number' ? 'number' : 'text'} value={(v as string | number) ?? ''} disabled={disabled} onChange={(e) => set(e.target.value)} />
                  )}
                </Field>
              );
            })}
          </div>
        )}
      </Modal>
    </Card>
  );
}
