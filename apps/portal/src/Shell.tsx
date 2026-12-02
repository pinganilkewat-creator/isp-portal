import { BrandMark, ThemeToggle } from '@isp/ui';
import { House, LifeBuoy, MessageSquareText, UserRound, Wifi } from 'lucide-react';
import { usePortalMessages } from './pages/MessagesPage';
import { NavLink, Outlet } from 'react-router';

const TABS = [
  { to: '/', label: 'Home', icon: House },
  { to: '/wifi', label: 'Wi-Fi', icon: Wifi },
  { to: '/messages', label: 'Messages', icon: MessageSquareText },
  { to: '/support', label: 'Support', icon: LifeBuoy },
  { to: '/account', label: 'Account', icon: UserRound },
];

/** Mobile-first shell: top bar plus a bottom tab bar, centred column on larger screens. */
export function Shell() {
  const messages = usePortalMessages();
  const unread = messages.data?.unread ?? 0;
  return (
    <div className="mx-auto flex min-h-screen max-w-lg flex-col">
      <header className="sticky print:hidden top-0 z-20 flex h-14 items-center gap-2 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-900/90">
        <span className="flex flex-1 items-center gap-2"><BrandMark fallbackName="My Internet" fallbackIcon="/icon.svg" /></span>
        <ThemeToggle />
      </header>

      <main className="flex-1 space-y-4 p-4 pb-24">
        <Outlet />
      </main>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-20 print:hidden border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="mx-auto grid max-w-lg grid-cols-5">
          {TABS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex flex-col items-center gap-1 py-2.5 text-xs ${
                  isActive ? 'font-medium text-indigo-600 dark:text-indigo-400' : 'text-slate-500 dark:text-slate-400'
                }`
              }
            >
              <span className="relative">
                <Icon size={20} aria-hidden />
                {to === '/messages' && unread > 0 && (
                  <span className="absolute -right-2 -top-1.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white" aria-label={`${unread} unread`}>{unread > 9 ? '9+' : unread}</span>
                )}
              </span>
              {label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}
