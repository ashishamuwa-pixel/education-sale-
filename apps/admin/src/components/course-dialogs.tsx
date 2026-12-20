'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { BatchItem, BatchLanguage, BatchMode, CourseItem } from '@/lib/types';
import { Button, Modal, cx } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand';
const LABEL = 'mb-1 block text-xs font-medium text-ink';
const HINT = 'mt-1 block text-[11px] text-muted';
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');

/** "ailet, clat" -> ["ailet", "clat"]. The server tidies capitals and repeats. */
const parseNames = (text: string) => text.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

/** Add a course, or edit one. Managers and admins only (the server checks too). */
export function CourseModal({ course, onClose, onDone }: { course?: CourseItem; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(course?.name ?? '');
  const [code, setCode] = useState(course?.code ?? '');
  const [aliases, setAliases] = useState(course?.aliases.join(', ') ?? '');
  const [brochure, setBrochure] = useState(course?.brochureUrl ?? '');
  const [order, setOrder] = useState(course ? String(course.sortOrder) : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const brochureChanged = !!course && (course.brochureUrl ?? '') !== brochure.trim();
  const submit = async () => {
    setSaving(true); setError(null);
    try {
      const body = { name, code, aliases: parseNames(aliases), brochureUrl: brochure.trim() || null, sortOrder: order.trim() === '' ? undefined : Number(order) };
      if (course) await api(`/courses/${course.id}`, { method: 'PUT', body }); else await api('/courses', { method: 'POST', body });
      onDone();
    } catch (e) { setError(errText(e)); setSaving(false); }
  };

  return <Modal title={course ? 'Edit course' : 'Add a course'} onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={submit} disabled={saving}>{saving ? 'Saving…' : course ? 'Save changes' : 'Add course'}</Button></>}>
    <div className="space-y-4 text-ink">
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <label><span className={LABEL}>Name</span><input className={FIELD} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>
        <label><span className={LABEL}>Code</span><input className={FIELD} value={code} maxLength={20} onChange={(e) => setCode(e.target.value)} autoComplete="off" /></label>
      </div>
      <label><span className={LABEL}>Other names (optional)</span>
        <input className={FIELD} value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="clat, ailet" autoComplete="off" />
        <span className={HINT}>Separate with commas. A new lead whose form says one of these, or the name or code, is matched to this course. No two courses can share one.</span></label>
      <label><span className={LABEL}>Brochure link (optional)</span>
        <input className={FIELD} type="url" value={brochure} onChange={(e) => setBrochure(e.target.value)} placeholder="https://…" autoComplete="off" />
        <span className={HINT}>Must start with https://. This is the link the thank-you WhatsApp sends to new leads.</span></label>
      {brochureChanged && <p role="status" className="rounded-xl bg-warm-soft px-3 py-2 text-xs text-warm">Changing the brochure link changes what new leads are sent. The change is recorded in the audit log.</p>}
      <label className="block w-40"><span className={LABEL}>Order in lists (optional)</span><input className={FIELD} type="number" min={0} max={1000} value={order} onChange={(e) => setOrder(e.target.value)} />
        <span className={HINT}>Lower numbers come first.</span></label>
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

const MODES: { id: BatchMode; label: string }[] = [{ id: 'online', label: 'Online' }, { id: 'offline', label: 'Offline' }, { id: 'hybrid', label: 'Hybrid' }];
const LANGS: { id: BatchLanguage; label: string }[] = [{ id: 'en', label: 'English' }, { id: 'hi', label: 'Hindi' }, { id: 'mr', label: 'Marathi' }];

/** Add a batch to a course, or edit one. Date and seats can stay empty; nothing is filled in for you. */
export function BatchModal({ course, batch, onClose, onDone }: { course: CourseItem; batch?: BatchItem; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(batch?.name ?? '');
  const [mode, setMode] = useState<string>(batch?.mode ?? '');
  const [language, setLanguage] = useState<string>(batch?.language ?? '');
  const [startsOn, setStartsOn] = useState(batch?.startsOn ?? '');
  const [seats, setSeats] = useState(batch?.seats == null ? '' : String(batch.seats));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSaving(true); setError(null);
    try {
      const body = { name, mode: mode || null, language: language || null, startsOn: startsOn || null, seats: seats.trim() === '' ? null : Number(seats) };
      if (batch) await api(`/batches/${batch.id}`, { method: 'PUT', body }); else await api(`/courses/${course.id}/batches`, { method: 'POST', body });
      onDone();
    } catch (e) { setError(errText(e)); setSaving(false); }
  };

  return <Modal title={batch ? 'Edit batch' : 'Add a batch'} onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={submit} disabled={saving}>{saving ? 'Saving…' : batch ? 'Save changes' : 'Add batch'}</Button></>}>
    <div className="space-y-4 text-ink">
      <p className="text-sm text-muted">For {course.name}.</p>
      <label><span className={LABEL}>Batch name</span><input className={FIELD} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>
      <div className="grid grid-cols-2 gap-3">
        <label><span className={LABEL}>Mode</span><select className={FIELD} value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="">Not set</option>{MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
        <label><span className={LABEL}>Language</span><select className={FIELD} value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="">Not set</option>{LANGS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label><span className={LABEL}>Start date</span><input className={FIELD} type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
          <span className={HINT}>Leave empty until it is decided. A date in the past is fine for a batch already running.</span></label>
        <label><span className={LABEL}>Seats</span><input className={FIELD} type="number" min={0} max={100000} value={seats} onChange={(e) => setSeats(e.target.value)} />
          <span className={HINT}>Leave empty if not decided.</span></label>
      </div>
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

/** Asks before switching a course or a batch off; switching on needs no question. */
export function ActiveModal({ kind, id, name, onClose, onDone }: { kind: 'course' | 'batch'; id: string; name: string; onClose: () => void; onDone: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setSaving(true); setError(null);
    try { await api(kind === 'course' ? `/courses/${id}/active` : `/batches/${id}/active`, { method: 'POST', body: { active: false } }); onDone(); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title={kind === 'course' ? 'Switch this course off?' : 'Switch this batch off?'} onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Keep it on</Button><Button variant="danger" onClick={go} disabled={saving}>{saving ? 'Saving…' : 'Switch off'}</Button></>}>
    <p className={cx('font-medium text-ink')}>{name}</p>
    <p className="mt-2">{kind === 'course'
      ? 'It disappears from the course lists, and new leads are no longer matched to it (a lead that names it arrives without a course, and keeps what they wrote). Leads that already have this course keep it. You can switch it back on at any time.'
      : 'It is marked inactive and listed last. Nothing is deleted, and you can switch it back on at any time.'}</p>
    {error && <p role="alert" className="mt-3 text-hot">{error}</p>}
  </Modal>;
}
