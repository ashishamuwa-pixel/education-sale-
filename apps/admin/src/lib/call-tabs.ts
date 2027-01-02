import type { CallRow } from './types';

export type CallTabId = 'transcript' | 'notes' | 'outcome';

/** The tabs a call has something to show in. Its own summary (the AI's short report, or an older call) stands in for the outcome when nothing longer was kept. */
export function callTabs(c: Pick<CallRow, 'meetingNotes' | 'outcomeAnalysis' | 'summary'>): { id: CallTabId; label: string }[] {
  const tabs: { id: CallTabId; label: string }[] = [{ id: 'transcript', label: 'Call transcript' }];
  if (c.meetingNotes) tabs.push({ id: 'notes', label: 'Meeting notes' });
  if (c.outcomeAnalysis || c.summary) tabs.push({ id: 'outcome', label: 'Call outcome' });
  return tabs;
}
