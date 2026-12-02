import type { CustomerMessageDto } from '@isp/shared';
import { Alert, Button, errorMessage, useAuth } from '@isp/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone, MessageSquareText } from 'lucide-react';

export interface PortalMessages {
  unread: number;
  banners: { id: string; title: string; body: string }[];
  items: CustomerMessageDto[];
}

export function usePortalMessages() {
  const { api } = useAuth();
  return useQuery({ queryKey: ['portal-messages'], queryFn: () => api.get<PortalMessages>('/portal/messages'), refetchInterval: 120_000 });
}

/** Announcement banners for the home page. */
export function AnnouncementBanners() {
  const m = usePortalMessages();
  if (!m.data?.banners.length) return null;
  return (
    <div className="space-y-2">
      {m.data.banners.map((b) => (
        <div key={b.id} role="status" className="flex gap-3 rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-sm dark:border-indigo-900 dark:bg-indigo-950/40">
          <Megaphone size={18} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-300" aria-hidden />
          <div>
            <p className="font-medium text-indigo-900 dark:text-indigo-100">{b.title}</p>
            <p className="mt-0.5 whitespace-pre-line text-indigo-800 dark:text-indigo-200">{b.body}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function MessagesPage() {
  const { api } = useAuth();
  const qc = useQueryClient();
  const m = usePortalMessages();
  const read = useMutation({ mutationFn: (id: string) => api.post(`/portal/messages/${id}/read`), onSuccess: () => qc.invalidateQueries({ queryKey: ['portal-messages'] }) });
  if (m.isLoading) return <p className="text-sm text-slate-500">Loading…</p>;
  if (m.isError || !m.data) return <Alert>{errorMessage(m.error)}</Alert>;
  const items = m.data.items;
  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Messages</h1>
        {m.data.unread > 0 && <Button size="sm" variant="secondary" loading={read.isPending} onClick={() => read.mutate('all')}>Mark all read</Button>}
      </div>
      {items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          <MessageSquareText size={24} aria-hidden />
          Messages from your internet provider appear here.
        </div>
      ) : (
        <ul className="space-y-2">
          {items.map((x) => {
            const unread = x.kind !== 'ANNOUNCEMENT' && !x.readAt;
            return (
              <li key={x.id}>
                <button
                  type="button"
                  onClick={() => unread && read.mutate(x.id)}
                  className={`block w-full rounded-xl border p-3 text-left text-sm ${unread ? 'border-indigo-300 bg-indigo-50/60 dark:border-indigo-800 dark:bg-indigo-950/30' : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'}`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium">
                      {unread && <span className="h-2 w-2 rounded-full bg-indigo-600" aria-label="Unread" />}
                      {x.kind === 'ANNOUNCEMENT' && <Megaphone size={14} className="text-indigo-600" aria-hidden />}
                      {x.title}
                    </span>
                    <span className="shrink-0 text-xs text-slate-500">{when(x.createdAt)}</span>
                  </span>
                  <span className="mt-1 block whitespace-pre-line text-slate-700 dark:text-slate-300">{x.body}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
