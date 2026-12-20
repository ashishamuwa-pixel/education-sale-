'use client';
import { useCallback, useEffect, useState } from 'react';
import { Check, ChevronDown, Copy, FileSpreadsheet, Globe, MapPin, Megaphone, MessageCircle, Plug, Plus, type LucideIcon } from 'lucide-react';
import { SOURCES } from '@crm/shared/domain';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import type { SourceItem, SourceKind, SourceSecret } from '@/lib/types';
import { AddSourceModal, EditSourceModal, ImportModal, SecretModal, SourceConfirmModal } from './source-dialogs';
import { useMe } from './shell';
import { Button, Card, EmptyState, ErrorNote, SampleBadge, Skeleton, cx } from './ui';

const ICON: Record<SourceKind, LucideIcon> = { meta_lead_ads: Megaphone, website_form: Globe, whatsapp_click_to_chat: MessageCircle, google_business_profile: MapPin, csv_import: FileSpreadsheet };
const kindLabel = (k: string) => SOURCES.find((s) => s.id === k)?.label ?? k;

const FIELDS_NOTE = 'name, phone (needed), email, course, language, message';
const HOW: Record<SourceKind, string> = {
  meta_lead_ads: 'Have a lead-forwarding tool (Zapier, Make) or your developer send each new Meta lead to the address below, as JSON, with the secret. Meta does not post to this address on its own. This has not been tried against a real Meta account yet.',
  website_form: 'Have your form\'s server side (or its developer) post each submission to the address below as JSON, with the secret. Never put the secret in code that runs in the visitor\'s browser: anyone could read it there.',
  whatsapp_click_to_chat: 'Have your WhatsApp provider, or a tool that forwards click-to-chat messages, post the sender\'s number to the address below with the secret. A number alone is enough. This has not been tried against a real WhatsApp account yet.',
  google_business_profile: 'Have a tool or a small script forward each Google Business Profile enquiry (a message or a call request) to the address below with the secret. This has not been tried against a real Google account yet.',
  csv_import: 'This source has no address. Use "Import a CSV file" at the top of this page: one row per person, with headings in the first row.',
};

type Dialog = null
  | { t: 'add' } | { t: 'edit'; s: SourceItem } | { t: 'confirm'; action: 'rotate' | 'off'; s: SourceItem } | { t: 'import' }
  | { t: 'secret'; title: string; label: string; address: string | null; secret: string };

export function SourcesScreen() {
  const me = useMe();
  const isAdmin = me.role === 'admin';
  const canSee = me.role !== 'counsellor';
  const [list, setList] = useState<SourceItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  const load = useCallback(() => { api<SourceItem[]>('/sources').then((d) => { setList(d); setError(null); }).catch((e) => setError(e.message)); }, []);
  useEffect(() => { if (canSee) load(); }, [canSee, load]);

  if (!canSee) return <div className="mx-auto max-w-[1100px]"><h1 className="mb-5 text-2xl font-semibold">Lead sources</h1>
    <Card><EmptyState icon={<Plug size={22} />} title="For managers and admins">Lead sources hold the private addresses and secrets that bring leads in, so only managers and admins can open this page.</EmptyState></Card></div>;

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const turnOn = async (s: SourceItem) => { await api(`/sources/${s.id}/active`, { method: 'POST', body: { active: true } }).catch(() => undefined); load(); };
  const showSecret = (title: string, label: string, made: SourceSecret) => { setDialog({ t: 'secret', title, label, address: made.address ?? null, secret: made.secret }); load(); };

  return <div className="mx-auto max-w-[1100px]">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Lead sources</h1>
        <p className="text-sm text-muted">Where leads come from. Numbers are totals for the last 30 days.{isAdmin ? '' : ' Only an admin can add or change a source.'}</p></div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setDialog({ t: 'import' })}><FileSpreadsheet size={16} aria-hidden /> Import a CSV file</Button>
        {isAdmin && <Button variant="primary" onClick={() => setDialog({ t: 'add' })}><Plus size={16} aria-hidden /> Add a source</Button>}
      </div>
    </div>

    {error ? <ErrorNote message={error} onRetry={load} />
      : !list ? <div className="space-y-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-36" />)}</div>
      : list.length === 0 ? <Card><EmptyState icon={<Plug size={22} />} title="No lead sources yet" action={isAdmin ? <Button variant="primary" onClick={() => setDialog({ t: 'add' })}>Add a source</Button> : undefined}>
          Add one for each place leads arrive from: a website form, Meta ads, WhatsApp, Google, or a CSV file.</EmptyState></Card>
      : <ul className="space-y-3">{list.map((s) => <li key={s.id}>
          <SourceCard s={s} isAdmin={isAdmin} open={open.has(s.id)} onToggle={() => toggle(s.id)}
            onEdit={() => setDialog({ t: 'edit', s })} onRotate={() => setDialog({ t: 'confirm', action: 'rotate', s })}
            onOff={() => setDialog({ t: 'confirm', action: 'off', s })} onOn={() => turnOn(s)} onImport={() => setDialog({ t: 'import' })} />
        </li>)}</ul>}

    {dialog?.t === 'add' && <AddSourceModal onClose={() => setDialog(null)} onDone={(m) => showSecret('Source added', `${m.label} (${kindLabel(m.kind)})`, m)} />}
    {dialog?.t === 'edit' && <EditSourceModal source={dialog.s} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />}
    {dialog?.t === 'confirm' && <SourceConfirmModal action={dialog.action} source={dialog.s} onClose={() => setDialog(null)}
      onDone={(secret) => { const s = dialog.s; if (secret) showSecret('New secret', s.label, { ...secret, address: s.address }); else { setDialog(null); load(); } }} />}
    {dialog?.t === 'import' && <ImportModal sources={list ?? []} onClose={() => setDialog(null)} onDone={load} onAdd={isAdmin ? () => setDialog({ t: 'add' }) : undefined} />}
    {dialog?.t === 'secret' && <SecretModal title={dialog.title} label={dialog.label} address={dialog.address} secret={dialog.secret} onClose={() => setDialog(null)} />}
  </div>;
}

