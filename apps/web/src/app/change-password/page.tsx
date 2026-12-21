'use client';
import { useEffect, useState } from 'react';
import { Check, X } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { Alert, Spinner } from '@/components/ui';

const RULES: [string, (p: string) => boolean][] = [
  ['At least 12 characters', (p) => p.length >= 12],
  ['An uppercase and a lowercase letter', (p) => /[a-z]/.test(p) && /[A-Z]/.test(p)],
  ['A number', (p) => /\d/.test(p)],
  ['A symbol', (p) => /[^A-Za-z0-9]/.test(p)],
];

export default function ChangePasswordPage() {
  const { me } = useMe();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setError(null), [current, next, confirm]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (next !== confirm) return setError('The new passwords do not match');
    setBusy(true);
    try {
      await apiFetch('/auth/change-password', { method: 'POST', json: { currentPassword: current, newPassword: next } });
      // Full reload so cached account data (mustChangePassword) is fetched fresh.
      window.location.replace('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change the password');
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <form onSubmit={submit} className="card w-full max-w-md space-y-4 p-6">
        <div>
          <h1 className="text-xl font-semibold">Set a new password</h1>
          <p className="mt-1 text-sm text-slate-500">{me?.mustChangePassword ? 'Your temporary password must be changed before you continue.' : 'Choose a password you have not used recently.'}</p>
        </div>
        {error && <Alert>{error}</Alert>}
        <label className="block">
          <span className="label">Current password</span>
          <input className="input" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label className="block">
          <span className="label">New password</span>
          <input className="input" type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <ul className="space-y-1 text-sm">
          {RULES.map(([label, ok]) => (
            <li key={label} className={ok(next) ? 'flex items-center gap-1.5 text-sage-700' : 'flex items-center gap-1.5 text-slate-500'}>
              {ok(next) ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />} {label}
            </li>
          ))}
        </ul>
        <label className="block">
          <span className="label">Confirm new password</span>
          <input className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <button className="btn-primary w-full" disabled={busy || !RULES.every(([, ok]) => ok(next))}>
          {busy && <Spinner />} Change password
        </button>
      </form>
    </main>
  );
}
