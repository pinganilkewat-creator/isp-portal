import type { CustomerProfile } from '@isp/shared';
import { Button, Card, useAuth } from '@isp/ui';
import { LogOut } from 'lucide-react';

export function AccountPage() {
  const { user, signOut } = useAuth<CustomerProfile>();
  const rows: [string, string | null | undefined][] = [
    ['Name', user?.fullName],
    ['Account number', user?.code],
    ['Username', user?.pppoeUsername],
    ['Phone', user?.phone],
    ['Email', user?.email],
  ];

  return (
    <>
      <h1 className="text-xl font-semibold">Account</h1>
      <Card>
        <dl className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
              <dt className="text-slate-500 dark:text-slate-400">{label}</dt>
              <dd className="text-right font-medium">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Button variant="secondary" className="w-full" onClick={() => void signOut()}>
        <LogOut size={16} aria-hidden />
        Sign out
      </Button>
    </>
  );
}
