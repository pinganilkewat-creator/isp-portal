import { STAFF_ROLE_LABELS, type StaffProfile } from '@isp/shared';
import { BrandMark, ThemeToggle, useAuth } from '@isp/ui';
import { LogOut, Menu, X } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';

/** Pages that use the whole area below the header (maps, the field app). */
const FULL_BLEED = ['/fiber-map'];
import { NAV, type NavItem } from '../nav';
import { userCan } from './ui';
import { AlertsBell } from '../pages/AlertsPage';

function NavGroup({ title, items, onNavigate, badges = {} }: { title?: string; items: NavItem[]; onNavigate(): void; badges?: Record<string, number> }) {
  if (!items.length) return null;
  return (
    <div className="space-y-1">
      {title && <p className="px-3 pb-1 pt-4 text-xs font-medium uppercase tracking-wide text-slate-400">{title}</p>}
      {items.map(({ to, label, icon: Icon, phase }) => (
        <NavLink
          key={to}
          to={to}
          end={to === '/'}
          title={label}
          onClick={onNavigate}
          className={({ isActive }) =>
            `flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors ${
              isActive
                ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`
          }
        >
          <Icon size={18} aria-hidden />
          <span className="flex-1">{label}</span>
          {badges[to] ? <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white" aria-label={`${badges[to]} waiting`}>{badges[to] > 99 ? '99+' : badges[to]}</span> : null}
          {phase && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              P{phase}
            </span>
          )}
        </NavLink>
      ))}
    </div>
  );
}

export function Layout() {
  const { pathname } = useLocation();
  const { user, signOut, api } = useAuth<StaffProfile>();
  // SMS prepared by the system and waiting for staff to press Send.
  const pending = useQuery({ queryKey: ['notify-status'], queryFn: () => api.get<{ pending: number }>('/notifications/status'), enabled: userCan(user, 'messages.send'), refetchInterval: 60_000 });
  const badges: Record<string, number> = { '/notifications': pending.data?.pending ?? 0 };
  const [open, setOpen] = useState(false);
  const allowed = NAV.filter((n) => !n.permission || userCan(user, n.permission));
  const close = () => setOpen(false);

  const sidebar = (
    <nav className="flex h-full flex-col gap-2 overflow-y-auto p-3" aria-label="Main">
      <div className="flex items-center gap-2 px-3 py-2">
        <BrandMark fallbackName="ISP Admin" fallbackIcon="/favicon.svg" />
      </div>
      <NavGroup badges={badges} items={allowed.filter((n) => n.group === 'main')} onNavigate={close} />
      <NavGroup badges={badges} title="Reports" items={allowed.filter((n) => n.group === 'reports')} onNavigate={close} />
      <NavGroup badges={badges} title="Network" items={allowed.filter((n) => n.group === 'network')} onNavigate={close} />
      <NavGroup badges={badges} title="Administration" items={allowed.filter((n) => n.group === 'admin')} onNavigate={close} />
    </nav>
  );

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[16rem_1fr]">
      <aside className="hidden border-r border-slate-200 bg-white lg:block dark:border-slate-800 dark:bg-slate-900">
        <div className="sticky top-0 h-screen">{sidebar}</div>
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={close} aria-hidden />
          <aside className="absolute inset-y-0 left-0 w-64 bg-white shadow-xl dark:bg-slate-900">
            <button
              type="button"
              onClick={close}
              aria-label="Close menu"
              className="absolute right-2 top-2 rounded-lg p-2 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X size={18} />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Open menu"
            className="rounded-lg p-2 hover:bg-slate-100 lg:hidden dark:hover:bg-slate-800"
          >
            <Menu size={18} />
          </button>
          <div className="flex-1" />
          <AlertsBell />
          <ThemeToggle />
          <div className="hidden text-right sm:block">
            <p className="text-sm font-medium leading-tight">{user?.name}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{user && (user.customRoleName ?? STAFF_ROLE_LABELS[user.role])}</p>
          </div>
          <button
            type="button"
            onClick={() => void signOut()}
            className="inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <LogOut size={16} aria-hidden />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </header>
        <main className={FULL_BLEED.some((r) => pathname.startsWith(r)) ? 'flex min-h-0 w-full flex-1 flex-col' : 'mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6'}>
          <TwoFactorBanner />
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/** Reminds staff that two-factor is (or will be) required for them. */
function TwoFactorBanner() {
  const { user } = useAuth<StaffProfile>();
  if (!user || user.totpEnabled || !user.twoFactorRequiredFrom) return null;
  const from = new Date(user.twoFactorRequiredFrom);
  const now = from <= new Date();
  return (
    <div className={`mb-4 rounded-lg border px-4 py-3 text-sm ${now ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300' : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'}`}>
      {now
        ? 'Two-factor authentication is required for your account. Set it up below to use the rest of the dashboard.'
        : `Two-factor authentication will be required for your account from ${from.toLocaleDateString()}. Set it up on My security before then.`}
    </div>
  );
}
