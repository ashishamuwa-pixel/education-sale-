import { BarChart3, CalendarCheck, CalendarClock, GraduationCap, House, Inbox, Kanban, PhoneCall, Plug, Radio, UserCog, Users, Zap, type LucideIcon } from 'lucide-react';

/** The sidebar, in the order from the brief. `built` is false for screens that come in later steps: they open a clear "not built yet" page. */
export const NAV: { href: string; label: string; icon: LucideIcon; built: boolean; blurb: string; /** Shown only while the engine and WhatsApp are simulated. */ demoOnly?: boolean; /** Shown only to these roles. */ roles?: ('admin' | 'manager' | 'counsellor')[] }[] = [
  { href: '/live-demo', label: 'Live demo', icon: Radio, built: true, blurb: 'Send a made-up lead in and watch the whole flow.', demoOnly: true },
  { href: '/', label: 'Home', icon: House, built: true, blurb: 'Today at a glance: new leads, hot leads, sessions today.' },
  { href: '/pipeline', label: 'Pipeline', icon: Kanban, built: true, blurb: 'Leads as cards in their stages, from New lead to Admitted.' },
  { href: '/leads', label: 'Leads', icon: Users, built: true, blurb: '' },
  { href: '/follow-ups', label: 'Follow-ups', icon: CalendarClock, built: true, blurb: 'The Day 1, 3, 7, 15 and 21 WhatsApp cycle for each lead.' },
  { href: '/ai-calls', label: 'AI Calls', icon: PhoneCall, built: true, blurb: 'Every AI call with its transcript, length and outcome.' },
  { href: '/automations', label: 'Automations', icon: Zap, built: true, blurb: 'The call window, retry rules and demo speed.' },
  { href: '/inbox', label: 'Inbox', icon: Inbox, built: true, blurb: 'WhatsApp conversations, with take-over by a person.' },
  { href: '/counselling', label: 'Counselling', icon: CalendarCheck, built: true, blurb: 'Counselling sessions and demo lectures.' },
  { href: '/courses', label: 'Courses', icon: GraduationCap, built: true, blurb: 'The courses and their batches.' },
  { href: '/lead-sources', label: 'Lead sources', icon: Plug, built: true, blurb: 'Where leads come from, with each source\'s address and secret.' },
  { href: '/reports', label: 'Reports', icon: BarChart3, built: true, blurb: 'What was done and what came of it. Shows work done, never a ranking of people.' },
  { href: '/team', label: 'Team', icon: UserCog, built: true, blurb: 'The people who can sign in, and what each may do.', roles: ['admin', 'manager'] },
];
