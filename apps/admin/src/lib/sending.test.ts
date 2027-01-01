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
