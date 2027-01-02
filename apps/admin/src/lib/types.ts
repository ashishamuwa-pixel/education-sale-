import type { StageId, Temperature } from '@crm/shared/stages';
import type { FlowChannel, FlowStage, FlowStep, FlowStepStatus } from '@crm/shared/flow';
import type { MessageChannel, MessageLanguage, MessageStatus as LibraryStatus } from '@crm/shared/messages';

export interface Me {
  id: string; name: string; role: 'admin' | 'manager' | 'counsellor'; isSample: boolean;
  business: { name: string; isSample: boolean; demoSpeed: boolean; duplicateTestUntil: string | null; footerText: string };
  engineMode: 'mock' | 'live' | 'pull' | 'bolify';
}
export interface Lead {
  id: string; name: string; phone: string; phoneMasked: boolean; email: string | null; language: 'en' | 'hi' | 'mr' | null; source: string;
  stage: StageId; temperature: Temperature | null; ownerId: string | null; ownerName: string | null; takenOverBy: string | null; takenOverByName: string | null; optedOutAt?: string | null; emailOptedOutAt?: string | null;
  takenOverAt: string | null; callAttempts: number; lastCallAt: string | null; lastCallOutcome: string | null; lastCallDurationSec: number | null;
  nextStep: string | null; enquiry: { message?: string; course?: string } | null; lastActivityAt: string; isSample: boolean; createdAt: string;
  courseId: string | null; courseName: string | null; courseCode: string | null;
}
export interface LeadList { items: Lead[]; total: number; page: number; pageSize: number; stageCounts: Record<string, number> }
export interface Call { id: string; attempt: number; status: 'in_progress' | 'answered' | 'not_answered' | 'failed'; outcome: string | null; temperature: Temperature | null; language: string | null;
  startedAt: string | null; endedAt: string | null; durationSec: number | null; transcript: string | null; summary: string | null; simulated: boolean }
export type MessageStatus = 'queued' | 'sending' | 'sent' | 'failed';
export interface Message {
  id: string; direction: 'in' | 'out'; template: string | null; body: string; sender: 'automation' | 'lead' | 'human'; senderName?: string | null;
  status?: MessageStatus; error?: string | null; canRetry?: boolean; meta: Record<string, unknown>; simulated: boolean; at: string;
}
export interface TimelineItem { id: string; kind: string; actorName: string; title: string; body: string | null; at: string }
export interface Session { id: string; kind: 'counselling' | 'demo_lecture'; startsAt: string; durationMin: number; status: string; bookedVia: string; simulated: boolean; note: string | null; counsellorId: string | null; counsellorName: string | null; courseName: string | null }
export interface Cycle { startedAt: string; closedAt: string | null; closeReason: string | null; lastDaySent: number | null; repliedAt: string | null }
export interface LeadNote { id: string; authorName: string; body: string; isSample: boolean; at: string }
export interface LeadTodo { id: string; kind: 'call' | 'whatsapp' | 'other'; body: string; dueAt: string; status: 'open' | 'done' | 'cancelled'; createdByName: string; closedByName: string | null; closedAt: string | null; isSample: boolean }
export interface MergedLead { id: string; name: string; courseName: string | null; stage: StageId; isSample: boolean; mergedAt: string; mergedByName: string | null }
export interface MergedInto { intoId: string; intoName: string; mergedAt: string; mergedByName: string | null }
export interface MergeCandidate { id: string; name: string; courseName: string | null; stage: StageId; ownerName: string | null; phone: string; isSample: boolean; samePhone: boolean; createdAt: string }
/** One Timeline step and how its leads are getting on (GET /flow/campaign-plan). Counts and the server's own reason text only. */
export interface CampaignRow {
  stage: FlowStage; day: number; channel: FlowChannel; label: string; onTimeline: boolean;
  leads: number; waiting: number; held: number; done: number; skipped: number; cancelled: number; doneSimulated: number; doneReal: number;
  nextDueAt: string | null;
  reasons: { status: 'held' | 'skipped' | 'cancelled'; note: string; count: number }[];
}
export interface CampaignData {
  enabled: boolean; enabledAt: string | null; scope: 'all' | 'own'; leadsOnPlan: number; leadsActive: number;
  totals: { waiting: number; held: number; done: number; skipped: number; cancelled: number; doneReal: number; doneSimulated: number };
  steps: CampaignRow[];
}
export interface FlowLeadStep { id: string; planNo: number; stage: FlowStage; day: number; channel: FlowChannel; label: string; dueAt: string; status: FlowStepStatus; note: string | null; doneAt: string | null; simulated: boolean }
/** An email the Timeline wrote down for a lead. Simulated: nothing was sent. */
export interface LeadEmail { id: string; subject: string; body: string; language: 'en' | 'hi' | 'mr'; simulated: boolean; status?: 'simulated' | 'queued' | 'sending' | 'sent' | 'failed' | 'cancelled'; delivery?: 'sent' | 'delivered' | 'bounced' | 'complained' | 'failed' | null; sentAt?: string | null; at: string }
export interface LeadProfile { lead: Lead; calls: Call[]; messages: Message[]; timeline: TimelineItem[]; sessions: Session[]; cycle: Cycle | null; notes: LeadNote[]; todos: LeadTodo[];
  flow: { on: boolean; steps: FlowLeadStep[] }; emails?: LeadEmail[];
  merged: MergedInto | null; mergedLeads: MergedLead[] }
