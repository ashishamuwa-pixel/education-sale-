import { BarChart3, CalendarCheck, CalendarClock, CalendarRange, GraduationCap, House, Inbox, Kanban, LayoutList, PhoneCall, Plug, Sparkles, Send, UserCog, Users, Workflow, Zap, type LucideIcon } from 'lucide-react';

export type NavGroup = 'Admissions' | 'Conversations' | 'Academics' | 'Insights' | 'Outreach' | 'Set-up';
export type NavRole = 'admin' | 'manager' | 'counsellor';

/** The channels of the Content plan, shown under it in the sidebar. Each is its own address, so the active one is always clear. */
export const CONTENT_CHANNELS = [
  { key: 'whatsapp', label: 'WhatsApp', title: 'WhatsApp messages' },
  { key: 'email', label: 'Email', title: 'Emails' },
  { key: 'rcs', label: 'RCS', title: 'RCS messages' },
  { key: 'carousel', label: 'Carousel', title: 'Carousel' },
  { key: 'videos', label: 'Videos', title: 'Videos' },
] as const;
export type ContentChannel = (typeof CONTENT_CHANNELS)[number]['key'];

/** The sidebar. Entries are listed in group order; the sidebar draws a heading wherever the group changes. `built` is false for screens that come in later steps: they open a clear "not built yet" page.
 *  `children` are sub-entries drawn under their parent while it is open. */
export const NAV: { group: NavGroup; href: string; label: string; icon: LucideIcon; built: boolean; blurb: string; /** Shown only to these roles. */ roles?: NavRole[]; children?: { href: string; label: string }[] }[] = [
  { group: 'Admissions', href: '/', label: 'Home', icon: House, built: true, blurb: 'Today at a glance: new leads, hot leads, sessions today.' },
  { group: 'Admissions', href: '/pipeline', label: 'Pipeline', icon: Kanban, built: true, blurb: 'Leads as cards in their stages, from New lead to Admitted.' },
  { group: 'Admissions', href: '/leads', label: 'Leads', icon: Users, built: true, blurb: '' },
  { group: 'Admissions', href: '/follow-ups', label: 'Follow-ups', icon: CalendarClock, built: true, blurb: 'The Day 1, 3, 7, 15 and 21 WhatsApp cycle for each lead.' },
  { group: 'Conversations', href: '/ai-calls', label: 'AI Calls', icon: PhoneCall, built: true, blurb: 'Every AI call with its transcript, length and outcome.' },
  { group: 'Conversations', href: '/inbox', label: 'Inbox', icon: Inbox, built: true, blurb: 'WhatsApp conversations, with take-over by a person.' },
  { group: 'Conversations', href: '/counselling', label: 'Counselling', icon: CalendarCheck, built: true, blurb: 'Counselling sessions and demo lectures.' },
  { group: 'Academics', href: '/courses', label: 'Courses', icon: GraduationCap, built: true, blurb: 'The courses and their batches.' },
  { group: 'Insights', href: '/reports', label: 'Reports', icon: BarChart3, built: true, blurb: 'What was done and what came of it. Shows work done, never a ranking of people.' },
  { group: 'Outreach', href: '/content', label: 'Content plan', icon: LayoutList, built: true, blurb: 'The words, videos and pictures of every message, by channel: written, reviewed and approved here. Nothing is sent from this screen.',
    children: CONTENT_CHANNELS.map((c) => ({ href: `/content/${c.key}`, label: c.label })) },
  { group: 'Outreach', href: '/campaigns', label: 'Campaign plan', icon: CalendarRange, built: true, blurb: 'How the Timeline is going: for each step, how many leads are waiting, done, skipped or held, and why. Read only.' },
  { group: 'Outreach', href: '/timeline', label: 'Timeline', icon: Workflow, built: true, blurb: 'Which message or call goes on which day, for each stage a lead is in. Simulated: nothing real is sent yet.' },
  { group: 'Outreach', href: '/tara', label: 'Tara', icon: Sparkles, built: true, blurb: 'Ask about your leads. Tara sees totals and first names only, and changes something only after you tap Approve.' },
  { group: 'Outreach', href: '/sending', label: 'Sending', icon: Send, built: true, roles: ['admin'], blurb: 'Real WhatsApp messages to your own test numbers only. Everyone else stays simulated.' },
  { group: 'Set-up', href: '/automations', label: 'Automations', icon: Zap, built: true, blurb: 'The call window, retry rules and demo speed.' },
  { group: 'Set-up', href: '/lead-sources', label: 'Lead sources', icon: Plug, built: true, blurb: 'Where leads come from, with each source\'s address and secret.' },
  { group: 'Set-up', href: '/team', label: 'Team', icon: UserCog, built: true, blurb: 'The people who can sign in, and what each may do.', roles: ['admin', 'manager'] },
];
