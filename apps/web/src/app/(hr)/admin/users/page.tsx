'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { KeyRound, Lock, Pencil, Plus, Trash2, UserCheck, UserX } from 'lucide-react';
import { apiFetch, ApiError, fetcher, qs } from '@/lib/api';
import { useCompanies, useDepartments, useMe } from '@/lib/hooks';
import { fmtDateTime } from '@/lib/format';
import type { Page } from '@/lib/types';
import { Alert, Badge, Card, Field, Loading, Modal, PageHeader, Pager, Select, Spinner, Tabs } from '@/components/ui';
import { EmployeePicker } from '@/components/employee-picker';

interface RoleAssignment { roleCode: string; scope: string; companyId?: string | null; departmentId?: string | null; companyCode?: string | null; departmentName?: string | null; roleName?: string }
interface UserRow { id: string; email: string; displayName: string; employeeId: string | null; employeeNo: string | null; isActive: boolean; mustChangePassword: boolean; locked: boolean; lastLoginAt: string | null; roles: RoleAssignment[] }
interface Role { id: string; code: string; name: string; description: string | null; isSystem: boolean; permissions: string[]; userCount: number }
interface Permission { code: string; module: string; description: string }

const SCOPES = [
  ['GROUP', 'All companies'],
  ['COMPANY', 'One company'],
  ['DEPARTMENT', 'One department'],
  ['TEAM', 'Own reporting line'],
  ['SELF', 'Own record only'],
];

export default function UsersPage() {
  const { can } = useMe();
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  return (
    <>
      <PageHeader title="Users and roles" subtitle="System access is managed separately from HR records. Every change here is recorded in the audit trail." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'users', label: 'Users' }, { id: 'roles', label: 'Roles and permissions' }]} />
      {tab === 'users' ? <Users canManage={can('user.manage')} /> : <Roles canManage={can('role.manage')} />}
    </>
  );
}

function scopeText(a: RoleAssignment) {
  if (a.scope === 'GROUP') return 'all companies';
  if (a.scope === 'COMPANY') return a.companyCode ?? 'company';
  if (a.scope === 'DEPARTMENT') return a.departmentName ?? 'department';
  if (a.scope === 'TEAM') return 'own team';
  return 'self';
}