export type TodoTab = 'overdue' | 'today' | 'upcoming' | 'done';
export interface TodoItem { id: string; leadId: string; leadName: string; leadStage: StageId; leadIsSample: boolean; courseName: string | null; ownerName: string | null; kind: LeadTodo['kind']; body: string;
  dueAt: string; status: LeadTodo['status']; createdByName: string; closedByName: string | null; closedAt: string | null }
export interface TodoList { items: TodoItem[]; total: number; page: number; pageSize: number; counts: { all: number; overdue: number; today: number; upcoming: number; done: number } }
export interface Assignee { id: string; name: string; role: string; isSample: boolean; atLimit: boolean }
export interface AssignResult { changed: number; unchanged: number; blocked: number }
export interface Filters { courses: { id: string; name: string; code: string }[]; people: { id: string; name: string; role: string }[] }

export interface PipelineColumn { stage: StageId; total: number; cards: Lead[] }
export interface PipelineData { columns: PipelineColumn[]; cardsPerColumn: number }
export interface CallRow { id: string; leadId: string; leadName: string; leadStage: StageId; leadIsSample: boolean; courseName: string | null; attempt: number;
  status: 'answered' | 'not_answered' | 'failed' | 'in_progress'; outcome: string | null; temperature: Temperature | null; language: string | null; startedAt: string | null;
  endedAt: string | null; durationSec: number | null; summary: string | null; transcript: string | null; recordingUrl: string | null;
  /** Bolify's own log of the call. Empty when the call did not come with it. */
  meetingNotes: string | null; outcomeAnalysis: string | null; sentiment: 'hot' | 'warm' | 'cold' | 'negative' | null; aiScore: number | null; simulated: boolean }
export interface CallsList { items: CallRow[]; total: number; page: number; pageSize: number;
  summary: { calls: number; answered: number; avgDurationSec: number; hot: number; leads: number; simulated: number };
  /** How AI calling is set up on the server: the mode and, for Bolify, which settings are missing (names only). */
  engine?: { mode: 'mock' | 'live' | 'pull' | 'bolify'; ready: boolean; missing: string[] } }

export type InboxTab = 'all' | 'unread' | 'needs_reply' | 'with_person';
export interface InboxItem {
  leadId: string; name: string; phone: string; phoneMasked: boolean; stage: StageId; temperature: Temperature | null; isSample: boolean; courseName: string | null;
  ownerId: string | null; ownerName: string | null; takenOverBy: string | null; takenOverByName: string | null; unread: number;
  last: { direction: 'in' | 'out'; sender: 'automation' | 'lead' | 'human'; preview: string; template: string | null; status: MessageStatus; at: string };
}
export interface InboxList { items: InboxItem[]; total: number; page: number; pageSize: number; counts: { all: number; unread: number; needsReply: number; withPerson: number } }
export type ComposeBlock = 'opted_out' | 'not_taken_over' | 'someone_else' | 'window_closed';
export interface Thread {
  lead: { id: string; name: string; phone: string; phoneMasked: boolean; stage: StageId; temperature: Temperature | null; isSample: boolean; courseName: string | null; ownerName: string | null; takenOverBy: string | null; takenOverByName: string | null };
  messages: Message[];
  compose: { canSend: boolean; blockedBy: ComposeBlock | null; canTakeOver: boolean; windowClosesAt: string | null; outsideHours: boolean; hours: { start: string; end: string } | null };
}

