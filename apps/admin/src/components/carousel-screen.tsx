'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ImagePlus, LayoutList, Plus, Trash2, Upload, X } from 'lucide-react';
import { MESSAGE_STATUS_HELP, MESSAGE_STATUS_LABEL, MESSAGE_STATUSES, checkMove, movesFrom, type MessageStatus } from '@crm/shared';
import { api } from '@/lib/api';
import { CardDraft, cardCountText, carouselsByStatus, checkCarousel, checkPictureFile, emptyCard, fmtSize, imageSpaceText, moveCard, sameShape, shapeName, toBody, withButtonCount } from '@/lib/carousels';
import { ago } from '@/lib/format';
import type { CarouselItem, CarouselsData, PictureItem } from '@/lib/types';
import { CarouselPreview, PictureThumb } from './carousel-parts';
import { StatusChip } from './message-editor';
import { useMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorState, Modal, SampleBadge, Skeleton } from './ui';

const FIELD = 'h-9 w-full rounded-lg border border-line-2/70 bg-card px-2.5 text-sm text-ink shadow-sm disabled:bg-sunken disabled:text-muted';
const AREA = 'w-full rounded-lg border border-line-2/70 bg-card px-2.5 py-2 text-sm text-ink shadow-sm disabled:bg-sunken disabled:text-muted';
const LABEL = 'mb-1 block text-xs font-medium text-muted';
const MOVE_LABEL: Record<MessageStatus, string> = { draft: 'Send back to draft', in_review: 'Send for review', approved: 'Approve', retired: 'Retire' };

