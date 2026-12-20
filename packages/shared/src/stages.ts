/** Pipeline stages, in order. "Lost" and "Nurture" sit outside the main run. */
export const STAGES = [
  { id: 'new_lead', label: 'New lead', order: 1, open: true },
  { id: 'ai_calling', label: 'AI calling', order: 2, open: true },
  { id: 'qualified', label: 'Qualified', order: 3, open: true },
  { id: 'counselling_booked', label: 'Counselling booked', order: 4, open: true },
  { id: 'admitted', label: 'Admitted', order: 5, open: false },
  { id: 'lost', label: 'Lost', order: 6, open: false },
  { id: 'nurture', label: 'Nurture', order: 7, open: true },
] as const;
export type StageId = (typeof STAGES)[number]['id'];
export const STAGE_IDS = STAGES.map((s) => s.id) as [StageId, ...StageId[]];
export const stageLabel = (id: StageId) => STAGES.find((s) => s.id === id)!.label;
/** Stages that no longer count against a counsellor's open-lead limit. */
export const CLOSED_STAGES: StageId[] = ['admitted', 'lost'];

export const TEMPERATURES = ['hot', 'warm', 'cool'] as const;
export type Temperature = (typeof TEMPERATURES)[number];

/** Moving a lead by hand to one of these stops automatic calls and WhatsApp messages for it (the database does it; the screens warn first). */
export const STAGES_THAT_STOP_AUTOMATION: StageId[] = ['counselling_booked', 'admitted', 'lost'];
