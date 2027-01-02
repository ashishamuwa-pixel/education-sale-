import { FLOW_CHANNELS, diffSteps, stepKey, type FlowChannel, type FlowStage, type FlowStep, type FlowStepStatus } from '@crm/shared/flow';

/** The day columns of the grid: every day any stage uses, in order, so a stage without a step on that day shows an empty cell. */
export const daysOf = (steps: FlowStep[]) => [...new Set(steps.map((s) => s.day))].sort((a, b) => a - b);

/** The steps of one stage on one day, in the order they go out. */
export const cell = (steps: FlowStep[], stage: FlowStage, day: number) =>
  steps.filter((s) => s.stage === stage && s.day === day).sort((a, b) => FLOW_CHANNELS.indexOf(a.channel) - FLOW_CHANNELS.indexOf(b.channel) || a.label.localeCompare(b.label));

export const countByChannel = (steps: FlowStep[]): Record<FlowChannel, number> => {
  const c: Record<FlowChannel, number> = { whatsapp: 0, ai_call: 0, email: 0, rcs: 0 };
  for (const s of steps) c[s.channel]++;
  return c;
};

/** Same steps, whatever the order or the spaces and capitals in the names. */
export const sameSteps = (a: FlowStep[], b: FlowStep[]) => {
  const d = diffSteps(a, b); return d.added.length === 0 && d.removed.length === 0 && a.length === b.length;
};

export const withoutStep = (steps: FlowStep[], s: FlowStep) => steps.filter((x) => stepKey(x) !== stepKey(s));

export const STATUS_LABEL: Record<FlowStepStatus, string> = { waiting: 'Waiting', held: 'Held', done: 'Done (simulated)', skipped: 'Skipped', cancelled: 'Cancelled' };
/** A finished step is "simulated" unless it was queued for a real send to one of the admin's test contacts. Every other status reads the same either way. */
export const stepStatusLabel = (status: FlowStepStatus, simulated: boolean): string => (status === 'done' && !simulated ? 'Done (real, to a test contact)' : STATUS_LABEL[status]);