/** Outreach, Content plan, Carousel: the carousels (2 to 10 picture cards, built here, reviewed and approved like a message) and the picture shelf they use. Nothing is sent from here. */
export function CarouselScreen() {
  const me = useMe();
  const [data, setData] = useState<CarouselsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<MessageStatus | 'all'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [builder, setBuilder] = useState<{ item: CarouselItem | null } | null>(null);
  const [addingPicture, setAddingPicture] = useState(false);

  const load = useCallback(() => { api<CarouselsData>('/carousels').then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the carousels')); }, []);
  useEffect(load, [load]);
  const counts = useMemo(() => carouselsByStatus(data?.items ?? []), [data]);
  const shown = useMemo(() => (data ? data.items.filter((i) => status === 'all' || i.status === status) : []), [data, status]);
  const open = data && openId ? data.items.find((i) => i.id === openId) ?? null : null;

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4"><Skeleton className="h-20 w-full" /><Skeleton className="h-64 w-full" /></div>;

  return <div className="mx-auto max-w-[1400px] space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="page-title">Carousel</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">A carousel is one WhatsApp message with 2 to 10 swipeable picture cards. Build it here, have someone else approve it, then put it on a WhatsApp message (open the message, then Carousel). Only approved carousels are ever used. Nothing is sent from this screen, and real sending of carousels is not built yet: a message with a carousel is only simulated.</p></div>
      {data.canEdit && <div className="flex gap-2"><Button onClick={() => setAddingPicture(true)}><ImagePlus size={16} aria-hidden /> Add a picture</Button>
        <Button variant="primary" onClick={() => setBuilder({ item: null })}><Plus size={16} aria-hidden /> New carousel</Button></div>}
    </div>

    <div role="group" aria-label="Status" className="flex flex-wrap gap-1.5">
      {(['all', ...MESSAGE_STATUSES] as const).map((s) => <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}
        className={cx('rounded-full px-3 py-1.5 text-xs font-medium transition', status === s ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted hover:text-ink')}>{s === 'all' ? `All ${data.items.length}` : `${MESSAGE_STATUS_LABEL[s]} ${counts[s]}`}</button>)}
    </div>

    <div className={cx('grid items-start gap-4', open && 'lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]')}>
      <div className={cx('min-w-0 space-y-3', open && 'hidden lg:block')}>
        {shown.length === 0 ? <Card><EmptyState icon={<LayoutList size={22} />} title={data.items.length === 0 ? 'No carousels yet' : 'Nothing matches this filter'}>
          {data.items.length === 0 ? (data.canEdit ? (data.images.length < 2 ? 'Add at least 2 pictures on the shelf below, then press "New carousel".' : 'Press "New carousel" to build the first one. Nothing is sent from here.') : 'A manager or an admin builds the carousels.') : 'Choose another status above.'}</EmptyState></Card>
          : shown.map((k) => <button key={k.id} onClick={() => setOpenId(k.id)} aria-current={openId === k.id ? 'true' : undefined}
            className={cx('block w-full rounded-2xl border bg-card p-4 text-left shadow-card transition hover:border-brand/40', openId === k.id ? 'border-brand' : 'border-line')}>
            <div className="flex flex-wrap items-center gap-2"><LayoutList size={16} className="text-muted" aria-hidden /><span className="text-sm font-semibold">{k.name}</span><StatusChip status={k.status} />{k.isSample && <SampleBadge label="Sample" />}</div>
            <p className="mt-1 text-xs text-muted">{k.courseName ?? 'All courses'} · {cardCountText(k.cards.length)} · {k.usedBy === 0 ? 'Not on any message yet' : `On ${k.usedBy} ${k.usedBy === 1 ? 'message' : 'messages'}`}</p>
            <div className="mt-3 flex gap-1.5 overflow-hidden" aria-hidden>{k.cards.slice(0, 5).map((c, i) => { const p = data.images.find((x) => x.id === c.imageId); return p ? <PictureThumb key={i} id={p.id} alt="" ratio={p.width / p.height} className="h-14 rounded-lg" /> : null; })}
              {k.cards.length > 5 && <span className="flex h-14 items-center px-2 text-xs text-muted">+{k.cards.length - 5}</span>}</div>
            <p className="mt-2 text-xs text-faint">Edited {ago(k.updatedAt)}{k.updatedByName ? ` by ${k.updatedByName}` : ''}</p>
          </button>)}
      </div>
      {open && <div className="min-w-0"><CarouselPanel key={open.id + ':' + open.version} item={open} data={data} meId={me.id} role={me.role} onData={setData} onEdit={() => setBuilder({ item: open })} onClose={() => setOpenId(null)} /></div>}
    </div>

    <Card className="p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-base font-semibold">Pictures</h2>
        <p className="text-xs text-muted">JPEG or PNG, up to {fmtSize(data.limits.maxFileBytes)} each. Every picture in one carousel must have the same shape. Pictures are kept privately.</p></div>
        <span className="flex items-center gap-2 text-xs tabular-nums text-muted"><span className="h-1.5 w-24 overflow-hidden rounded-full bg-sunken" role="img" aria-label={imageSpaceText(data.limits)}><span className="block h-full rounded-full bg-brand" style={{ width: `${Math.min(100, (100 * data.limits.usedBytes) / data.limits.spaceBytes)}%` }} /></span>{imageSpaceText(data.limits)}</span></div>
      {data.images.length === 0 ? <p className="rounded-xl bg-sunken px-4 py-6 text-center text-sm text-muted">{data.canEdit ? 'No pictures yet. Press "Add a picture".' : 'A manager or an admin adds the pictures.'}</p>
        : <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">{data.images.map((p) => <PictureTile key={p.id} p={p} canEdit={data.canEdit} onData={setData} />)}</ul>}
    </Card>

    {builder && <Builder data={data} item={builder.item} onClose={() => setBuilder(null)} onDone={(d, id) => { setData(d); setBuilder(null); if (id) setOpenId(id); }} />}
    {addingPicture && <AddPictureModal data={data} onClose={() => setAddingPicture(false)} onDone={(d) => { setData(d); setAddingPicture(false); }} />}
  </div>;
}

function PictureTile({ p, canEdit, onData }: { p: PictureItem; canEdit: boolean; onData: (d: CarouselsData) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const remove = async () => { setBusy(true); setErr(null); try { onData(await api<CarouselsData>(`/images/${p.id}`, { method: 'DELETE' })); } catch (e) { setErr(e instanceof Error ? e.message : 'Could not remove the picture'); setBusy(false); } };
  return <li className="overflow-hidden rounded-xl border border-line bg-card">
    <PictureThumb id={p.id} alt={p.name} ratio={p.width / p.height} className="h-32 w-full" />
    <div className="space-y-0.5 p-2"><p className="truncate text-sm font-medium" title={p.name}>{p.name}</p>
      <p className="text-[11px] text-muted">{shapeName(p)} · {fmtSize(p.sizeBytes)}</p><p className="text-[11px] text-muted">{p.usedBy === 0 ? 'Not used yet' : `On ${p.usedBy} ${p.usedBy === 1 ? 'card' : 'cards'}`}{p.isSample ? ' · Sample' : ''}</p>
      {canEdit && <button type="button" onClick={remove} disabled={busy || p.usedBy > 0} title={p.usedBy > 0 ? 'A carousel still uses this picture' : undefined} aria-label={`Remove the picture ${p.name}`}
        className="mt-1 inline-flex items-center gap-1 text-xs text-muted hover:text-hot disabled:cursor-not-allowed disabled:opacity-40"><Trash2 size={12} aria-hidden /> Remove</button>}
      {err && <p role="alert" className="text-xs text-hot">{err}</p>}</div>
  </li>;
}

function AddPictureModal({ data, onClose, onDone }: { data: CarouselsData; onClose: () => void; onDone: (d: CarouselsData) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const auto = useRef('');
  const problem = file ? checkPictureFile(file, data.limits.maxFileBytes) : null;
  const send = async () => {
    if (!file) return; setBusy(true); setError(null);
    try { const fd = new FormData(); fd.set('name', name.trim()); fd.set('file', file); onDone(await api<CarouselsData>('/images', { method: 'POST', body: fd })); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not add the picture'); setBusy(false); }
  };
  return <Modal title="Add a picture" onClose={busy ? () => undefined : onClose} footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button>
    <Button variant="primary" onClick={send} disabled={busy || !file || !!problem || name.trim() === ''}><Upload size={16} aria-hidden /> {busy ? 'Uploading…' : 'Add picture'}</Button></>}>
    <div className="space-y-3">
      <div><label className={LABEL} htmlFor="pic-file">Picture file (JPEG or PNG, up to {fmtSize(data.limits.maxFileBytes)})</label>
        <input id="pic-file" type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" disabled={busy} className="block w-full text-sm text-ink file:mr-3 file:rounded-lg file:border file:border-line file:bg-card file:px-3 file:py-1.5 file:text-sm"
          onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !checkPictureFile(f, data.limits.maxFileBytes) && (!name.trim() || name === auto.current)) { auto.current = f.name.replace(/\.(jpe?g|png)$/i, '').slice(0, 60); setName(auto.current); } }} />
        {problem && <p role="alert" className="mt-1 text-sm text-hot">{problem}</p>}
        {file && !problem && <p className="mt-1 text-xs text-muted">{file.name}, {fmtSize(file.size)}</p>}</div>
      <div><label className={LABEL} htmlFor="pic-name">Name</label><input id="pic-name" className={FIELD} value={name} maxLength={60} disabled={busy} onChange={(e) => setName(e.target.value)} placeholder="for example: Classroom" /></div>
      <p className="text-xs text-muted">Only add pictures you have the right to use, with no lead&apos;s photo or personal details. The file is read to check it really is a picture.</p>
      {error && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

function Builder({ data, item, onClose, onDone }: { data: CarouselsData; item: CarouselItem | null; onClose: () => void; onDone: (d: CarouselsData, id?: string) => void }) {
  const [name, setName] = useState(item?.name ?? '');
  const [courseId, setCourseId] = useState(item?.courseId ?? '');
  const [buttonCount, setButtonCount] = useState(item?.cards[0]?.buttons.length ?? 0);
  const [cards, setCards] = useState<CardDraft[]>(() => (item ? item.cards.map((c) => ({ ...c, buttons: [...c.buttons] })) : [emptyCard(0), emptyCard(0)]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const L = data.limits;
  const problems = checkCarousel(name, cards, data.images, L);
  const firstPic = data.images.find((i) => i.id === cards[0]?.imageId);
  const set = (i: number, c: Partial<CardDraft>) => setCards((cs) => cs.map((x, j) => (j === i ? { ...x, ...c } : x)));
  const save = async () => {
    setBusy(true); setError(null);
    try {
      const body = toBody(name, courseId, cards);
      const r = item ? await api<CarouselsData & { id: string }>(`/carousels/${item.id}`, { method: 'PUT', body: { ...body, version: item.version } }) : await api<CarouselsData & { id: string }>('/carousels', { method: 'POST', body });
      onDone(r, r.id);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the carousel'); setBusy(false); }
  };
  return <Modal wide title={item ? 'Edit carousel' : 'New carousel'} onClose={busy ? () => undefined : onClose} footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button>
    <Button variant="primary" onClick={save} disabled={busy || problems.length > 0}>{busy ? 'Saving…' : item ? 'Save changes' : 'Save as draft'}</Button></>}>
    <div className="space-y-4">
      {item && item.status !== 'draft' && item.status !== 'retired' && <p className="rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2">Saving a change sends this carousel back to draft, and it must be approved again.</p>}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2"><label className={LABEL} htmlFor="cb-name">Name</label><input id="cb-name" className={FIELD} value={name} maxLength={L.nameMax} disabled={busy} onChange={(e) => setName(e.target.value)} placeholder="for example: Our courses" /></div>
        <div><label className={LABEL} htmlFor="cb-course">Course (only a label)</label><select id="cb-course" className={FIELD} value={courseId} disabled={busy} onChange={(e) => setCourseId(e.target.value)}><option value="">All courses</option>{data.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      </div>
      <div><label className={LABEL} htmlFor="cb-buttons">Buttons on every card</label>
        <select id="cb-buttons" className={cx(FIELD, 'max-w-xs')} value={buttonCount} disabled={busy} onChange={(e) => { const n = Number(e.target.value); setButtonCount(n); setCards((cs) => withButtonCount(cs, n)); }}>
          <option value={0}>No buttons</option><option value={1}>1 button</option><option value={2}>2 buttons</option></select>
        <p className="mt-1 text-xs text-muted">Quick-reply buttons only: when a lead taps one, its words come back as their reply and are read like any reply. Every card must have the same number.</p></div>

      <ol className="space-y-3" aria-label="Cards">
        {cards.map((c, i) => { const pic = data.images.find((p) => p.id === c.imageId); const left = L.textMax - c.text.length;
          return <li key={i} className="rounded-xl border border-line p-3">
            <div className="mb-2 flex items-center justify-between gap-2"><b className="text-sm">Card {i + 1}</b>
              <span className="flex items-center gap-1">
                <button type="button" onClick={() => setCards((cs) => moveCard(cs, i, i - 1))} disabled={busy || i === 0} aria-label={`Move card ${i + 1} up`} className="rounded-lg p-1.5 text-muted hover:bg-sunken disabled:opacity-30"><ArrowUp size={15} aria-hidden /></button>
                <button type="button" onClick={() => setCards((cs) => moveCard(cs, i, i + 1))} disabled={busy || i === cards.length - 1} aria-label={`Move card ${i + 1} down`} className="rounded-lg p-1.5 text-muted hover:bg-sunken disabled:opacity-30"><ArrowDown size={15} aria-hidden /></button>
                <button type="button" onClick={() => setCards((cs) => cs.filter((_, j) => j !== i))} disabled={busy || cards.length <= L.minCards} aria-label={`Remove card ${i + 1}`} className="rounded-lg p-1.5 text-muted hover:bg-sunken hover:text-hot disabled:opacity-30"><X size={15} aria-hidden /></button></span></div>
            <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <div>{pic ? <PictureThumb id={pic.id} alt={`Picture: ${pic.name}`} ratio={pic.width / pic.height} className="w-full rounded-lg" /> : <div className="flex aspect-square items-center justify-center rounded-lg bg-sunken px-2 text-center text-xs text-muted">No picture chosen</div>}</div>
              <div className="space-y-2">
                <div><label className={LABEL} htmlFor={`cb-pic-${i}`}>Picture</label>
                  <select id={`cb-pic-${i}`} className={FIELD} value={c.imageId} disabled={busy} onChange={(e) => set(i, { imageId: e.target.value })}>
                    <option value="">{data.images.length === 0 ? 'Add pictures on the shelf first' : 'Choose a picture'}</option>
                    {data.images.map((p) => { const off = i > 0 && firstPic && p.id !== c.imageId && !sameShape(firstPic, p); return <option key={p.id} value={p.id} disabled={!!off}>{p.name} ({shapeName(p)}){off ? ', different shape' : ''}</option>; })}</select></div>
                <div><label className={LABEL} htmlFor={`cb-text-${i}`}>Text (one line)</label>
                  <textarea id={`cb-text-${i}`} rows={2} className={AREA} value={c.text} disabled={busy} onChange={(e) => set(i, { text: e.target.value.replace(/[\r\n]+/g, ' ') })} />
                  <p className={cx('mt-0.5 text-xs tabular-nums', left < 0 ? 'text-hot' : 'text-muted')}>{left} characters left</p></div>
                {c.buttons.map((b, j) => <div key={j}><label className={LABEL} htmlFor={`cb-btn-${i}-${j}`}>Button {j + 1} label</label>
                  <input id={`cb-btn-${i}-${j}`} className={FIELD} value={b} maxLength={L.buttonMax + 10} disabled={busy} onChange={(e) => set(i, { buttons: c.buttons.map((x, k) => (k === j ? e.target.value : x)) })} placeholder="for example: Tell me more" /></div>)}
              </div>
            </div>
          </li>; })}
      </ol>
      <div><Button onClick={() => setCards((cs) => [...cs, emptyCard(buttonCount)])} disabled={busy || cards.length >= L.maxCards}><Plus size={16} aria-hidden /> Add a card</Button>
        <span className="ml-3 text-xs text-muted">{cards.length} of {L.maxCards} cards (at least {L.minCards})</span></div>

      {cards.some((c) => c.imageId) && <div><p className={LABEL}>Preview</p><CarouselPreview cards={cards} images={data.images} /></div>}
      {problems.length > 0 && <ul aria-label="To fix before saving" className="list-disc space-y-0.5 rounded-xl bg-sunken px-8 py-3 text-sm text-ink-2">{problems.slice(0, 6).map((p, i) => <li key={i}>{p.message}</li>)}{problems.length > 6 && <li>and {problems.length - 6} more</li>}</ul>}
      {error && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

function CarouselPanel({ item, data, meId, role, onData, onEdit, onClose }: { item: CarouselItem; data: CarouselsData; meId: string; role: 'admin' | 'manager' | 'counsellor'; onData: (d: CarouselsData) => void; onEdit: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<'approved' | 'retired' | 'remove' | null>(null);
  const canEdit = data.canEdit;
  const moves = movesFrom(item.status).map((to) => ({ to, why: canEdit ? checkMove(item.status, to, role, item.updatedBy === meId) : 'Only a manager or an admin can change a carousel' }));
  const run = async (fn: () => Promise<CarouselsData>) => { setBusy(true); setError(null); try { onData(await fn()); setAsk(null); } catch (e) { setAsk(null); setError(e instanceof Error ? e.message : 'Could not change the carousel'); } finally { setBusy(false); } };
  const move = (to: MessageStatus) => run(() => api<CarouselsData>(`/carousels/${item.id}/status`, { method: 'POST', body: { to } }));
  const remove = () => run(async () => { const d = await api<CarouselsData>(`/carousels/${item.id}`, { method: 'DELETE' }); onClose(); return d; });
  return <Card className="min-w-0 p-5">
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">{item.name}</h2><StatusChip status={item.status} />{item.isSample && <SampleBadge label="Sample" />}</div>
        <p className="mt-1 text-xs text-muted">{MESSAGE_STATUS_HELP[item.status].replace(/message/g, 'carousel')} Added by {item.createdByName ?? 'someone'}, last edited {ago(item.updatedAt)}{item.updatedByName ? ` by ${item.updatedByName}` : ''}{item.status === 'approved' && item.approvedByName ? `, approved by ${item.approvedByName}` : ''}.</p></div>
      <Button size="sm" onClick={onClose}>Close</Button></div>
    <CarouselPreview cards={item.cards} images={data.images} />
    <p className="mt-3 text-xs text-muted">{item.courseName ?? 'All courses'} · {cardCountText(item.cards.length)} · {item.usedBy === 0 ? 'Not on any message yet. Put it on a WhatsApp message: open the message, then Carousel.' : `On ${item.usedBy} ${item.usedBy === 1 ? 'message' : 'messages'}. Retiring it stops those messages going out until another carousel is put on.`}</p>
    {error && <p role="alert" className="mt-4 rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
    {canEdit ? <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
      {item.status !== 'retired' && <Button onClick={onEdit} disabled={busy}>Edit cards</Button>}
      {moves.map(({ to, why }) => <Button key={to} variant={to === 'approved' ? 'primary' : 'secondary'} disabled={busy || !!why} title={why ?? undefined} onClick={() => (to === 'approved' || to === 'retired' ? setAsk(to) : move(to))}>{MOVE_LABEL[to]}</Button>)}
      {item.status === 'retired' && <Button variant="ghost" onClick={() => setAsk('remove')} disabled={busy || item.usedBy > 0} title={item.usedBy > 0 ? 'Take it off the messages that carry it first' : undefined}><Trash2 size={16} aria-hidden /> Remove</Button>}
      {moves.some((m) => m.to === 'approved' && m.why) && <span className="text-xs text-muted">{moves.find((m) => m.to === 'approved')!.why}</span>}
    </div> : <p className="mt-5 border-t border-line pt-4 text-sm text-muted">Only a manager or an admin can change carousels.</p>}
    {ask && <Modal title={ask === 'approved' ? 'Approve this carousel?' : ask === 'retired' ? 'Retire this carousel?' : 'Remove this carousel?'} onClose={() => setAsk(null)} footer={<>
      <Button onClick={() => setAsk(null)} disabled={busy}>Go back</Button>
      <Button variant="primary" onClick={() => (ask === 'remove' ? remove() : move(ask))} disabled={busy}>{busy ? 'Working…' : ask === 'approved' ? 'Approve' : ask === 'retired' ? 'Retire' : 'Remove for good'}</Button></>}>
      {ask === 'approved' ? <p>You are saying you have looked at every card, and the pictures and words are correct and allowed to go to leads, including anything they say about fees, dates or offers. Nothing is sent in this step. Only approved carousels can ever be used.</p>
        : ask === 'retired' ? <p>It will not be used again, and any message that carries it will wait (its Timeline step is skipped) until another carousel is put on. It stays here for the record. You can bring it back as a draft.</p>
        : <p>The carousel and its cards are deleted for good (the pictures stay on the shelf). This cannot be undone.</p>}
    </Modal>}
  </Card>;
}
