import type { SessionResponse, StaffProfile } from '@isp/shared';
import { Alert, Button, Card, errorMessage, Field, Input, useAuth } from '@isp/ui';
import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '../components/PageHeader';

interface TotpSetup {
  otpauthUrl: string;
  qrDataUrl: string;
  secret: string;
}

function TwoFactorCard() {
  const { api, user, setUser } = useAuth<StaffProfile>();
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [code, setCode] = useState('');
  const [done, setDone] = useState<string | null>(null);

  const begin = useMutation({
    mutationFn: () => api.post<TotpSetup>('/auth/staff/2fa/setup'),
    onSuccess: (data) => {
      setDone(null);
      setSetup(data);
    },
  });
  const enable = useMutation({
    mutationFn: () => api.post<StaffProfile>('/auth/staff/2fa/enable', { code }),
    onSuccess: (profile) => {
      setUser(profile);
      setSetup(null);
      setCode('');
      setDone('Two-factor authentication is on. You will need a code each time you sign in.');
    },
  });
  const disable = useMutation({
    mutationFn: () => api.post<StaffProfile>('/auth/staff/2fa/disable', { code }),
    onSuccess: (profile) => {
      setUser(profile);
      setCode('');
      setDone('Two-factor authentication is off.');
    },
  });

  const error = begin.error ?? enable.error ?? disable.error;
  const codeValid = /^\d{6}$/.test(code);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!codeValid) return;
    if (user?.totpEnabled) disable.mutate();
    else enable.mutate();
  }

  return (
    <Card title="Two-factor authentication">
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Status: <strong className="text-slate-900 dark:text-slate-100">{user?.totpEnabled ? 'On' : 'Off'}</strong>. Use an
          authenticator app such as Google Authenticator, Microsoft Authenticator or Aegis.
        </p>
        {error && <Alert>{errorMessage(error)}</Alert>}
        {done && <Alert tone="success">{done}</Alert>}

        {!user?.totpEnabled && !setup && (
          <Button onClick={() => begin.mutate()} loading={begin.isPending}>
            Set up two-factor authentication
          </Button>
        )}

        {setup && (
          <div className="flex flex-col gap-4 sm:flex-row">
            <img src={setup.qrDataUrl} alt="QR code for your authenticator app" className="h-44 w-44 rounded-lg bg-white p-2" />
            <div className="space-y-2 text-sm">
              <p>1. Scan this QR code with your authenticator app.</p>
              <p>
                Can't scan it? Enter this key instead:
                <code className="mt-1 block break-all rounded bg-slate-100 px-2 py-1 font-mono text-xs dark:bg-slate-800">
                  {setup.secret}
                </code>
              </p>
              <p>2. Enter the 6-digit code the app shows.</p>
            </div>
          </div>
        )}

        {(setup || user?.totpEnabled) && (
          <form onSubmit={submit} className="flex max-w-sm items-end gap-2">
            <div className="flex-1">
              <Field label={user?.totpEnabled ? 'Code to turn it off' : 'Code from your app'} htmlFor="totp">
                <Input
                  id="totp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="123456"
                />
              </Field>
            </div>
            <Button
              type="submit"
              variant={user?.totpEnabled ? 'danger' : 'primary'}
              disabled={!codeValid}
              loading={enable.isPending || disable.isPending}
            >
              {user?.totpEnabled ? 'Turn off' : 'Turn on'}
            </Button>
          </form>
        )}
      </div>
    </Card>
  );
}

function PasswordCard() {
  const { api, signIn } = useAuth<StaffProfile>();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [localError, setLocalError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const change = useMutation({
    mutationFn: () =>
      api.post<SessionResponse<StaffProfile>>('/auth/staff/password', {
        currentPassword: form.currentPassword,
        newPassword: form.newPassword,
      }),
    onSuccess: (session) => {
      signIn(session);
      setForm({ currentPassword: '', newPassword: '', confirm: '' });
      setSaved(true);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    setLocalError(null);
    if (form.newPassword.length < 10) return setLocalError('Use at least 10 characters for the new password');
    if (form.newPassword !== form.confirm) return setLocalError("The new passwords don't match");
    change.mutate();
  }

  return (
    <Card title="Password">
      <form onSubmit={submit} className="max-w-sm space-y-4">
        {(localError || change.error) && <Alert>{localError ?? errorMessage(change.error)}</Alert>}
        {saved && <Alert tone="success">Password changed. Your other devices were signed out.</Alert>}
        <Field label="Current password" htmlFor="cur">
          <Input
            id="cur"
            type="password"
            autoComplete="current-password"
            value={form.currentPassword}
            onChange={(e) => setForm({ ...form, currentPassword: e.target.value })}
          />
        </Field>
        <Field label="New password" htmlFor="new" hint="At least 10 characters">
          <Input
            id="new"
            type="password"
            autoComplete="new-password"
            value={form.newPassword}
            onChange={(e) => setForm({ ...form, newPassword: e.target.value })}
          />
        </Field>
        <Field label="Confirm new password" htmlFor="confirm">
          <Input
            id="confirm"
            type="password"
            autoComplete="new-password"
            value={form.confirm}
            onChange={(e) => setForm({ ...form, confirm: e.target.value })}
          />
        </Field>
        <Button type="submit" loading={change.isPending} disabled={!form.currentPassword || !form.newPassword}>
          Change password
        </Button>
      </form>
    </Card>
  );
}

export function SecurityPage() {
  return (
    <>
      <PageHeader title="My security" description="Protect your staff account" />
      <div className="space-y-6">
        <TwoFactorCard />
        <PasswordCard />
      </div>
    </>
  );
}
