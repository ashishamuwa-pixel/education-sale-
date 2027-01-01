/** What GET /sending returns. Numbers arrive masked; the server never sends a full number to the browser. */
export interface TestRecipient { id: string; channel: 'whatsapp' | 'email'; masked: string; label: string; createdAt: string }
export interface TemplateLinkRow {
  id: string; name: string; stage: 'new_lead' | 'interested' | 'counselling_booked' | 'admitted'; language: 'en' | 'hi' | 'mr'; course: string | null; version: number;
  linkName: string | null; linkStatus: 'pending' | 'approved' | 'rejected' | null; linkValid: boolean | null;
}
export interface SendingData {
  /** WhatsApp: the switch, the daily cap and what went out today. */
  enabled: boolean; enabledAt: string | null; dailyCap: number; sentToday: number;
  /** Email has its own switch, cap and count. */
  email: { enabled: boolean; enabledAt: string | null; dailyCap: number; sentToday: number };
  /** The test list holds WhatsApp numbers and email addresses together. */
  recipients: TestRecipient[]; templates: TemplateLinkRow[];
  server: { mode: 'mock' | 'live'; providerConfigured: boolean; webhookConfigured: boolean };
  emailServer: { mode: 'mock' | 'live'; providerConfigured: boolean; webhookConfigured: boolean; footerConfigured: boolean; unsubscribeConfigured: boolean };
}

/** The one line that says what "sending" really means right now. */
export function sendingState(d: Pick<SendingData, 'enabled' | 'server' | 'recipients'>): { tone: 'off' | 'simulated' | 'live'; title: string; text: string } {
  if (!d.enabled) return { tone: 'off', title: 'Off', text: 'Everything is simulated. Nothing real goes to anyone.' };
  if (d.server.mode !== 'live') return { tone: 'simulated', title: 'On, but the server is in mock mode', text: 'Nothing real can be sent yet. Set WHATSAPP_MODE=live in Render (and add the Meta settings) to let a message reach a test number.' };
  if (!d.server.providerConfigured) return { tone: 'simulated', title: 'On, but Meta is not set up', text: 'The Meta token and phone number id are missing on the server, so nothing real can be sent yet.' };
  const n = d.recipients.filter((r) => r.channel === 'whatsapp').length;
  return { tone: 'live', title: 'On: real messages to test numbers only', text: `Only the ${n} number${n === 1 ? '' : 's'} below can receive a real message. Everyone else stays simulated.` };
}

/** The one line that says what "email sending" really means right now. It lists what is still missing, so nothing has to be guessed. */
export function emailSendingState(d: Pick<SendingData, 'email' | 'emailServer' | 'recipients'>): { tone: 'off' | 'simulated' | 'live'; title: string; text: string } {
  if (!d.email.enabled) return { tone: 'off', title: 'Off', text: 'Every email is simulated. Nothing real goes to anyone.' };
  const s = d.emailServer;
  if (s.mode !== 'live') return { tone: 'simulated', title: 'On, but the server is in mock mode', text: 'Nothing real can be sent yet. Set EMAIL_MODE=live in Render (and add the email settings) to let an email reach a test address.' };
  const missing = [!s.providerConfigured && 'the Resend key and sender address', !s.footerConfigured && 'your business footer', !s.unsubscribeConfigured && 'the unsubscribe secret'].filter(Boolean) as string[];
  if (missing.length) return { tone: 'simulated', title: 'On, but email is not fully set up', text: `Missing on the server: ${missing.join(', ')}. Until then nothing real can be sent.` };
  const n = d.recipients.filter((r) => r.channel === 'email').length;
  return { tone: 'live', title: 'On: real emails to test addresses only', text: `Only the ${n} address${n === 1 ? '' : 'es'} below can receive a real email. Everyone else stays simulated.` };
}

/** How one written email is shown on a lead: what it is, and how far it got. */
export function leadEmailStatus(e: { simulated: boolean; status?: string; delivery?: string | null }): { label: string; tone: 'muted' | 'good' | 'warn' | 'bad' } {
  if (e.simulated || e.status === 'simulated' || e.status === undefined) return { label: 'Simulated', tone: 'muted' };
  if (e.delivery === 'complained') return { label: 'Reported as spam', tone: 'bad' };
  if (e.delivery === 'bounced') return { label: 'Bounced', tone: 'bad' };
  if (e.delivery === 'failed' || e.status === 'failed') return { label: 'Could not be delivered', tone: 'bad' };
  if (e.delivery === 'delivered') return { label: 'Delivered', tone: 'good' };
  if (e.status === 'sent') return { label: 'Sent', tone: 'good' };
  if (e.status === 'cancelled') return { label: 'Cancelled', tone: 'muted' };
  return { label: 'Waiting to send', tone: 'warn' };
}
