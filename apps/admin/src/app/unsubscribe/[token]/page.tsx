'use client';
import { use, useEffect, useState } from 'react';
import { MailX } from 'lucide-react';
import { api, ApiFailure } from '@/lib/api';
import { Button, Card, Skeleton } from '@/components/ui';

type Look = { business: string; already: boolean };

/**
 * The page behind the unsubscribe link in an email. Public: no sign-in, and nothing about the lead is shown, only the business name.
 * Opening the page changes nothing (mail scanners open links); the person presses the button.
 */
export default function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [look, setLook] = useState<Look | null>(null); const [bad, setBad] = useState<string | null>(null);
  const [done, setDone] = useState(false); const [busy, setBusy] = useState(false); const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    api<Look>(`/unsubscribe/${encodeURIComponent(token)}`).then(setLook)
      .catch((e: ApiFailure) => setBad(e.status === 404 ? 'This link is not valid. It may have been copied wrongly.' : e.status === 503 ? 'Unsubscribing is not available right now. Please try again later.' : e.message));
  }, [token]);
  const go = async () => {
    setBusy(true); setFailed(null);
    try { await api(`/unsubscribe/${encodeURIComponent(token)}`, { method: 'POST' }); setDone(true); }
    catch (e) { setFailed((e as Error).message); }
    finally { setBusy(false); }
  };
  const already = look?.already || done;
  return <main className="flex min-h-screen items-center justify-center p-4">
    <Card className="w-full max-w-md p-6 text-center">
      <span className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-brand-soft text-brand"><MailX size={24} aria-hidden /></span>
      {bad ? <p role="alert" className="text-sm text-muted">{bad}</p>
        : !look ? <Skeleton className="mx-auto h-16 w-full" />
        : already ? <div role="status" className="space-y-2">
            <h1 className="text-lg font-semibold">You are unsubscribed</h1>
            <p className="text-sm text-muted">{look.business} will not send you any more emails. If you also want to stop WhatsApp messages, reply STOP to any of them.</p>
          </div>
        : <div className="space-y-4">
            <h1 className="text-lg font-semibold">Unsubscribe from emails?</h1>
            <p className="text-sm text-muted">You will stop getting emails from {look.business}. This does not affect anything else.</p>
            {failed && <p role="alert" className="text-sm text-hot">{failed}</p>}
            <Button variant="primary" className="w-full" onClick={go} disabled={busy}>{busy ? 'Working…' : 'Unsubscribe'}</Button>
          </div>}
    </Card>
  </main>;
}