export type FollowUpTab = 'all' | 'running' | 'replied' | 'booked' | 'no_reply' | 'stopped';
export type FollowUpState = Exclude<FollowUpTab, 'all'>;
export interface FollowUpItem {
  cycleId: string; leadId: string; name: string; stage: StageId; isSample: boolean; courseName: string | null; ownerName: string | null; takenOverByName: string | null;
  state: FollowUpState; startedAt: string; lastDaySent: number; lastSentAt: string | null; repliedAt: string | null; closedAt: string | null; closeReason: string | null;
  simulated: boolean; demoSpeed: boolean;
  /** Only for a running cycle. The time is "expected": it comes from the standard schedule, the engine owns the real clock. */
  next: { kind: 'day'; day: number; at: string } | { kind: 'close'; at: string } | null;
}
export interface FollowUpList {
  items: FollowUpItem[]; total: number; page: number; pageSize: number; days: number; demoSpeed: boolean;
  counts: Record<FollowUpTab, number>;
}

export type SessionKind = 'counselling' | 'demo_lecture';
export type CounsellingTab = 'all' | 'upcoming' | 'today' | 'needs_outcome' | 'completed' | 'no_show' | 'cancelled';
/** `state` is what a person sees: an open session whose time has passed is "needs_outcome". */
export type SessionState = 'upcoming' | 'needs_outcome' | 'completed' | 'no_show' | 'cancelled';
export interface CounsellingItem {
  id: string; leadId: string; name: string; stage: StageId; isSample: boolean; kind: SessionKind; startsAt: string; durationMin: number; status: string; state: SessionState;
  bookedVia: string; simulated: boolean; note: string | null; counsellorId: string | null; counsellorName: string | null; courseName: string | null; leadOwnerId: string | null;
}
export interface CounsellingList { items: CounsellingItem[]; total: number; page: number; pageSize: number; days: number; counts: Record<CounsellingTab, number> }
export interface BookResult { id: string; moved: boolean; clash: boolean }

export type BatchMode = 'online' | 'offline' | 'hybrid';
export type BatchLanguage = 'en' | 'hi' | 'mr';
/** A batch's start date and seats are empty until someone enters them: the screen says "Not set", never a made-up value. */
export interface BatchItem { id: string; name: string; mode: BatchMode | null; language: BatchLanguage | null; startsOn: string | null; seats: number | null; active: boolean; isSample: boolean }
export interface CourseItem {
  id: string; code: string; name: string; aliases: string[]; brochureUrl: string | null; active: boolean; sortOrder: number; isSample: boolean;
  leads: number; inProgress: number; admitted: number; batches: BatchItem[];
}
export interface CourseList { items: CourseItem[]; counts: { all: number; active: number; inactive: number } }

export type SourceKind = 'meta_lead_ads' | 'website_form' | 'whatsapp_click_to_chat' | 'google_business_profile' | 'csv_import';
export interface SourceItem {
  id: string; kind: SourceKind; label: string; active: boolean; courseId: string | null; courseName: string | null; isSample: boolean; createdAt: string;
  /** The path (or full address when the server knows its public address) leads are posted to. Null for a CSV source. */
  address: string | null; leads30d: number; qualifiedPct: number; lastLead: string | null;
  arrivals30d: { created: number; duplicate: number; refused: number; invalid: number };
}
/** Shown once, when a source is made or its secret is changed. */
export interface SourceSecret { id: string; secret: string; address?: string | null }
export interface ImportResult { created: number; duplicate: number; invalid: number; invalidRows: number[] }

