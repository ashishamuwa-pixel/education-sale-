'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Bell, CheckCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { NOTIFICATION_LABEL } from '@/lib/home';
import { badgeCount } from '@/lib/ui-helpers';
import type { HomeData, HomeNotification } from '@/lib/types';
import { Popover } from './popover';
import { Button, EmptyState, Skeleton } from './ui';

const POLL_MS = 60_000;

/** The bell in the top bar. It shows the same unread notifications as "Needs you now" on Home, read from the same place, and marks them read the same way. */
export function NotificationCentre() {
  const router = useRouter();
  const [data, setData] = useState<HomeData['notifications'] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const seq = useRef(0);

  const load = useCallback(() => {
    const id = ++seq.current;
    api<HomeData>('/home').then((d) => { if (id === seq.current) { setData(d.notifications); setFailed(false); setNow(Date.now()); } })
      .catch(() => { if (id === seq.current) setFailed(true); });
  }, []);
  useEffect(() => {
    load();
    const tick = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    const back = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(tick); document.removeEventListener('visibilitychange', back); };
  }, [load]);

  const markRead = async (ids?: string[]) => {
    setBusy(true);
    try { await api('/notifications/read', { method: 'POST', body: ids ? { ids } : {} }); load(); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const openItem = async (n: HomeNotification, close: () => void) => {
    if (!n.leadId || !n.leadVisible) return;
    try { await api('/notifications/read', { method: 'POST', body: { ids: [n.id] } }); } catch { /* opening the lead matters more than the mark */ }
    close(); router.push(`/leads/${n.leadId}`);
  };

  const unread = data?.unread ?? 0;
  return <Popover label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'} width="w-[26rem]" onOpenChange={(o) => { if (o) load(); }}
    button={<><Bell size={18} aria-hidden />{unread > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-hot px-1 text-[10px] font-semibold leading-none text-on-brand ring-2 ring-card">{badgeCount(unread)}</span>}</>}>
    {(close) => <div>
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <p className="flex-1 text-sm font-semibold">Notifications</p>
        {unread > 0 && <Button size="sm" variant="ghost" disabled={busy} onClick={() => markRead()}><CheckCheck size={14} aria-hidden /> Mark all as read</Button>}
      </div>
      <div className="max-h-[min(26rem,60vh)] overflow-y-auto">
        {!data && !failed && <div className="space-y-3 p-4">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>}
        {failed && <p role="alert" className="px-4 py-3 text-sm text-hot">Notifications could not load. <button type="button" className="font-medium underline" onClick={load}>Try again</button></p>}
        {data && data.items.length === 0 && <EmptyState icon={<Bell size={20} />} title="You are all caught up">Hot leads, replies and bookings that need you will show up here.</EmptyState>}
        {data && data.items.length > 0 && <ul className="divide-y divide-line" aria-label="Unread notifications">{data.items.map((x) => {
          const go = !!(x.leadId && x.leadVisible);
          return <li key={x.id} className="flex items-start gap-3 px-4 py-3">
            <span className="mt-1.5 size-2 shrink-0 rounded-full bg-brand" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="eyebrow !text-brand">{NOTIFICATION_LABEL[x.kind] ?? x.kind}</p>
              {go ? <button type="button" onClick={() => openItem(x, close)} className="block max-w-full truncate text-left text-sm font-medium hover:text-brand">{x.title}</button>
                : <p className="truncate text-sm font-medium">{x.title}</p>}
              {x.body && <p className="line-clamp-2 text-xs text-muted">{x.body}</p>}
              <p className="mt-0.5 text-xs text-faint">{ago(x.createdAt, now)}</p>
            </div>
            {!go && <Button size="sm" variant="ghost" disabled={busy} onClick={() => markRead([x.id])} aria-label={`Mark "${x.title}" as read`}>Mark read</Button>}
          </li>; })}</ul>}
      </div>
      {data && data.unread > data.items.length && <p className="border-t border-line px-4 py-2 text-xs text-muted">Showing {data.items.length} of {data.unread} unread</p>}
    </div>}
  </Popover>;
}
