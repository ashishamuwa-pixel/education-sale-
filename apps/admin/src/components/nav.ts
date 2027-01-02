import { BarChart3, CalendarCheck, CalendarClock, GraduationCap, House, Inbox, Kanban, PhoneCall, Plug, MessageSquareText, Sparkles, Send, Video, UserCog, Users, Workflow, Zap, type LucideIcon } from 'lucide-react';

/** The owner asked (2 Jan 2027) for the Sales automation screens to be hidden until a change is decided. Nothing was deleted: the screens, the server code and the database are all still there.
 *  Set this to true to bring the menu entries, the screens and the lead's Flow tab back. */
export const SALES_AUTOMATION_SHOWN = false;

export type NavGroup = 'Admissions' | 'Conversations' | 'Academics' | 'Insights' | 'Sales automation' | 'Set-up';

/** The sidebar. Entries are listed in group order; the sidebar draws a heading wherever the group changes. `built` is false for screens that come in later steps: they open a clear "not built yet" page. */
export const NAV: { group: NavGroup; href: string; label: string; icon: LucideIcon; built: boolean; blurb: string; /** Shown only to these roles. */ roles?: ('admin' | 'manager' | 'counsellor')[] }[] = [
  { group: 'Admissions', href: '/', label: 'Home', icon: House, built: true, blurb: 'Today at a glance: new leads, hot leads, sessions today.' },
  { group: 'Admissions', href: '/pipeline', label: 'Pipeline', icon: Kanban, built: true, blurb: 'Leads as cards in their stages, from New lead to Admitted.' },
  { group: 'Admissions', href: '/leads', label: 'Leads', icon: Users, built: true, blurb: '' },
  { group: 'Admissions', href: '/follow-ups', label: 'Follow-ups', icon: CalendarClock, built: true, blurb: 'The Day 1, 3, 7, 15 and 21 WhatsApp cycle for each lead.' },
  { group: 'Conversations', href: '/ai-calls', label: 'AI Calls', icon: PhoneCall, built: true, blurb: 'Every AI call with its transcript, length and outcome.' },
  { group: 'Conversations', href: '/inbox', label: 'Inbox', icon: Inbox, built: true, blurb: 'WhatsApp conversations, with take-over by a person.' },
  { group: 'Conversations', href: '/counselling', label: 'Counselling', icon: CalendarCheck, built: true, blurb: 'Counselling sessions and demo lectures.' },
  { group: 'Academics', href: '/courses', label: 'Courses', icon: GraduationCap, built: true, blurb: 'The courses and their batches.' },
  { group: 'Insights', href: '/reports', label: 'Reports', icon: BarChart3, built: true, blurb: 'What was done and what came of it. Shows work done, never a ranking of people.' },
  { group: 'Sales automation', href: '/timeline', label: 'Timeline', icon: Workflow, built: true, blurb: 'Which message or call goes on which day, for each stage a lead is in. Simulated: nothing real is sent yet.' },
  { group: 'Sales automation', href: '/messages', label: 'Messages', icon: MessageSquareText, built: true, blurb: 'The words of each WhatsApp and email step: written, reviewed and approved here. Nothing is sent yet.' },
  { group: 'Sales automation', href: '/videos', label: 'Videos', icon: Video, built: true, blurb: 'Videos for WhatsApp messages: added, reviewed and approved here. A message can carry one approved video.' },
  { group: 'Sales automation', href: '/tara', label: 'Tara', icon: Sparkles, built: true, blurb: 'Ask about your leads. Tara sees totals and first names only, and changes something only after you tap Approve.' },
  { group: 'Sales automation', href: '/sending', label: 'Sending', icon: Send, built: true, roles: ['admin'], blurb: 'Real WhatsApp messages to your own test numbers only. Everyone else stays simulated.' },
  { group: 'Set-up', href: '/automations', label: 'Automations', icon: Zap, built: true, blurb: 'The call window, retry rules and demo speed.' },
  { group: 'Set-up', href: '/lead-sources', label: 'Lead sources', icon: Plug, built: true, blurb: 'Where leads come from, with each source\'s address and secret.' },
  { group: 'Set-up', href: '/team', label: 'Team', icon: UserCog, built: true, blurb: 'The people who can sign in, and what each may do.', roles: ['admin', 'manager'] },
];

/** What the menu, the search box and the phone tabs offer: everything, except Sales automation while it is hidden. */
export const VISIBLE_NAV = NAV.filter((n) => SALES_AUTOMATION_SHOWN || n.group !== 'Sales automation');
