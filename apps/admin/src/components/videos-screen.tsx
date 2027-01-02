'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Film, Plus, Trash2, Upload } from 'lucide-react';
import { MESSAGE_STATUS_HELP, MESSAGE_STATUS_LABEL, MESSAGE_STATUSES, checkMove, movesFrom, type MessageStatus } from '@crm/shared';
import { api, apiBlob } from '@/lib/api';
import { ago } from '@/lib/format';
import { checkVideoFile, fmtSize, videoSpaceText, videosByStatus } from '@/lib/videos';
import type { VideoItem, VideosData } from '@/lib/types';
import { StatusChip } from './message-editor';
import { useMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorState, Modal, SampleBadge, Skeleton } from './ui';

const FIELD = 'h-9 w-full rounded-lg border border-line-2/70 bg-card px-2.5 text-sm text-ink shadow-sm disabled:bg-sunken disabled:text-muted';
const LABEL = 'mb-1 block text-xs font-medium text-muted';
const MOVE_LABEL: Record<MessageStatus, string> = { draft: 'Send back to draft', in_review: 'Send for review', approved: 'Approve', retired: 'Retire' };

export function VideosScreen() {
  const me = useMe();
  const [data, setData] = useState<VideosData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<MessageStatus | 'all'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => { api<VideosData>('/videos').then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the videos')); }, []);
  useEffect(load, [load]);
  const counts = useMemo(() => videosByStatus(data?.items ?? []), [data]);
  const shown = useMemo(() => (data ? data.items.filter((i) => status === 'all' || i.status === status) : []), [data, status]);
  const open = data && openId ? data.items.find((i) => i.id === openId) ?? null : null;

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4"><Skeleton className="h-20 w-full" /><Skeleton className="h-64 w-full" /></div>;

  return <div className="mx-auto max-w-[1400px] space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="page-title">Videos</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Videos for WhatsApp messages. A video is added, reviewed and approved here, then put on a message on the Messages screen. Only approved videos are ever used. Adding one sends nothing.</p>
      </div>
      {data.canEdit && <Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} /> Add a video</Button>}
    </div>

    <Card className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
      <span className="text-muted">MP4 only, up to {fmtSize(data.limits.maxFileBytes)} a file (the most WhatsApp accepts).</span>
      <span className="flex items-center gap-2 tabular-nums text-muted"><span className="h-1.5 w-28 overflow-hidden rounded-full bg-sunken" role="img" aria-label={videoSpaceText(data.limits)}>
        <span className="block h-full rounded-full bg-brand" style={{ width: `${Math.min(100, (100 * data.limits.usedBytes) / data.limits.spaceBytes)}%` }} /></span>{videoSpaceText(data.limits)}</span>
    </Card>

    <div role="group" aria-label="Status" className="flex flex-wrap gap-1.5">
      {(['all', ...MESSAGE_STATUSES] as const).map((s) => <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}
        className={cx('rounded-full px-3 py-1.5 text-xs font-medium transition', status === s ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted hover:text-ink')}>{s === 'all' ? `All ${data.items.length}` : `${MESSAGE_STATUS_LABEL[s]} ${counts[s]}`}</button>)}
    </div>

    <div className={cx('grid items-start gap-4', open && 'lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]')}>
      <div className={cx('min-w-0 space-y-3', open && 'hidden lg:block')}>
        {shown.length === 0 ? <Card><EmptyState icon={<Film size={22} />} title={data.items.length === 0 ? 'No videos yet' : 'Nothing matches this filter'}>
          {data.items.length === 0 ? (data.canEdit ? 'Press "Add a video" to add the first one. Nothing is sent from here.' : 'A manager or an admin adds the videos.') : 'Choose another status above.'}</EmptyState></Card>
          : shown.map((v) => <button key={v.id} onClick={() => setOpenId(v.id)} aria-current={openId === v.id ? 'true' : undefined}
            className={cx('block w-full rounded-2xl border bg-card p-4 text-left shadow-card transition hover:border-brand/40', openId === v.id ? 'border-brand' : 'border-line')}>
            <div className="flex flex-wrap items-center gap-2"><Film size={16} className="text-muted" aria-hidden /><span className="text-sm font-semibold">{v.name}</span><StatusChip status={v.status} />{v.isSample && <SampleBadge label="Sample" />}</div>
            <p className="mt-1 text-xs text-muted">{v.courseName ?? 'All courses'} · {fmtSize(v.sizeBytes)} · {v.usedBy === 0 ? 'Not on any message yet' : `On ${v.usedBy} ${v.usedBy === 1 ? 'message' : 'messages'}`}</p>
            <p className="mt-2 text-xs text-faint">Edited {ago(v.updatedAt)}{v.updatedByName ? ` by ${v.updatedByName}` : ''}</p>
          </button>)}
      </div>
      {open && <div className="min-w-0"><VideoPanel key={open.id + ':' + open.version} item={open} data={data} meId={me.id} role={me.role} onData={(d) => setData(d)} onClose={() => setOpenId(null)} /></div>}
    </div>

    {adding && <AddVideoModal data={data} onClose={() => setAdding(false)} onDone={(d, id) => { setData(d); setAdding(false); if (id) setOpenId(id); }} />}
  </div>;
}

function AddVideoModal({ data, onClose, onDone }: { data: VideosData; onClose: () => void; onDone: (d: VideosData, id?: string) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [courseId, setCourseId] = useState('');
  const [busy, setBusy] = useState(false);
  const auto = useRef('');   // the name this form filled in from the file, so a name the person typed is never overwritten
  const [error, setError] = useState<string | null>(null);
  const problem = file ? checkVideoFile(file, data.limits.maxFileBytes) : null;
  const send = async () => {
    if (!file) return; setBusy(true); setError(null);
    try {
      const fd = new FormData(); fd.set('name', name.trim()); if (courseId) fd.set('courseId', courseId); fd.set('file', file);
      const r = await api<VideosData & { id: string }>('/videos', { method: 'POST', body: fd });
      onDone(r, r.id);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not add the video'); setBusy(false); }
  };
  return <Modal title="Add a video" onClose={busy ? () => undefined : onClose} footer={<>
    <Button onClick={onClose} disabled={busy}>Cancel</Button>
    <Button variant="primary" onClick={send} disabled={busy || !file || !!problem || name.trim() === ''}><Upload size={16} /> {busy ? 'Uploading…' : 'Add as draft'}</Button></>}>
    <div className="space-y-3">
      <div><label className={LABEL} htmlFor="vd-file">Video file (MP4, up to {fmtSize(data.limits.maxFileBytes)})</label>
        <input id="vd-file" type="file" accept="video/mp4,.mp4" className="block w-full text-sm text-ink file:mr-3 file:rounded-lg file:border file:border-line file:bg-card file:px-3 file:py-1.5 file:text-sm"
          onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !checkVideoFile(f, data.limits.maxFileBytes) && (!name.trim() || name === auto.current)) { auto.current = f.name.replace(/\.mp4$/i, '').slice(0, 60); setName(auto.current); } }} disabled={busy} />
        {problem && <p role="alert" className="mt-1 text-sm text-hot">{problem}</p>}
        {file && !problem && <p className="mt-1 text-xs text-muted">{file.name}, {fmtSize(file.size)}</p>}</div>
      <div><label className={LABEL} htmlFor="vd-name">Name</label><input id="vd-name" className={FIELD} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="for example: Welcome to the course" disabled={busy} /></div>
      <div><label className={LABEL} htmlFor="vd-course">Course (only a label, to find it later)</label>
        <select id="vd-course" className={FIELD} value={courseId} onChange={(e) => setCourseId(e.target.value)} disabled={busy}><option value="">All courses</option>{data.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      <p className="text-xs text-muted">Export the video as MP4 with H.264 video and AAC sound. It is kept privately, and nobody can use it until someone else has approved it.</p>
      {error && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

function VideoPanel({ item, data, meId, role, onData, onClose }: { item: VideoItem; data: VideosData; meId: string; role: 'admin' | 'manager' | 'counsellor'; onData: (d: VideosData) => void; onClose: () => void }) {
  const [name, setName] = useState(item.name);
  const [courseId, setCourseId] = useState(item.courseId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<'approved' | 'retired' | 'remove' | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const urlRef = useRef<string | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  const canEdit = data.canEdit;
  const dirty = name.trim() !== item.name || (courseId || null) !== item.courseId;
  const moves = movesFrom(item.status).map((to) => ({ to, why: canEdit ? checkMove(item.status, to, role, item.updatedBy === meId) : 'Only a manager or an admin can change a video' }));

  const watch = async () => {
    setLoading(true); setError(null);
    try { const b = await apiBlob(`/videos/${item.id}/file`); const u = URL.createObjectURL(b); urlRef.current = u; setSrc(u); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load the video'); }
    finally { setLoading(false); }
  };
  const run = async (fn: () => Promise<VideosData>) => { setBusy(true); setError(null); try { onData(await fn()); setAsk(null); } catch (e) { setAsk(null); setError(e instanceof Error ? e.message : 'Could not change the video'); } finally { setBusy(false); } };
  const save = () => run(() => api<VideosData>(`/videos/${item.id}`, { method: 'PUT', body: { name: name.trim(), courseId: courseId || null, version: item.version } }));
  const move = (to: MessageStatus) => run(() => api<VideosData>(`/videos/${item.id}/status`, { method: 'POST', body: { to } }));
  const remove = () => run(async () => { const d = await api<VideosData>(`/videos/${item.id}`, { method: 'DELETE' }); onClose(); return d; });

  return <Card className="min-w-0 p-5">
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">{item.name}</h2><StatusChip status={item.status} />{item.isSample && <SampleBadge label="Sample" />}</div>
        <p className="mt-1 text-xs text-muted">{MESSAGE_STATUS_HELP[item.status].replace(/message/g, 'video')} Added by {item.createdByName ?? 'someone'}, last edited {ago(item.updatedAt)}{item.updatedByName ? ` by ${item.updatedByName}` : ''}{item.status === 'approved' && item.approvedByName ? `. Approved by ${item.approvedByName}` : ''}.</p></div>
      <Button size="sm" onClick={onClose}>Close</Button>
    </div>

    <div className="overflow-hidden rounded-xl bg-sunken">
      {src ? <video src={src} controls preload="metadata" className="max-h-[60vh] w-full bg-black" aria-label={`Video: ${item.name}`} />
        : <div className="flex flex-col items-center justify-center gap-3 px-4 py-10 text-center"><Film size={28} className="text-faint" aria-hidden />
          <Button onClick={watch} disabled={loading}>{loading ? 'Loading the video…' : `Watch the video (${fmtSize(item.sizeBytes)})`}</Button>
          <p className="text-xs text-muted">Watch it before you approve it. {item.fileName}</p></div>}
    </div>

    {canEdit && item.status !== 'draft' && item.status !== 'retired' && <p className="mt-4 rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2">Saving a change to the name or course sends this video back to draft, and it must be approved again.</p>}
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <div><label className={LABEL} htmlFor="vp-name">Name</label><input id="vp-name" className={FIELD} value={name} maxLength={60} disabled={!canEdit} onChange={(e) => setName(e.target.value)} /></div>
      <div><label className={LABEL} htmlFor="vp-course">Course (only a label)</label><select id="vp-course" className={FIELD} value={courseId} disabled={!canEdit} onChange={(e) => setCourseId(e.target.value)}>
        <option value="">All courses</option>{data.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
    </div>
    <p className="mt-3 text-xs text-muted">{item.usedBy === 0 ? 'Not on any message yet. Put it on a WhatsApp message on the Messages screen.' : `On ${item.usedBy} ${item.usedBy === 1 ? 'message' : 'messages'}. Retiring it stops those messages being sent until another video is put on.`}</p>

    {error && <p role="alert" className="mt-4 rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
    {canEdit ? <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
      <Button variant="primary" onClick={save} disabled={busy || !dirty || name.trim() === ''}>Save changes</Button>
      {moves.map(({ to, why }) => <Button key={to} variant={to === 'approved' ? 'primary' : 'secondary'} disabled={busy || dirty || !!why} title={dirty ? 'Save your changes first' : why ?? undefined}
        onClick={() => (to === 'approved' || to === 'retired' ? setAsk(to) : move(to))}>{MOVE_LABEL[to]}</Button>)}
      {item.status === 'retired' && <Button variant="ghost" onClick={() => setAsk('remove')} disabled={busy || item.usedBy > 0} title={item.usedBy > 0 ? 'Take it off the messages that carry it first' : undefined}><Trash2 size={16} /> Remove</Button>}
      {moves.some((m) => m.to === 'approved' && m.why) && <span className="text-xs text-muted">{moves.find((m) => m.to === 'approved')!.why}</span>}
    </div> : <p className="mt-5 border-t border-line pt-4 text-sm text-muted">Only a manager or an admin can change videos.</p>}

    {ask && <Modal title={ask === 'approved' ? 'Approve this video?' : ask === 'retired' ? 'Retire this video?' : 'Remove this video?'} onClose={() => setAsk(null)} footer={<>
      <Button onClick={() => setAsk(null)} disabled={busy}>Go back</Button>
      <Button variant="primary" onClick={() => (ask === 'remove' ? remove() : move(ask))} disabled={busy}>{busy ? 'Working…' : ask === 'approved' ? 'Approve' : ask === 'retired' ? 'Retire' : 'Remove for good'}</Button></>}>
      {ask === 'approved' ? <p>You are saying you have watched this video and it is correct and allowed to go to leads, including anything it says about fees, dates or offers. Nothing is sent in this step. Only approved videos can ever be used.</p>
        : ask === 'retired' ? <p>It will not be used again, and any message that carries it will wait (its Timeline step is skipped) until another video is put on. It stays here for the record. You can bring it back as a draft.</p>
        : <p>The file is deleted for good. This cannot be undone.</p>}
    </Modal>}
  </Card>;
}