function SourceCard({ s, isAdmin, open, onToggle, onEdit, onRotate, onOff, onOn, onImport }: {
  s: SourceItem; isAdmin: boolean; open: boolean; onToggle: () => void; onEdit: () => void; onRotate: () => void; onOff: () => void; onOn: () => void; onImport: () => void;
}) {
  const Icon = ICON[s.kind];
  const a = s.arrivals30d;
  const [copied, setCopied] = useState(false);
  const copyAddress = async () => { if (!s.address) return; try { await navigator.clipboard.writeText(s.address); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the address is shown, so it can be copied by hand */ } };
  const panel = `how-${s.id}`;
  return <Card className={cx('overflow-hidden', !s.active && 'bg-slate-50/60')}>
    <div className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className={cx('mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl', s.active ? 'bg-brand-soft text-brand' : 'bg-slate-200 text-muted')}><Icon size={20} aria-hidden /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">{s.label}</h2>
              {s.isSample && <SampleBadge label="Sample" />}
              {!s.active && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-muted">Off</span>}
            </div>
            <p className="mt-0.5 text-xs text-muted">{kindLabel(s.kind)} · {s.courseName ? <>Default course: {s.courseName}</> : 'No default course'}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {s.kind === 'csv_import' && s.active && <Button size="sm" onClick={onImport}>Import a CSV file</Button>}
          {isAdmin && <>
            <Button size="sm" onClick={onEdit}>Edit</Button>
            {s.kind !== 'csv_import' && <Button size="sm" onClick={onRotate}>New secret</Button>}
            {s.active ? <Button size="sm" onClick={onOff}>Turn off</Button> : <Button size="sm" onClick={onOn}>Turn on</Button>}
          </>}
        </div>
      </div>

      <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <div className="flex gap-1.5"><dt className="text-muted">Leads</dt><dd className="font-semibold tabular-nums">{s.leads30d}</dd></div>
        <div className="flex gap-1.5"><dt className="text-muted">Qualified or better</dt><dd className="font-semibold tabular-nums">{s.qualifiedPct}%</dd></div>
        <div className="flex gap-1.5"><dt className="text-muted">Last lead</dt><dd className="font-semibold">{s.lastLead ? ago(s.lastLead) : 'None yet'}</dd></div>
      </dl>
      <p className="mt-1.5 text-xs text-muted" aria-label="How arrivals ended">
        Arrivals: {a.created} new · {a.duplicate} already known · {a.invalid} without a usable phone · <span title="Posted with a wrong secret">{a.refused} refused</span></p>

      {s.address && <div className="mt-3 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs text-ink" title={s.address}>{s.address}</code>
        <Button size="sm" onClick={copyAddress} aria-label={`Copy the address of ${s.label}`}>{copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}</Button>
      </div>}
    </div>
    <button onClick={onToggle} aria-expanded={open} aria-controls={panel}
      className="flex w-full items-center justify-between border-t border-line px-4 py-2.5 text-sm font-medium text-muted hover:bg-brand-soft/40 sm:px-5">
      <span>How to connect</span><ChevronDown size={16} className={cx('transition', open && 'rotate-180')} aria-hidden />
    </button>
    {open && <div id={panel} className="space-y-2 border-t border-line bg-white px-4 py-3 text-sm text-muted sm:px-5">
      <p>{HOW[s.kind]}</p>
      {s.kind !== 'csv_import' && <>
        <p>Send a POST with <code>Authorization: Bearer &lt;secret&gt;</code> and a JSON body using these fields: {FIELDS_NOTE}.</p>
        <pre className="overflow-x-auto rounded-xl bg-slate-100 p-3 text-xs text-ink">{`curl -X POST '${s.address ?? ''}' \\\n  -H 'Authorization: Bearer <secret>' -H 'Content-Type: application/json' \\\n  -d '{"name":"Asha Rao","phone":"98xxxxxx10","course":"CA"}'`}</pre>
        <p className="text-xs">The secret is shown only when the source is made or a new one is made. If you do not have it, make a new secret.</p>
      </>}
    </div>}
  </Card>;
}
