/** The five ways a lead arrives. Each has its own private address and secret. */
export const SOURCES = [
  { id: 'meta_lead_ads', label: 'Meta Lead Ads', channel: 'Ads' },
  { id: 'website_form', label: 'Website form', channel: 'Website' },
  { id: 'whatsapp_click_to_chat', label: 'WhatsApp click-to-chat', channel: 'WhatsApp' },
  { id: 'google_business_profile', label: 'Google Business Profile', channel: 'Search' },
  { id: 'csv_import', label: 'CSV import', channel: 'File' },
] as const;
export type SourceId = (typeof SOURCES)[number]['id'];
export const SOURCE_IDS = SOURCES.map((s) => s.id) as [SourceId, ...SourceId[]];

/** The AI call and WhatsApp languages we support. */
export const LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'hi', label: 'Hindi' },
  { id: 'mr', label: 'Marathi' },
] as const;
export type LanguageId = (typeof LANGUAGES)[number]['id'];

/** Maps what a form or ad sends ("Hindi", "hi", "हिन्दी") to one of our codes; null when unknown. */
export function toLanguage(raw: unknown): LanguageId | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (['en', 'eng', 'english'].includes(v)) return 'en';
  if (['hi', 'hin', 'hindi', 'हिन्दी', 'हिंदी'].includes(v)) return 'hi';
  if (['mr', 'mar', 'marathi', 'मराठी'].includes(v)) return 'mr';
  return null;
}

export const ROLES = ['admin', 'manager', 'counsellor'] as const;
export type Role = (typeof ROLES)[number];

/** Default text of the footer line. The app reads the real one from settings / FOOTER_TEXT so it can change. */
export const DEFAULT_FOOTER_TEXT = 'Powered by AI Studio by Amuwa Corporation';

/** Notes on a lead: plain text, 1 to 1000 characters, at most 200 per lead. */
export const NOTE_MAX = 1000;
export const NOTES_PER_LEAD_MAX = 200;

/** To-dos for human follow-ups: a type, 1 to 200 characters of plain text, a due time, at most 20 open per lead. */
export const TODO_MAX = 200;
export const TODOS_OPEN_PER_LEAD_MAX = 20;
export const TODO_KINDS = [
  { id: 'call', label: 'Call' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'other', label: 'Other' },
] as const;
export type TodoKind = (typeof TODO_KINDS)[number]['id'];
