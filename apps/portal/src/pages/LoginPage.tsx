import type { CustomerProfile, SessionResponse } from '@isp/shared';
import { Alert, Button, errorMessage, Field, Input, SignInFrame, ThemeToggle, useAuth } from '@isp/ui';
import { useState, type FormEvent } from 'react';

export function LoginPage() {
  const { api, signIn } = useAuth<CustomerProfile>();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'login' | 'code'>('login');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError('Enter your username and password');
      return;
    }
    setBusy(true);
    try {
      signIn(await api.post<SessionResponse<CustomerProfile>>('/auth/customer/login', { username, password }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SignInFrame defaultTitle="My Internet" defaultSubtitle="Sign in to manage your connection" icon="/icon.svg" toggle={<ThemeToggle />}>
        {mode === 'code' ? (
          <SetPasswordWithCode initialUsername={username} onBack={() => setMode('login')} />
        ) : (
        <form
          onSubmit={submit}
          noValidate
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          {error && <Alert>{error}</Alert>}
          <Field label="Username" htmlFor="username" hint="Your internet (PPPoE) username, printed on your installation sheet">
            <Input
              id="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
          <Field label="Portal password" htmlFor="password">
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          <Button type="submit" loading={busy} className="w-full">
            Sign in
          </Button>
          <p className="text-center text-sm">
            <button type="button" className="font-medium text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => { setError(null); setMode('code'); }}>
              First time, or forgot your password? Get a code by SMS
            </button>
          </p>
        </form>
        )}
    </SignInFrame>
  );
}

/** Texts a code to the phone on the account, then lets the customer choose a password and signs them in. */
function SetPasswordWithCode({ initialUsername, onBack }: { initialUsername: string; onBack(): void }) {
  const { api, signIn } = useAuth<CustomerProfile>();
  const [username, setUsername] = useState(initialUsername);
  const [sent, setSent] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function requestCode(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!username.trim()) return setError('Enter your username');
    setBusy(true);
    try {
      setSent((await api.post<{ message: string }>('/auth/customer/code', { username: username.trim() })).message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function setNew(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(code.trim())) return setError('Enter the 6-digit code from the SMS');
    if (password.length < 8) return setError('Use at least 8 characters for your password');
    setBusy(true);
    try {
      signIn(await api.post<SessionResponse<CustomerProfile>>('/auth/customer/set-password', { username: username.trim(), code: code.trim(), password }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={sent ? setNew : requestCode} noValidate className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <p className="font-medium">Set your password</p>
      {error && <Alert>{error}</Alert>}
      {sent && <Alert tone="info">{sent}</Alert>}
      <Field label="Username" htmlFor="c-username" hint="Your internet (PPPoE) username">
        <Input id="c-username" autoComplete="username" autoCapitalize="none" spellCheck={false} disabled={Boolean(sent)} value={username} onChange={(e) => setUsername(e.target.value)} />
      </Field>
      {sent && (
        <>
          <Field label="Code from the SMS" htmlFor="c-code">
            <Input id="c-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Field label="New password" htmlFor="c-new" hint="At least 8 characters">
            <Input id="c-new" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        </>
      )}
      <Button type="submit" loading={busy} className="w-full">{sent ? 'Set password and sign in' : 'Text me a code'}</Button>
      <div className="flex justify-between text-sm">
        <button type="button" className="text-slate-500 hover:underline" onClick={onBack}>Back to sign in</button>
        {sent && <button type="button" className="text-indigo-600 hover:underline dark:text-indigo-400" onClick={() => { setSent(null); setCode(''); }}>Send a new code</button>}
      </div>
    </form>
  );
}
