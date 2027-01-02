import { describe, expect, it } from 'vitest';
import { sendingState, type SendingData } from './sending';

const base = (o: Partial<SendingData>): Pick<SendingData, 'enabled' | 'server' | 'recipients'> => ({ enabled: true, recipients: [{ id: '1', channel: 'whatsapp', masked: '+91 •••• ••210', label: 'Me', createdAt: '2027-01-01' }], server: { mode: 'live', providerConfigured: true, webhookConfigured: true }, ...o });
describe('what sending means right now', () => {
  it('says off when the switch is off, whatever the server says', () => { expect(sendingState(base({ enabled: false })).tone).toBe('off'); });
  it('says nothing real can go while the server is in mock mode or Meta is not set up', () => {
    expect(sendingState(base({ server: { mode: 'mock', providerConfigured: true, webhookConfigured: true } })).tone).toBe('simulated');
    expect(sendingState(base({ server: { mode: 'live', providerConfigured: false, webhookConfigured: true } })).tone).toBe('simulated');
  });
  it('says real only when all three are true, and always says test numbers only', () => {
    const s = sendingState(base({})); expect(s.tone).toBe('live'); expect(s.title).toMatch(/test numbers only/); expect(s.text).toMatch(/Only the 1 number/);
  });
});

import { emailSendingState, leadEmailStatus } from './sending';
const mail = (o: Partial<Pick<SendingData, 'email' | 'emailServer' | 'recipients'>> = {}): Pick<SendingData, 'email' | 'emailServer' | 'recipients'> => ({
  email: { enabled: true, enabledAt: '2027-01-01', dailyCap: 20, sentToday: 0 },
  emailServer: { mode: 'live', providerConfigured: true, webhookConfigured: true, footerConfigured: true, unsubscribeConfigured: true },
  recipients: [{ id: '1', channel: 'email', masked: 'm•••@example.test', label: 'Me', createdAt: '2027-01-01' }, { id: '2', channel: 'whatsapp', masked: '+91 •••• ••210', label: 'Phone', createdAt: '2027-01-01' }], ...o });
describe('what email sending means right now', () => {
  it('says off when the switch is off, whatever the server says', () => { expect(emailSendingState(mail({ email: { enabled: false, enabledAt: null, dailyCap: 20, sentToday: 0 } })).tone).toBe('off'); });
  it('says nothing real can go while the server is in mock mode', () => {
    expect(emailSendingState(mail({ emailServer: { mode: 'mock', providerConfigured: true, webhookConfigured: true, footerConfigured: true, unsubscribeConfigured: true } })).tone).toBe('simulated');
  });
  it('names exactly what is missing on the server', () => {
    const s = emailSendingState(mail({ emailServer: { mode: 'live', providerConfigured: false, webhookConfigured: true, footerConfigured: false, unsubscribeConfigured: true } }));
    expect(s.tone).toBe('simulated'); expect(s.text).toMatch(/Resend key and sender address, your business footer/); expect(s.text).not.toMatch(/unsubscribe secret/);
  });
  it('says real only when everything is set, counts only email addresses, and always says test addresses only', () => {
    const s = emailSendingState(mail()); expect(s.tone).toBe('live'); expect(s.title).toMatch(/test addresses only/); expect(s.text).toMatch(/Only the 1 address below/);
  });
  it('does not count email addresses as WhatsApp numbers', () => {
    expect(sendingState({ enabled: true, server: { mode: 'live', providerConfigured: true, webhookConfigured: true }, recipients: mail().recipients }).text).toMatch(/Only the 1 number below/);
  });
});
describe('how a written email is shown on a lead', () => {
  it('says simulated for a simulation and for older records that carry no status', () => {
    expect(leadEmailStatus({ simulated: true, status: 'simulated' })).toEqual({ label: 'Simulated', tone: 'muted' });
    expect(leadEmailStatus({ simulated: true })).toEqual({ label: 'Simulated', tone: 'muted' });
  });
  it('follows a real email from waiting to delivered, and shows the bad endings plainly', () => {
    expect(leadEmailStatus({ simulated: false, status: 'queued' }).label).toBe('Waiting to send');
    expect(leadEmailStatus({ simulated: false, status: 'sending' }).label).toBe('Waiting to send');
    expect(leadEmailStatus({ simulated: false, status: 'sent' }).label).toBe('Sent');
    expect(leadEmailStatus({ simulated: false, status: 'sent', delivery: 'delivered' }).label).toBe('Delivered');
    expect(leadEmailStatus({ simulated: false, status: 'sent', delivery: 'bounced' })).toEqual({ label: 'Bounced', tone: 'bad' });
    expect(leadEmailStatus({ simulated: false, status: 'sent', delivery: 'complained' }).label).toBe('Reported as spam');
    expect(leadEmailStatus({ simulated: false, status: 'failed' }).label).toBe('Could not be delivered');
    expect(leadEmailStatus({ simulated: false, status: 'cancelled' }).label).toBe('Cancelled');
  });
});

