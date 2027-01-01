/** What GET /sending returns. Numbers arrive masked; the server never sends a full number to the browser. */
export interface TestRecipient { id: string; channel: 'whatsapp'; masked: string; label: string; createdAt: string }
export interface TemplateLinkRow {
  id: string; name: string; stage: 'new_lead' | 'interested' | 'counselling_booked' | 'admitted'; language: 'en' | 'hi' | 'mr'; course: string | null; version: number;
  linkName: string | null; linkStatus: 'pending' | 'approved' | 'rejected' | null; linkValid: boolean | null;
}
export interface SendingData {
  enabled: boolean; enabledAt: string | null; dailyCap: number; sentToday: number;
  recipients: TestRecipient[]; templates: TemplateLinkRow[];
  server: { mode: 'mock' | 'live'; providerConfigured: boolean; webhookConfigured: boolean };
}

/** The one line that says what "sending" really means right now. */
export function sendingState(d: Pick<SendingData, 'enabled' | 'server' | 'recipients'>): { tone: 'off' | 'simulated' | 'live'; title: string; text: string } {
  if (!d.enabled) return { tone: 'off', title: 'Off', text: 'Everything is simulated. Nothing real goes to anyone.' };
  if (d.server.mode !== 'live') return { tone: 'simulated', title: 'On, but the server is in mock mode', text: 'Nothing real can be sent yet. Set WHATSAPP_MODE=live in Render (and add the Meta settings) to let a message reach a test number.' };
  if (!d.server.providerConfigured) return { tone: 'simulated', title: 'On, but Meta is not set up', text: 'The Meta token and phone number id are missing on the server, so nothing real can be sent yet.' };
  return { tone: 'live', title: 'On: real messages to test numbers only', text: `Only the ${d.recipients.length} number${d.recipients.length === 1 ? '' : 's'} below can receive a real message. Everyone else stays simulated.` };
}
