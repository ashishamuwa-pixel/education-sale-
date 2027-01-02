/**
 * The automation timeline: one schedule for the whole business that says which channel goes on which day for each stage a lead is in.
 * The database (public.save_flow_timeline) is the real check; this is the same check written once for the API and the screen,
 * so a mistake is explained before anything is saved. A test keeps the two in step.
 */
export const FLOW_STAGES = ['new_lead', 'interested', 'counselling_booked', 'admitted'] as const;
export type FlowStage = (typeof FLOW_STAGES)[number];
export const FLOW_STAGE_LABEL: Record<FlowStage, string> = { new_lead: 'New lead', interested: 'Interested', counselling_booked: 'Counselling booked', admitted: 'Admitted' };
export const FLOW_STAGE_HINT: Record<FlowStage, string> = {
  new_lead: 'From the first call until the lead shows interest',
  interested: 'Said yes, or the call found them interested',
  counselling_booked: 'A counselling session is booked',
  admitted: 'Sales messages stop after the welcome',
};
export const FLOW_CHANNELS = ['whatsapp', 'ai_call', 'email', 'rcs'] as const;
export type FlowChannel = (typeof FLOW_CHANNELS)[number];
export const FLOW_CHANNEL_LABEL: Record<FlowChannel, string> = { whatsapp: 'WhatsApp', ai_call: 'AI call', email: 'Email', rcs: 'RCS' };
export const FLOW_LIMITS = { maxSteps: 80, maxDay: 60, labelMax: 40 } as const;

export interface FlowStep { stage: FlowStage; day: number; channel: FlowChannel; label: string }
export type FlowStepStatus = 'waiting' | 'held' | 'done' | 'skipped' | 'cancelled';

/** The lead's stage as the timeline sees it. Lost and Nurture have no steps: nothing more is planned for them. */
export function flowStageOf(leadStage: string): FlowStage | null {
  switch (leadStage) {
    case 'new_lead': case 'ai_calling': return 'new_lead';
    case 'qualified': return 'interested';
    case 'counselling_booked': return 'counselling_booked';
    case 'admitted': return 'admitted';
    default: return null;
  }
}

/** Steps in reading order: by stage, then day, then channel, then name. */
export function sortSteps<T extends FlowStep>(steps: T[]): T[] {
  const order = (s: FlowStep) => [FLOW_STAGES.indexOf(s.stage), s.day, FLOW_CHANNELS.indexOf(s.channel)] as const;
  return [...steps].sort((a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a.label.localeCompare(b.label); });
}

export const stepKey = (s: FlowStep) => `${s.stage}|${s.day}|${s.channel}|${s.label.trim().toLowerCase()}`;

/** The first thing wrong with this timeline, in plain words, with the field it belongs to; null when it is fine. */
export function checkFlowSteps(steps: unknown): { field: string; message: string } | null {
  if (!Array.isArray(steps)) return { field: 'steps', message: 'Send the timeline as a list of steps' };
  if (steps.length > FLOW_LIMITS.maxSteps) return { field: 'steps', message: `The timeline can hold at most ${FLOW_LIMITS.maxSteps} steps` };
  const seen = new Set<string>();
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i] as Partial<FlowStep> | null;
    const f = (name: string) => `steps.${i}.${name}`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return { field: `steps.${i}`, message: 'Each step needs a stage, a day, a channel and a name' };
    if (!FLOW_STAGES.includes(s.stage as FlowStage)) return { field: f('stage'), message: 'Choose one of the four stages' };
    if (!FLOW_CHANNELS.includes(s.channel as FlowChannel)) return { field: f('channel'), message: 'Choose WhatsApp, AI call, email or RCS' };
    if (typeof s.day !== 'number' || !Number.isInteger(s.day) || s.day < 0 || s.day > FLOW_LIMITS.maxDay) return { field: f('day'), message: `The day must be a whole number from 0 to ${FLOW_LIMITS.maxDay}` };
    const label = typeof s.label === 'string' ? s.label.trim() : '';
    // eslint-disable-next-line no-control-regex
    if (label.length < 1 || label.length > FLOW_LIMITS.labelMax || /[\u0000-\u001f\u007f]/.test(label)) return { field: f('label'), message: `Each step needs a name of 1 to ${FLOW_LIMITS.labelMax} characters` };
    if (s.stage === 'new_lead' && s.day === 0 && s.channel === 'ai_call') return { field: f('channel'), message: 'The first AI call is set on the Automations screen, not here' };
    const key = stepKey(s as FlowStep);
    if (seen.has(key)) return { field: f('label'), message: `The same step is listed twice: ${label}, day ${s.day}` };
    seen.add(key);
  }
  return null;
}

/** What changed between two timelines, for the confirmation before saving. */
export function diffSteps(before: FlowStep[], after: FlowStep[]): { added: FlowStep[]; removed: FlowStep[] } {
  const b = new Set(before.map(stepKey)), a = new Set(after.map(stepKey));
  return { added: after.filter((s) => !b.has(stepKey(s))), removed: before.filter((s) => !a.has(stepKey(s))) };
}

/** A step as a short sentence, for lists and confirmations. */
export const describeStep = (s: FlowStep) => `${FLOW_STAGE_LABEL[s.stage]}, Day ${s.day}: ${FLOW_CHANNEL_LABEL[s.channel]} "${s.label}"`;
