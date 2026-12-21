'use client';
import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { Alert, Spinner } from '@/components/ui';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ mustChangePassword: boolean }>('/auth/login', { method: 'POST', json: { email, password } });
      const next = params.get('next');
      router.replace(r.mustChangePassword ? '/change-password' : next && next.startsWith('/') && !next.startsWith('//') ? next : '/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server');
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <label className="block">
        <span className="label">Email</span>
        <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
      </label>
      <label className="block">
        <span className="label">Password</span>
        <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <button className="btn-primary w-full py-2.5" disabled={busy}>
        {busy && <Spinner />} Sign in
      </button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="flex min-h-screen">
      <div className="hidden w-1/2 flex-col justify-between bg-navy-800 p-12 text-white lg:flex">
        <div className="text-sm font-semibold tracking-wide text-navy-200">GROUP HRIS</div>
        <div>
          <h1 className="text-4xl font-semibold leading-tight text-white">Human Resource Management</h1>
          <p className="mt-4 max-w-md text-navy-200">One employee master file and hire-to-retire workflow for ADAMCO, Ada Finco, ALSI and ADATECH.</p>
        </div>
        <p className="text-xs text-navy-300">Authorized personnel only. Access is logged. Personal data is protected under the Data Privacy Act of 2012.</p>
      </div>
      <div className="flex w-full items-center justify-center p-6 lg:w-1/2">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2 text-navy-700">
            <ShieldCheck className="h-6 w-6" aria-hidden />
            <span className="text-lg font-semibold">Sign in</span>
          </div>
          <Suspense>
            <LoginForm />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