export interface FunnelRow { leads: number; qualified: number; booked: number; admitted: number }
export interface SessionCounts { notClosed: number; completed: number; noShow: number; cancelled: number }
export interface TeamRow {
  id: string; name: string; role: 'admin' | 'manager' | 'counsellor'; isSample: boolean; suspended: boolean;
  messagesSent: number; stageMoves: number; takeOvers: number; sessionsBooked: number; sessionsCompleted: number; noShows: number; openLeads: number;
}
export interface ReportData {
  range: { from: string; to: string };
  tiles: { newLeads: number; callsMade: number; callsAnswered: number; sessionsCompleted: number; admissions: number };
  funnel: { arrived: number; aiCalling: number; qualified: number; counsellingBooked: number; admitted: number; lost: number; nurture: number };
  bySource: ({ source: string } & FunnelRow)[];
  byCourse: ({ id: string; code: string; name: string; active: boolean } & FunnelRow)[];
  noCourse: FunnelRow | null;
  calls: { total: number; answered: number; notAnswered: number; failed: number; inProgress: number; avgAnsweredSec: number | null;
    outcomes: Record<string, number>; temperatures: Record<string, number>; firstCall: { leads: number; withoutCall: number; medianMinutes: number | null } };
  messages: { byAutomation: number; byPerson: number; replies: number };
  cycles: { started: number; stillOpen: number; replied: number; booked: number; silent: number; takenOver: number; stageChanged: number };
  sessions: { counselling: SessionCounts; demo_lecture: SessionCounts };
  team: TeamRow[];
  notes: { sampleLeads: number; simulatedCalls: number; simulatedMessages: number };
}

export type NotificationKind = 'hot_lead' | 'lead_replied' | 'counselling_booked' | 'slot_change_requested' | 'handoff_failed' | 'message_failed' | 'lead_assigned' | 'lead_merged';
export interface HomeNotification { id: string; kind: NotificationKind; title: string; body: string | null; createdAt: string; leadId: string | null; leadVisible: boolean }
export interface HomeSession { id: string; kind: SessionKind; startsAt: string; durationMin: number; status: string; needsOutcome: boolean; simulated: boolean; leadId: string; leadName: string; leadIsSample: boolean; counsellorName: string | null }
export interface HomeData {
  today: string;
  tiles: { newToday: number; hotWaiting: number; sessionsToday: number; waitingReply: number; sessionsToClose: number; todosDue: number; todosOverdue: number };
  stages: { stage: StageId; count: number }[];
  sessions: HomeSession[];
  notifications: { unread: number; items: HomeNotification[] };
  automation: { callsMade: number; callsAnswered: number; messagesSent: number; cyclesRunning: number } | null;
  notes: { sampleLeads: number; simulatedCalls: number; simulatedMessages: number };
}

/** One India week (starting Monday): leads that arrived, and how many of them are now Qualified or further. */
export interface WeeklyPoint { weekStart: string; leads: number; reached: number }

export interface AutomationRulesData { callWindow: { start: string; end: string }; firstCallDelayMinutes: number; retries: { max: number; spanHours: number } }
export interface AutomationsData {
  settings: AutomationRulesData & { demoSpeed: boolean };
  fixed: { followUpDays: number[]; silenceCloseDays: number; languages: string[] };
  canEdit: boolean;
  canChangeSpeed: boolean;
  /** Duplicate test mode: until when repeat enquiries become new leads (null = off). Only an admin can change it. */
  duplicateTest: { until: string | null };
  canSetTestMode: boolean;
  /** Managers and admins only. */
  engine: { engine: 'simulated' | 'live'; whatsapp: 'simulated' | 'live'; handoffs: { waiting: number; failed: number } } | null;
}

export interface TeamPerson { id: string; name: string; role: 'admin' | 'manager' | 'counsellor'; active: boolean; isSample: boolean; createdAt: string }
export interface TeamData { people: TeamPerson[]; me: string; canEdit: boolean; canInvite: boolean }

export type AttemptStatus = 'queued' | 'sending' | 'submitted' | 'in_progress' | 'completed' | 'failed' | 'retry_pending' | 'cancelled';
/** One AI call REQUEST made through Bolify. The phone number arrives masked unless the signed-in person owns the lead. */
export interface CallAttempt { id: string; leadId: string; leadName: string; leadIsSample: boolean; phone: string; phoneMasked: boolean; provider: string; attempt: number; status: AttemptStatus;
  scheduledAt: string; requestedAt: string | null; result: string | null; failureReason: string | null; updatedAt: string }
export interface CallAttemptsList { items: CallAttempt[]; total: number; page: number; pageSize: number;
  summary: { total: number; queued: number; submitted: number; completed: number; failed: number; cancelled: number } }

