import { describe, expect, it } from 'vitest';
import { callTabs } from './call-tabs';

describe('the tabs on a call', () => {
  it('always has the transcript, and adds notes and outcome only when there is text for them', () => {
    expect(callTabs({ meetingNotes: null, outcomeAnalysis: null, summary: null }).map((t) => t.id)).toEqual(['transcript']);
    expect(callTabs({ meetingNotes: 'a', outcomeAnalysis: 'b', summary: null }).map((t) => t.id)).toEqual(['transcript', 'notes', 'outcome']);
  });
  it('uses the short summary as the outcome when nothing longer was kept', () => {
    expect(callTabs({ meetingNotes: null, outcomeAnalysis: null, summary: 'Reported by the AI during the call: hot' }).map((t) => t.label)).toEqual(['Call transcript', 'Call outcome']);
  });
});
