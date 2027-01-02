import { describe, expect, it } from 'vitest';
import { AUDIENCE_STAGES, MAX_AUDIENCE, audienceFilters, audienceProblem, describeAudience, parseAudienceList, percentHandled, startingAudience, statusLine, type CampaignItem } from './campaigns';

describe('the audience boxes', () => {
  it('start with every stage a campaign may go to, and the message language', () => {
    const a = startingAudience('hi');
    expect(a.stages).toEqual(['new_lead', 'ai_calling', 'qualified', 'nurture']); expect(AUDIENCE_STAGES.map((s) => s.id)).not.toContain('admitted');
    expect(a.languages).toEqual(['hi']); expect(a.courses).toEqual([]);
  });
  it('always send stages and languages, and the rest only when chosen', () => {
    expect(audienceFilters(startingAudience('en'))).toEqual({ stages: ['new_lead', 'ai_calling', 'qualified', 'nurture'], languages: ['en'] });
    const f = audienceFilters({ ...startingAudience('en'), courses: ['c1'], sources: ['website_form'], from: '2027-01-01', to: '2027-01-31' });
    expect(f).toMatchObject({ courses: ['c1'], sources: ['website_form'], createdFrom: '2027-01-01', createdTo: '2027-01-31' });
    expect(audienceFilters({ ...startingAudience('en'), from: 'soon' })).not.toHaveProperty('createdFrom');
  });
  it('say what is wrong before asking the server', () => {
    expect(audienceProblem({ ...startingAudience('en'), stages: [] })).toMatch(/stage/);
    expect(audienceProblem({ ...startingAudience('en'), languages: [] })).toMatch(/language/);
    expect(audienceProblem({ ...startingAudience('en'), from: '2027-02-01', to: '2027-01-01' })).toMatch(/first date/);
    expect(audienceProblem(startingAudience('en'))).toBeNull();
  });
});

describe('reading an uploaded list', () => {
  it('keeps phone numbers and email addresses, one per line or separated by commas, and drops repeats', () => {
    const r = parseAudienceList('phone,name,email\n9876543210,Asha Rao,asha@example.test\n+91 98765 43211;\nASHA@example.test\n\n9876543210');
    expect(r.values).toEqual(['9876543210', 'asha@example.test', '+91 98765 43211']);
    expect(r.ignored).toBe(4);                                   // the three header words and the name column: "phone", "name", "email", "Asha Rao"
  });
  it('ignores short numbers and text, and caps the list', () => {
    expect(parseAudienceList('12345\nhello').values).toEqual([]);
    const big = Array.from({ length: MAX_AUDIENCE + 5 }, (_, i) => `98${String(i).padStart(8, '0')}`).join('\n');
    const r = parseAudienceList(big); expect(r.values).toHaveLength(MAX_AUDIENCE); expect(r.tooMany).toBe(true);
    expect(parseAudienceList('').values).toEqual([]);
  });
});

describe('words for a campaign', () => {
  const item = (o: Partial<CampaignItem>): CampaignItem => ({ id: 'x', name: 'n', channel: 'whatsapp', status: 'draft', pausedReason: null, pacePerHour: 50, startAt: null, startedAt: null, finishedAt: null, createdAt: '2027-01-02T00:00:00Z',
    lastSentAt: null, audienceKind: 'filters', audience: {}, isSample: false, message: { id: 'm', name: 'Hello', status: 'approved', language: 'en', changed: false }, counts: { waiting: 0, done: 0, leftOut: 0, cancelled: 0, total: 0 }, ...o });
  it('describes an audience from its filters or its upload', () => {
    expect(describeAudience('upload', { entries: 1, unmatched: 0 })).toBe('An uploaded list of 1 entry');
    expect(describeAudience('upload', { entries: 1200, unmatched: 30 })).toBe('An uploaded list of 1,200 entries, 30 matched no lead');
    expect(describeAudience('filters', { stages: ['nurture'], languages: ['hi'], courses: ['c1'], sources: ['website_form'], createdFrom: '2027-01-01' }, (id) => (id === 'c1' ? 'CA' : undefined)))
      .toBe('Leads: Nurture · Hindi · CA · from Website form · came in from 2027-01-01');
    expect(describeAudience('filters', { stages: ['new_lead', 'qualified'], languages: ['en'] })).toBe('Leads: New lead, Qualified · English · any course');
  });
  it('counts how much of a campaign is handled', () => {
    expect(percentHandled({ waiting: 0, done: 0, leftOut: 0, cancelled: 0, total: 0 })).toBe(0);
    expect(percentHandled({ waiting: 5, done: 3, leftOut: 1, cancelled: 1, total: 10 })).toBe(50);
  });
  it('gives one line on where a campaign is', () => {
    expect(statusLine(item({}))).toMatch(/not started/);
    expect(statusLine(item({ status: 'paused', pausedReason: 'The message is no longer approved' }))).toBe('The message is no longer approved');
    expect(statusLine(item({ status: 'running' }))).toMatch(/nothing written down yet/);
    expect(statusLine(item({ status: 'done', finishedAt: '2027-01-02T05:00:00Z' }))).toMatch(/^Finished /);
  });
});

describe('what would really go out', () => {
  const r = (o: Partial<import('./campaigns').RealOutlook> = {}) => ({ supported: true, testListLeads: 3, switchOn: true, linkOk: true, serverLive: true, ...o });
  it('says RCS is always simulated and nothing without a test list contact is real', async () => {
    const { realNote } = await import('./campaigns');
    expect(realNote(r({ supported: false }), 10, 'rcs').headline).toMatch(/always simulated/);
    expect(realNote(r({ testListLeads: 0 }), 10, 'whatsapp').headline).toMatch(/None of these leads is on your test list/);
    expect(realNote(null, 10, 'whatsapp')).toEqual({ headline: '', cautions: [] });
  });
  it('says what would really be sent, and each reason it would not', async () => {
    const { realNote } = await import('./campaigns');
    expect(realNote(r(), 10, 'whatsapp')).toEqual({ headline: '3 of 10 leads would really be sent, to your own test contacts. The others are only written down as simulated.', cautions: [] });
    const n = realNote(r({ switchOn: false, serverLive: false, linkOk: false }), 1, 'email');
    expect(n.headline).toBe('3 of 1 lead are on your test list. The others are only written down as simulated.'); expect(n.cautions).toHaveLength(3);
    expect(n.cautions[0]).toMatch(/Email sending is switched off/); expect(n.cautions[1]).toMatch(/not in live mode for email/);
    expect(realNote(r({ linkOk: false }), 10, 'whatsapp').cautions).toEqual(['This message has no current Meta-approved template linked in Sending, so it will be simulated.']);
  });
  it('tells what became of the real messages in one line', async () => {
    const { realLine } = await import('./campaigns');
    expect(realLine({ queued: 0, sent: 0, delivered: 0, failed: 0, simulated: 0 })).toBe('None yet');
    expect(realLine({ queued: 2, sent: 1, delivered: 3, failed: 1, simulated: 1 })).toBe('2 waiting to go · 1 sent · 3 delivered · 1 not sent · 1 ended simulated');
    expect(realLine(undefined)).toBe('');
  });
});
