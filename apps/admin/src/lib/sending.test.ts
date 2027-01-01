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