import { carouselChecklist, carouselOutOfDate, metaWords, pictureChecklist, pictureShape, type TemplateCarousel } from './sending';

const car = (o: Partial<TemplateCarousel> = {}): TemplateCarousel => ({ id: 'c1', name: 'Our courses', status: 'approved', version: 3, linkedVersion: 3, width: 800, height: 800,
  cards: [{ text: 'Sample card one', buttons: ['Tell me more', 'Call me'] }, { text: 'Sample card two', buttons: ['Tell me more', 'Call me'] }], ...o });

describe('the carousel template checklist', () => {
  it('turns the CRM words into Meta variables', () => {
    expect(metaWords('Hi {first_name}, about {course}. {first_name}!')).toBe('Hi {{1}}, about {{2}}. {{1}}!');
    expect(metaWords('No variables')).toBe('No variables');
  });
  it('names the picture shape in plain words', () => {
    expect(pictureShape(800, 800)).toBe('square (800 by 800 pixels)');
    expect(pictureShape(1200, 628)).toMatch(/^wide/); expect(pictureShape(600, 900)).toMatch(/^tall/);
    expect(pictureShape(null, null)).toBe('the same shape on every card');
  });
  it('lists what to create at Meta: words, cards, buttons and the picture shape', () => {
    const c = carouselChecklist({ intro: 'Hello {first_name}, see {course}', carousel: car() })!;
    expect(c.intro).toBe('Hello {{1}}, see {{2}}');
    expect(c.steps.join(' ')).toMatch(/Marketing/); expect(c.steps.join(' ')).toMatch(/Carousel/);
    expect(c.steps.join(' ')).toContain('2 cards'); expect(c.steps.join(' ')).toContain('square (800 by 800 pixels)');
    expect(c.steps.join(' ')).toContain('2 quick-reply buttons on every card: "Tell me more" and "Call me"');
    expect(c.cards).toEqual([{ n: 1, text: 'Sample card one', buttons: ['Tell me more', 'Call me'] }, { n: 2, text: 'Sample card two', buttons: ['Tell me more', 'Call me'] }]);
  });
  it('says so when there are no buttons or one button, and has nothing for a plain message', () => {
    expect(carouselChecklist({ intro: 'x', carousel: car({ cards: [{ text: 'a', buttons: [] }, { text: 'b', buttons: [] }] }) })!.steps.join(' ')).toContain('No buttons on the cards.');
    expect(carouselChecklist({ intro: 'x', carousel: car({ cards: [{ text: 'a', buttons: ['Yes'] }, { text: 'b', buttons: ['Yes'] }] }) })!.steps.join(' ')).toContain('1 quick-reply button on every card: "Yes".');
    expect(carouselChecklist({ intro: 'x', carousel: null })).toBeNull();
  });
  it('is out of date only for a linked carousel message whose link is no longer valid', () => {
    expect(carouselOutOfDate({ linkName: 'a', linkValid: false, carousel: car() })).toBe(true);
    expect(carouselOutOfDate({ linkName: 'a', linkValid: true, carousel: car() })).toBe(false);
    expect(carouselOutOfDate({ linkName: null, linkValid: null, carousel: car() })).toBe(false);
    expect(carouselOutOfDate({ linkName: 'a', linkValid: false, carousel: null })).toBe(false);
  });
});

describe('the picture template checklist', () => {
  it('lists what to create at Meta for a message with a picture', () => {
    const c = pictureChecklist({ intro: 'Hello {first_name}, see {course}', picture: { id: 'p1', name: 'Campus', width: 1200, height: 628 } })!;
    expect(c.intro).toBe('Hello {{1}}, see {{2}}');
    expect(c.steps.join(' ')).toMatch(/Header type: Image/); expect(c.steps.join(' ')).toContain('"Campus"'); expect(c.steps.join(' ')).toContain('wide (1200 by 628 pixels)');
    expect(c.steps).toHaveLength(4);
  });
  it('has nothing for a message without a picture', () => { expect(pictureChecklist({ intro: 'x', picture: null })).toBeNull(); });
});
