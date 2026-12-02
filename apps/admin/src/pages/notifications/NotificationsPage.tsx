import { useQuery } from '@tanstack/react-query';
import { Bot, Inbox, Megaphone, MessageSquareText, Send, Settings2 } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { useStaff } from '../../components/ui';
import { GatewaysTab } from './GatewaysTab';
import { AnnouncementsTab, MessagesTab } from './MessagesTab';
import { TelegramTab } from './TelegramTab';
import { TemplatesTab } from './TemplatesTab';
import { ToSendTab } from './ToSendTab';

const TABS = [
  ['tosend', 'To send', Send, 'messages.send'],
  ['messages', 'Messages', Inbox, 'messages.send'],
  ['gateways', 'Gateway settings', Settings2, 'settings.manage'],
  ['templates', 'SMS templates & automation', MessageSquareText, 'settings.manage'],
  ['telegram', 'Telegram bots', Bot, 'settings.manage'],
  ['announcements', 'Announcements', Megaphone, 'messages.send'],
] as const;

export function NotificationsPage() {
  const { can, api } = useStaff();
  const status = useQuery({ queryKey: ['notify-status'], queryFn: () => api.get<{ pending: number }>('/notifications/status'), enabled: can('messages.send'), refetchInterval: 30_000 });
  const pending = status.data?.pending ?? 0;
  const [params, setParams] = useSearchParams();
  const visible = TABS.filter(([, , , p]) => can(p));
  const tab = visible.find(([k]) => k === params.get('tab'))?.[0] ?? visible[0]?.[0];
  return (
    <>
      <PageHeader title="Notifications" description="SMS, e-mail, Telegram and in-app messages to customers and staff" />
      <div className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200 dark:border-slate-800" role="tablist" aria-label="Notifications">
        {visible.map(([k, label, Icon]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setParams({ tab: k }, { replace: true })} className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm ${tab === k ? 'border-indigo-600 font-medium text-indigo-700 dark:text-indigo-300' : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'}`}>
            <Icon size={15} aria-hidden /> {label}
            {k === 'tosend' && pending > 0 && <span className="rounded-full bg-red-600 px-1.5 text-[11px] font-semibold text-white">{pending}</span>}
          </button>
        ))}
      </div>
      {tab === 'tosend' && <ToSendTab />}
      {tab === 'messages' && <MessagesTab />}
      {tab === 'gateways' && <GatewaysTab />}
      {tab === 'templates' && <TemplatesTab />}
      {tab === 'telegram' && <TelegramTab />}
      {tab === 'announcements' && <AnnouncementsTab />}
    </>
  );
}
