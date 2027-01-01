'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Send, Sparkles, X } from 'lucide-react';
import { api } from '@/lib/api';
import { parseAnswer, type Piece, type TaraCard, type TaraReply, type TaraStatus } from '@/lib/tara';
import { Button, Card, cx, ErrorNote, Skeleton } from './ui';

type Turn = { id: number; role: 'user' | 'assistant'; text: string; card?: TaraCard | null; note?: string; state?: 'waiting' | 'approved' | 'dismissed' | 'closed' };
const PLACEHOLDER = 'Ask about your leads, or say what you want noted…';

function Pieces({ pieces }: { pieces: Piece[] }) {
  return <>{pieces.map((p, i) => p.kind === 'bold' ? <strong key={i}>{p.text}</strong>
    : p.kind === 'link' ? <Link key={i} href={p.href} className="font-medium text-brand hover:underline">{p.text}</Link> : <span key={i}>{p.text}</span>)}</>;
}
function Answer({ text }: { text: string }) {
  return <div className="space-y-2">{parseAnswer(text).map((b, i) => b.kind === 'p' ? <p key={i}><Pieces pieces={b.pieces} /></p>
    : <ul key={i} className="list-disc space-y-1 pl-5">{b.items.map((it, j) => <li key={j}><Pieces pieces={it} /></li>)}</ul>)}</div>;
}

