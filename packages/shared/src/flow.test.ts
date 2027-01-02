import { describe, expect, it } from 'vitest';
import { checkFlowSteps, describeStep, diffSteps, flowStageOf, sortSteps, type FlowStep } from './flow';

const s = (o: Partial<FlowStep> = {}): FlowStep => ({ stage: 'new_lead', day: 1, channel: 'whatsapp', label: 'Follow-up', ...o });

describe('checking a timeline', () => {
  it('accepts a normal one and an empty one', () => {
    expect(checkFlowSteps([s(), s({ day: 3 }), s({ channel: 'email', day: 4, label: 'Email' })])).toBeNull();
    expect(checkFlowSteps([])).toBeNull();
  });
  it('refuses anything that is not a list, or is too long', () => {
    expect(checkFlowSteps('x')?.field).toBe('steps'); expect(checkFlowSteps(null)?.field).toBe('steps');
    expect(checkFlowSteps(Array.from({ length: 81 }, (_, i) => s({ day: i % 60, label: `L${i}` })))?.message).toContain('at most 80');
    expect(checkFlowSteps(Array.from({ length: 80 }, (_, i) => s({ day: i % 60, label: `L${i}` })))).toBeNull();
  });
  it('says what is wrong with a step, and which one', () => {
    expect(checkFlowSteps([s({ stage: 'lost' as never })])).toEqual({ field: 'steps.0.stage', message: 'Choose one of the four stages' });
    expect(checkFlowSteps([s(), s({ channel: 'sms' as never, day: 2 })])?.field).toBe('steps.1.channel');
    expect(checkFlowSteps([s(), s({ channel: 'sms' as never, day: 2 })])?.message).toBe('Choose WhatsApp, AI call, email or RCS');
    expect(checkFlowSteps([s(), s({ channel: 'rcs', day: 2, label: 'Rcs hello' })])).toBeNull();
    expect(describeStep(s({ channel: 'rcs' }))).toContain('RCS');
    for (const day of [-1, 61, 1.5, '3' as never, NaN]) expect(checkFlowSteps([s({ day })])?.field).toBe('steps.0.day');
    expect(checkFlowSteps([s({ day: 0 })])).toBeNull(); expect(checkFlowSteps([s({ day: 60 })])).toBeNull();
    for (const label of ['', '   ', 'x'.repeat(41), 'bad\nname', 7 as never]) expect(checkFlowSteps([s({ label })])?.field).toBe('steps.0.label');
    expect(checkFlowSteps([s({ label: 'x'.repeat(40) })])).toBeNull();
    expect(checkFlowSteps([null])?.field).toBe('steps.0'); expect(checkFlowSteps([[1]])?.field).toBe('steps.0');
  });
  it('keeps the first AI call for the Automations screen', () => {
    expect(checkFlowSteps([s({ channel: 'ai_call', day: 0 })])?.message).toContain('Automations');
    expect(checkFlowSteps([s({ channel: 'ai_call', day: 0, stage: 'interested' })])).toBeNull();
    expect(checkFlowSteps([s({ channel: 'ai_call', day: 2 })])).toBeNull();
  });
  it('refuses the same step twice, ignoring case and spaces, but allows the same name on another day or channel', () => {
    expect(checkFlowSteps([s(), s({ label: ' FOLLOW-UP ' })])?.message).toContain('twice');
    expect(checkFlowSteps([s(), s({ day: 2 }), s({ channel: 'email' })])).toBeNull();
  });
});

describe('reading a timeline', () => {
  it('sorts by stage, day, channel, then name', () => {
    const list = [s({ stage: 'admitted', day: 0 }), s({ day: 7 }), s({ day: 1, channel: 'email', label: 'B' }), s({ day: 1, label: 'Z' }), s({ day: 1, label: 'A' })];
    expect(sortSteps(list).map((x) => `${x.stage}:${x.day}:${x.channel}:${x.label}`)).toEqual(
      ['new_lead:1:whatsapp:A', 'new_lead:1:whatsapp:Z', 'new_lead:1:email:B', 'new_lead:7:whatsapp:Follow-up', 'admitted:0:whatsapp:Follow-up']);
  });
  it('lists what was added and removed', () => {
    const d = diffSteps([s(), s({ day: 3 })], [s({ day: 3 }), s({ day: 7 })]);
    expect(d.added.map((x) => x.day)).toEqual([7]); expect(d.removed.map((x) => x.day)).toEqual([1]);
    expect(diffSteps([s()], [s({ label: ' follow-up ' })])).toEqual({ added: [], removed: [] });
  });
  it('maps a lead stage to a timeline stage, and gives Lost and Nurture none', () => {
    expect(flowStageOf('new_lead')).toBe('new_lead'); expect(flowStageOf('ai_calling')).toBe('new_lead'); expect(flowStageOf('qualified')).toBe('interested');
    expect(flowStageOf('counselling_booked')).toBe('counselling_booked'); expect(flowStageOf('admitted')).toBe('admitted');
    expect(flowStageOf('lost')).toBeNull(); expect(flowStageOf('nurture')).toBeNull(); expect(flowStageOf('nonsense')).toBeNull();
  });
  it('describes a step in a sentence', () => { expect(describeStep(s())).toBe('Awareness, Day 1: WhatsApp "Follow-up"'); });
});