function Users({ canManage }: { canManage: boolean }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const { data, mutate } = useSWR<Page<UserRow>>(`/users${qs({ q, page, pageSize: 25 })}`, fetcher);
  const [edit, setEdit] = useState<UserRow | 'new' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: React.ReactNode } | null>(null);

  async function act(u: UserRow, action: 'reset' | 'unlock' | 'toggle') {
    try {
      if (action === 'reset') {
        const r = await apiFetch<{ temporaryPassword: string }>(`/users/${u.id}/reset-password`, { method: 'POST' });
        setNotice({ tone: 'success', text: <>Temporary password for {u.email}: <code className="rounded bg-white px-1.5 py-0.5 font-mono">{r.temporaryPassword}</code>. Share it privately; it is shown only once and must be changed at sign-in.</> });
      } else if (action === 'unlock') {
        await apiFetch(`/users/${u.id}/unlock`, { method: 'POST' });
        setNotice({ tone: 'success', text: `${u.email} unlocked.` });
      } else {
        await apiFetch(`/users/${u.id}`, { method: 'PATCH', json: { isActive: !u.isActive } });
        setNotice({ tone: 'success', text: `${u.email} ${u.isActive ? 'deactivated and signed out' : 'reactivated'}.` });
      }
      mutate();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof ApiError ? err.message : 'Action failed' });
    }
  }

  return (
    <>
      {notice && <div className="mb-4"><Alert tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Alert></div>}
      <Card bodyClass="p-0">
        <div className="flex items-center justify-between gap-3 border-b border-slate-100 p-4">
          <input className="input max-w-sm" placeholder="Search name or email" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} aria-label="Search users" />
          {canManage && <button className="btn-primary" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> New user</button>}
        </div>
        {!data ? <Loading /> : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">User</th><th className="th">Roles</th><th className="th">Last sign-in</th><th className="th">Status</th><th className="th" /></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((u) => (
                  <tr key={u.id} className={u.isActive ? '' : 'text-slate-400'}>
                    <td className="td"><div className="font-medium">{u.displayName}</div><div className="text-xs text-slate-500">{u.email}{u.employeeNo ? ` · ${u.employeeNo}` : ''}</div></td>
                    <td className="td"><div className="flex flex-wrap gap-1">{u.roles.map((r, i) => <Badge key={i} tone="navy">{r.roleName} · {scopeText(r)}</Badge>)}</div></td>
                    <td className="td whitespace-nowrap">{fmtDateTime(u.lastLoginAt)}</td>
                    <td className="td"><div className="flex flex-wrap gap-1">{!u.isActive ? <Badge>Inactive</Badge> : <Badge tone="green">Active</Badge>}{u.locked && <Badge tone="red">Locked</Badge>}{u.mustChangePassword && <Badge tone="amber">Temp password</Badge>}</div></td>
                    <td className="td whitespace-nowrap text-right">
                      {canManage && (
                        <>
                          <button className="btn-ghost px-2 py-1" title="Edit roles" onClick={() => setEdit(u)}><Pencil className="h-4 w-4" /></button>
                          <button className="btn-ghost px-2 py-1" title="Reset password" onClick={() => act(u, 'reset')}><KeyRound className="h-4 w-4" /></button>
                          {u.locked && <button className="btn-ghost px-2 py-1" title="Unlock" onClick={() => act(u, 'unlock')}><Lock className="h-4 w-4" /></button>}
                          <button className="btn-ghost px-2 py-1" title={u.isActive ? 'Deactivate' : 'Reactivate'} onClick={() => act(u, 'toggle')}>{u.isActive ? <UserX className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      </Card>
      {edit && (
        <UserModal
          user={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={(temp, email) => {
            setEdit(null);
            mutate();
            setNotice({ tone: 'success', text: temp ? <>User {email} created. Temporary password: <code className="rounded bg-white px-1.5 py-0.5 font-mono">{temp}</code>. Shown only once.</> : 'Roles updated.' });
          }}
        />
      )}
    </>
  );
}

function AssignmentRow({ a, roles, onChange, onRemove }: { a: RoleAssignment; roles: Role[]; onChange: (a: RoleAssignment) => void; onRemove: () => void }) {
  const { data: companies } = useCompanies();
  const { data: departments } = useDepartments(a.companyId || undefined);
  return (
    <div className="grid items-end gap-2 sm:grid-cols-[1.3fr_1fr_1.2fr_auto]">
      <Field label="Role"><Select value={a.roleCode} onChange={(v) => onChange({ ...a, roleCode: v })} placeholder="Select…" options={roles.map((r) => ({ value: r.code, label: r.name }))} /></Field>
      <Field label="Scope"><Select value={a.scope} onChange={(v) => onChange({ ...a, scope: v, companyId: null, departmentId: null })} options={SCOPES.map(([v, l]) => ({ value: v, label: l }))} /></Field>
      {a.scope === 'COMPANY' || a.scope === 'DEPARTMENT' ? (
        <div className="grid gap-2">
          <Field label="Company"><Select value={a.companyId ?? ''} onChange={(v) => onChange({ ...a, companyId: v, departmentId: null })} placeholder="Select…" options={(companies ?? []).map((c) => ({ value: c.id, label: c.name }))} /></Field>
          {a.scope === 'DEPARTMENT' && <Field label="Department"><Select value={a.departmentId ?? ''} onChange={(v) => onChange({ ...a, departmentId: v })} placeholder="Select…" options={(departments ?? []).map((d) => ({ value: d.id, label: d.name }))} /></Field>}
        </div>
      ) : <div />}
      <button type="button" className="btn-ghost mb-0.5 px-2" onClick={onRemove} aria-label="Remove role"><Trash2 className="h-4 w-4" /></button>
    </div>
  );
}

function UserModal({ user, onClose, onSaved }: { user: UserRow | null; onClose: () => void; onSaved: (temp: string | null, email: string) => void }) {
  const { data: roles } = useSWR<Role[]>('/roles', fetcher);
  const [email, setEmail] = useState(user?.email ?? '');
  const [name, setName] = useState(user?.displayName ?? '');
  const [employee, setEmployee] = useState({ id: user?.employeeId ?? '', label: user?.employeeNo ?? '' });
  const [list, setList] = useState<RoleAssignment[]>(user?.roles.map((r) => ({ roleCode: r.roleCode, scope: r.scope, companyId: r.companyId, departmentId: r.departmentId })) ?? [{ roleCode: 'EMPLOYEE', scope: 'SELF' }]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    const roles = list.filter((r) => r.roleCode).map((r) => ({ roleCode: r.roleCode, scope: r.scope, companyId: r.companyId || undefined, departmentId: r.departmentId || undefined }));
    try {
      if (user) {
        if (employee.id !== (user.employeeId ?? '') || name !== user.displayName) await apiFetch(`/users/${user.id}`, { method: 'PATCH', json: { displayName: name, employeeId: employee.id || null } });
        await apiFetch(`/users/${user.id}/roles`, { method: 'PUT', json: { roles } });
        onSaved(null, user.email);
      } else {
        const r = await apiFetch<{ temporaryPassword: string }>('/users', { method: 'POST', json: { email, displayName: name, employeeId: employee.id || undefined, roles } });
        onSaved(r.temporaryPassword, email);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open wide title={user ? `Edit ${user.email}` : 'New user'} onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || !name || (!user && !email)} onClick={save}>{busy && <Spinner />} Save</button></>}>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Email *"><input className="input" type="email" value={email} disabled={!!user} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Display name *"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Linked employee record" className="sm:col-span-2" hint="Needed for self-service and team scope"><EmployeePicker value={employee.id} valueLabel={employee.label} onChange={(id, label) => setEmployee({ id, label })} /></Field>
      </div>
      <h3 className="mb-2 mt-6 text-sm font-semibold">Roles</h3>
      <div className="space-y-3">
        {list.map((a, i) => <AssignmentRow key={i} a={a} roles={roles ?? []} onChange={(n) => setList(list.map((x, j) => (j === i ? n : x)))} onRemove={() => setList(list.filter((_, j) => j !== i))} />)}
        <button type="button" className="btn-secondary py-1.5" onClick={() => setList([...list, { roleCode: '', scope: 'COMPANY' }])}><Plus className="h-4 w-4" /> Add role</button>
      </div>
    </Modal>
  );
}

function Roles({ canManage }: { canManage: boolean }) {
  const { data: roles, mutate } = useSWR<Role[]>('/roles', fetcher);
  const { data: perms } = useSWR<Permission[]>('/permissions', fetcher);
  const [edit, setEdit] = useState<Role | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  if (!roles || !perms) return <Loading />;
  const modules = [...new Set(perms.map((p) => p.module))];

  async function save() {
    if (!edit) return;
    try {
      await apiFetch(`/roles/${edit.id}`, { method: 'PUT', json: { permissions: [...selected] } });
      setEdit(null);
      mutate();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save');
    }
  }

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {roles.map((r) => (
        <Card key={r.id} title={<span>{r.name} <span className="ml-1 text-xs font-normal text-slate-500">{r.userCount} user{r.userCount === 1 ? '' : 's'}</span></span>} actions={canManage && r.code !== 'SUPER_ADMIN' && <button className="btn-ghost px-2 py-1" onClick={() => { setError(null); setSelected(new Set(r.permissions)); setEdit(r); }} aria-label={`Edit ${r.name}`}><Pencil className="h-4 w-4" /></button>}>
          <p className="mb-3 text-sm text-slate-500">{r.description}</p>
          <div className="flex flex-wrap gap-1">{r.permissions.map((p) => <span key={p} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">{p}</span>)}</div>
        </Card>
      ))}
      <Modal open={!!edit} title={`Permissions: ${edit?.name ?? ''}`} onClose={() => setEdit(null)} wide footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></>}>
        {error && <div className="mb-4"><Alert>{error}</Alert></div>}
        <div className="space-y-4">
          {modules.map((m) => (
            <fieldset key={m}>
              <legend className="label">{m}</legend>
              <div className="grid gap-1 sm:grid-cols-2">
                {perms.filter((p) => p.module === m).map((p) => (
                  <label key={p.code} className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={selected.has(p.code)} onChange={(e) => { const n = new Set(selected); e.target.checked ? n.add(p.code) : n.delete(p.code); setSelected(n); }} />
                    <span>{p.description}<span className="block font-mono text-[11px] text-slate-400">{p.code}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      </Modal>
    </div>
  );
}
