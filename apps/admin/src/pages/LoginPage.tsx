import { isMfaChallenge, type SessionResponse, type StaffLoginResponse, type StaffProfile } from '@isp/shared';
import { Alert, Button, errorMessage, Field, Input, SignInFrame, ThemeToggle, useAuth } from '@isp/ui';
import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';

export function LoginPage() {
  const { api, signIn } = useAuth<StaffProfile>();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function finish(session: SessionResponse<StaffProfile>) {
    signIn(session);
    navigate(from === '/login' ? '/' : from, { replace: true });
  }

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<StaffLoginResponse>('/auth/staff/login', { email, password });
      if (isMfaChallenge(res)) setChallenge(res.challengeToken);
      else finish(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your authenticator app');
      return;
    }
    setBusy(true);
    try {
      finish(await api.post<SessionResponse<StaffProfile>>('/auth/staff/2fa/verify', { challengeToken: challenge, code }));
    } catch (err) {
      setError(errorMessage(err));
      if (/expired|again/i.test(errorMessage(err))) setChallenge(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SignInFrame defaultTitle="ISP Billing & Network Management" defaultSubtitle="Staff sign in" icon="/favicon.svg" toggle={<ThemeToggle />}>

        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          {!challenge ? (
            <form onSubmit={submitPassword} className="space-y-4" noValidate>
              {error && <Alert>{error}</Alert>}
              <Field label="Email" htmlFor="email">
                <Input
                  id="email"
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@yourisp.com"
                />
              </Field>
              <Field label="Password" htmlFor="password">
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              <Button type="submit" loading={busy} className="w-full" disabled={!email || !password}>
                Sign in
              </Button>
            </form>
          ) : (
            <form onSubmit={submitCode} className="space-y-4" noValidate>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Open your authenticator app and enter the 6-digit code for ISP Portal.
              </p>
              {error && <Alert>{error}</Alert>}
              <Field label="Authentication code" htmlFor="code">
                <Input
                  id="code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                  className="text-center text-lg tracking-[0.4em]"
                />
              </Field>
              <Button type="submit" loading={busy} className="w-full">
                Verify
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                onClick={() => {
                  setChallenge(null);
                  setCode('');
                  setError(null);
                }}
              >
                Back
              </Button>
            </form>
          )}
        </div>
    </SignInFrame>
  );
}