/** The automation timeline (step 1: everything is simulated, nothing is sent). */
export interface FlowData {
  enabled: boolean; enabledAt: string | null; simulated: true; demoSpeed: boolean;
  firstCall: { delayMinutes: number; callWindow: { start: string; end: string } };
  steps: FlowStep[]; limits: { maxSteps: number; maxDay: number; labelMax: number }; canEdit: boolean;
}

/** The message library (step 2: words only, nothing is sent). */
export interface MessageItem {
  id: string; channel: MessageChannel; stage: FlowStage; name: string; language: MessageLanguage; courseId: string | null; courseName: string | null; subject: string | null; parts: string[];
  status: LibraryStatus; version: number; isSample: boolean; createdByName: string | null; updatedBy: string | null; updatedByName: string | null; updatedAt: string;
  approvedByName: string | null; approvedAt: string | null; warnings: string[];
  /** The video this WhatsApp message carries, if any. */
  video: { id: string; name: string | null; status: LibraryStatus } | null;
  /** The tap-reply buttons of an RCS message (empty for every other channel). */
  buttons: string[];
  /** The one picture this WhatsApp or RCS message carries, if any (never together with a video or a carousel). */
  picture: { id: string; name: string | null; width: number | null; height: number | null } | null;
  /** The carousel this WhatsApp message carries, if any (never together with a video). */
  carousel: { id: string; name: string | null; status: LibraryStatus; cards: number } | null;
}
export interface PlanStep { stage: FlowStage; day: number; channel: MessageChannel; label: string }
export interface MessagesData {
  items: MessageItem[];
  coverage: { language: MessageLanguage; steps: number; covered: number; missing: { stage: FlowStage; channel: MessageChannel; label: string }[] }[];
  steps: { stage: FlowStage; channel: MessageChannel; label: string }[];
  /** Every WhatsApp, email and RCS step of the Timeline with its day: the Content plan shows one card for each. */
  plan: PlanStep[];
  courses: { id: string; name: string; code: string }[]; videos: { id: string; name: string; status: LibraryStatus }[];
  carousels: { id: string; name: string; status: LibraryStatus }[];
  /** The picture shelf, for the Picture picker on a message. */
  pictures: { id: string; name: string; width: number; height: number }[];
  canEdit: boolean; aiAvailable: boolean; limits: { nameMax: number; whatsappParts: number; partMax: number; subjectMax: number; bodyMax: number };
}
/** Videos for WhatsApp messages (step 7a). The file itself never comes with the list. */
export interface VideoItem {
  id: string; name: string; courseId: string | null; courseName: string | null; fileName: string; sizeBytes: number; status: LibraryStatus; version: number; isSample: boolean;
  createdByName: string | null; updatedBy: string | null; updatedByName: string | null; updatedAt: string; approvedByName: string | null; approvedAt: string | null;
  /** How many library messages carry this video. */
  usedBy: number;
}
export interface VideosData {
  items: VideoItem[]; courses: { id: string; name: string; code: string }[]; canEdit: boolean;
  limits: { maxFileBytes: number; spaceBytes: number; usedBytes: number };
}
/** Pictures and carousels for WhatsApp messages (step 7b). A picture's file never comes with the list: it is fetched on its own, signed in. */
export interface PictureItem { id: string; name: string; fileName: string; mime: 'image/jpeg' | 'image/png'; width: number; height: number; sizeBytes: number; isSample: boolean; createdAt: string; usedBy: number }
export interface CarouselCardItem { imageId: string; text: string; buttons: string[] }
export interface CarouselItem {
  id: string; name: string; courseId: string | null; courseName: string | null; status: LibraryStatus; version: number; isSample: boolean;
  createdByName: string | null; updatedBy: string | null; updatedByName: string | null; updatedAt: string; approvedByName: string | null; approvedAt: string | null;
  /** How many library messages carry this carousel. */
  usedBy: number; cards: CarouselCardItem[];
}
export interface CarouselsData {
  items: CarouselItem[]; images: PictureItem[]; courses: { id: string; name: string; code: string }[]; canEdit: boolean;
  limits: { minCards: number; maxCards: number; textMax: number; buttonMax: number; maxButtons: number; nameMax: number; maxFileBytes: number; spaceBytes: number; usedBytes: number };
}
export interface AiDraft { subject: string | null; parts: string[]; warnings: string[]; draftOnly: true }
