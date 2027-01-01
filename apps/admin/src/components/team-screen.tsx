'use client';
import { useCallback, useEffect, useState } from 'react';
import { Info, Plus, ShieldAlert, UserCog } from 'lucide-react';
import { ROLE_INFO } from '@crm/shared';
import { api, ApiFailure } from '@/lib/api';
import { fmtDate } from '@/lib/format';
import type { TeamData, TeamPerson } from '@/lib/types';
import { AddPersonDialog, PasswordLinkDialog, RenameDialog, RoleDialog, SwitchOffDialog } from './team-dialogs';
import { Avatar, Button, Card, cx, EmptyState, ErrorState, SampleBadge, Skeleton } from './ui';

type Dialog = null | { t: 'add' } | { t: 'rename' | 'role' | 'off' | 'link'; person: TeamPerson };

export function TeamScreen() {
  const [data, setData] = useState<TeamData | null>(null);
  const [error, setError] = useState<string | null>(null); const [forbidden, setForbidden] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const load = useCallback(() => {
    api<TeamData>('/team').then((d) => { setData(d); setError(null); })
      .catch((e) => { if (e instanceof ApiFailure && e.status === 403) setForbidden(true); else if (!(e instanceof ApiFailure && e.status === 401)) setError(e.message); });
  }, []);
  useEffect(load, [load]);
  const done = () => { setDialog(null); load(); };
  const switchOn = async (p: TeamPerson) => { await api(`/team/${p.id}/active`, { method: 'POST', body: { active: true } }).catch(() => undefined); load(); };

  if (forbidden) return <div className="mx-auto max-w-[900px]"><h1 className="page-title mb-5">Team</h1>
    <Card><EmptyState icon={<ShieldAlert size={22} />} title="Only managers and admins can see the team">Your own details are in the menu at the top. Ask an admin if something about your access needs changing.</EmptyState></Card></div>;

  return <div className="mx-auto max-w-[900px]">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="page-title">Team</h1>
        <p className="text-sm text-muted">The people who can sign in to this CRM.{data && !data.canEdit ? ' Only admins can add or change people.' : ''}</p></div>
      {data?.canInvite && <Button variant="primary" onClick={() => setDialog({ t: 'add' })}><Plus size={16} aria-hidden /> Add a person</Button>}
    </div>
    {data?.canEdit && !data.canInvite && <p className="mb-4 flex items-start gap-2 rounded-xl border border-line bg-card px-4 py-3 text-sm text-muted"><Info size={16} className="mt-0.5 shrink-0" aria-hidden />
      <span>Inviting from this screen is not set up on this server. Add people with <code className="rounded bg-sunken px-1">npm run add-person</code> for now; changing roles and switching people off still works here.</span></p>}

    {error ? <Card><ErrorState message={error} onRetry={load} /></Card>
      : !data ? <div className="space-y-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-20" />)}</div>
      : data.people.length === 0 ? <Card><EmptyState icon={<UserCog size={22} />} title="No one here yet">Add the first person to get started.</EmptyState></Card>
      : <ul className="space-y-3" aria-label="People">{data.people.map((p) => {
          const you = p.id === data.me;
          return <li key={p.id}><Card className={cx('p-4 transition hover:border-line-2', !p.active && 'bg-sunken/60')}>
            <div className="flex flex-wrap items-center gap-3">
              <Avatar name={p.name} size={40} />
              <div className="min-w-[10rem] flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">{p.name}</h2>
                  {you && <span className="rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">You</span>}
                  {p.isSample && <SampleBadge label="Sample" />}
                  {!p.active && <span className="rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">Switched off</span>}
                </div>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted"><span className="rounded-full bg-violet-soft px-2 py-0.5 font-medium text-violet">{ROLE_INFO[p.role].label}</span><span>Added {fmtDate(p.createdAt)}</span></p>
              </div>
              {data.canEdit && <div className="flex basis-full flex-wrap gap-2 sm:basis-auto">
                <Button size="sm" onClick={() => setDialog({ t: 'rename', person: p })} aria-label={`Rename ${p.name}`}>Rename</Button>
                {!you && <Button size="sm" onClick={() => setDialog({ t: 'role', person: p })} aria-label={`Change role for ${p.name}`}>Change role</Button>}
                {!you && (p.active
                  ? <Button size="sm" onClick={() => setDialog({ t: 'off', person: p })} aria-label={`Switch off ${p.name}`}>Switch off</Button>
                  : <Button size="sm" onClick={() => switchOn(p)} aria-label={`Switch on ${p.name}`}>Switch on</Button>)}
                {data.canInvite && !p.isSample && <Button size="sm" variant="ghost" onClick={() => setDialog({ t: 'link', person: p })} aria-label={`Send a password link to ${p.name}`}>Send password link</Button>}
              </div>}
            </div>
          </Card></li>; })}</ul>}

    <Card className="mt-6 p-4 sm:p-5">
      <h2 className="eyebrow mb-3">What each role can do</h2>
      <dl className="grid gap-3 sm:grid-cols-3">{(['admin', 'manager', 'counsellor'] as const).map((r) => <div key={r}><dt className="text-sm font-medium">{ROLE_INFO[r].label}</dt><dd className="mt-0.5 text-xs text-muted">{ROLE_INFO[r].blurb}</dd></div>)}</dl>
    </Card>

    {dialog?.t === 'add' && <AddPersonDialog onClose={() => setDialog(null)} onDone={done} />}
    {dialog?.t === 'rename' && <RenameDialog person={dialog.person} onClose={() => setDialog(null)} onDone={done} />}
    {dialog?.t === 'role' && <RoleDialog person={dialog.person} onClose={() => setDialog(null)} onDone={done} />}
    {dialog?.t === 'off' && <SwitchOffDialog person={dialog.person} onClose={() => setDialog(null)} onDone={done} />}
    {dialog?.t === 'link' && <PasswordLinkDialog person={dialog.person} onClose={() => setDialog(null)} />}
  </div>;
}