/** The card Tara made: nothing changes until the person taps Approve. It works once, for 10 minutes. */
function CardBox({ turn, onDone }: { turn: Turn; onDone: (state: Turn['state'], note: string) => void }) {
  const card = turn.card!; const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const answer = async (approve: boolean) => {
    setBusy(true); setErr(null);
    try { const r = await api<{ result: string; message: string }>(`/tara/actions/${card.id}/decision`, { method: 'POST', body: { approve } }); onDone(r.result === 'approved' ? 'approved' : r.result === 'dismissed' ? 'dismissed' : 'closed', r.message); }
    catch (e) { setErr(e instanceof Error ? e.message : 'Could not answer the card'); }
    finally { setBusy(false); }
  };
  return <div className="mt-3 rounded-xl border border-brand/40 bg-brand-soft p-3 text-sm" role="group" aria-label="Tara's suggestion">
    <p className="text-xs font-semibold uppercase tracking-wide text-brand">Waiting for your Approve</p>
    <p className="mt-1 whitespace-pre-wrap text-ink">{card.text}</p>
    {turn.state === 'waiting' ? <>
      {err && <p role="alert" className="mt-2 text-hot">{err}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" onClick={() => answer(true)} disabled={busy}><Check size={14} /> Approve</Button>
        <Button size="sm" onClick={() => answer(false)} disabled={busy}><X size={14} /> Dismiss</Button>
      </div>
      <p className="mt-2 text-xs text-muted">This works once, for 10 minutes. It is done with your own access, and shows in the lead&apos;s history as approved by you, via Tara.</p>
    </> : <p className={cx('mt-2 text-xs font-medium', turn.state === 'approved' ? 'text-good' : 'text-muted')} role="status">{turn.note}</p>}
    <p className="mt-2 text-xs"><Link href={`/leads/${card.leadId}`} className="text-brand hover:underline">Open {card.leadName}&apos;s lead</Link></p>
  </div>;
}

export function TaraScreen() {
  const [status, setStatus] = useState<TaraStatus | null>(null); const [error, setError] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]); const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [problem, setProblem] = useState<string | null>(null);
  const next = useRef(1); const end = useRef<HTMLDivElement>(null);
  useEffect(() => { api<TaraStatus>('/tara').then(setStatus).catch((e) => setError(e instanceof Error ? e.message : 'Could not load Tara')); }, []);
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'nearest' }); }, [turns, busy]);

  const send = useCallback(async (body: { ready: string } | { messages: { role: 'user' | 'assistant'; text: string }[] }, shown: string) => {
    setProblem(null); setBusy(true);
    // Older cards stop being answerable from here once a new question is asked (they still work on the server for their 10 minutes, but a fresh chat turn should not leave stale buttons).
    const mine: Turn = { id: next.current++, role: 'user', text: shown };
    setTurns((t) => [...t.map((x) => (x.state === 'waiting' ? { ...x, state: 'closed' as const, note: 'Replaced by a newer question. Ask Tara again if you still want it.' } : x)), mine]);
    try {
      const r = await api<TaraReply>('/tara/ask', { method: 'POST', body });
      setTurns((t) => [...t, { id: next.current++, role: 'assistant', text: r.text, card: r.card, state: r.card ? 'waiting' : undefined }]);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Something went wrong'); }
    finally { setBusy(false); }
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault(); const q = text.trim(); if (!q || busy) return; setText('');
    const history = turns.map((t) => ({ role: t.role, text: t.text }));
    void send({ messages: [...history, { role: 'user', text: q }] }, q);
  };

  if (error) return <div className="mx-auto max-w-2xl pt-6"><Card><ErrorNote message={error} /></Card></div>;
  if (!status) return <div className="mx-auto max-w-3xl space-y-3"><Skeleton className="h-10 w-48" /><Skeleton className="h-64 w-full" /></div>;
  return <div className="mx-auto flex max-w-3xl flex-col gap-4">
    <div>
      <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-semibold">Tara</h1><span className="rounded-full border border-dashed border-line-2 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted">Assistant</span></div>
      <p className="mt-1 text-sm text-muted">Ask about your leads. Tara sees totals and first names only, never phone numbers, emails, messages or notes. She can suggest a note, a to-do or a move to Qualified or Nurture, and nothing changes until you tap Approve. She cannot send anything.</p>
    </div>

    <div className="flex flex-wrap gap-2" aria-label="Ready-made questions">
      {status.ready.map((q) => <button key={q.key} type="button" disabled={busy} onClick={() => send({ ready: q.key }, q.label)}
        className="rounded-full border border-line bg-card px-3 py-1.5 text-sm text-ink transition hover:border-brand hover:text-brand disabled:opacity-50">{q.label}</button>)}
    </div>

    <Card className="flex min-h-[20rem] flex-col p-4">
      <div className="flex-1 space-y-3 overflow-y-auto" role="log" aria-live="polite" aria-label="Conversation with Tara">
        {turns.length === 0 && <div className="flex h-full min-h-[14rem] flex-col items-center justify-center gap-2 text-center text-sm text-muted">
          <Sparkles size={22} aria-hidden className="text-brand" />
          <p>Tap a ready-made question, or type your own.</p>
          {!status.aiAvailable && <p className="max-w-sm text-xs">Typed questions need the AI, which is not switched on yet. The ready-made questions work without it.</p>}
        </div>}
        {turns.map((t) => <div key={t.id} className={cx('flex', t.role === 'user' ? 'justify-end' : 'justify-start')}>
          <div className={cx('max-w-[92%] rounded-2xl px-4 py-2.5 text-sm', t.role === 'user' ? 'bg-brand text-white' : 'bg-sunken text-ink')}>
            {t.role === 'user' ? <p className="whitespace-pre-wrap">{t.text}</p> : <Answer text={t.text} />}
            {t.card && <CardBox turn={t} onDone={(state, note) => setTurns((all) => all.map((x) => (x.id === t.id ? { ...x, state, note } : x)))} />}
          </div>
        </div>)}
        {busy && <p className="text-sm text-muted" role="status">Tara is thinking…</p>}
        <div ref={end} />
      </div>
      {problem && <p role="alert" className="mt-3 text-sm text-hot">{problem}</p>}
      <form onSubmit={submit} className="mt-3 flex items-end gap-2">
        <label className="sr-only" htmlFor="tara-q">Your question</label>
        <textarea id="tara-q" rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} placeholder={PLACEHOLDER} disabled={!status.aiAvailable || busy}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
          className="min-h-[3rem] flex-1 resize-none rounded-xl border border-line bg-card px-3 py-2 text-sm text-ink outline-none focus:border-brand disabled:bg-sunken" />
        <Button type="submit" variant="primary" disabled={!status.aiAvailable || busy || !text.trim()}><Send size={16} /> Ask</Button>
      </form>
      <p className="mt-2 text-xs text-faint">The conversation stays in this tab only. Tara can be wrong: check names and numbers before you act.</p>
    </Card>
  </div>;
}
