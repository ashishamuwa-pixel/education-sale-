import { ROLES, type Role } from './domain';

/** The three roles, in plain words, as the Team screen shows them. */
export const ROLE_INFO: Record<Role, { label: string; blurb: string }> = {
  admin: { label: 'Admin', blurb: 'Everything: the team, lead sources, automation rules, courses, reports and all leads.' },
  manager: { label: 'Manager', blurb: 'All leads, courses, reports, CSV imports and demo speed. Cannot change the team, lead sources or automation rules.' },
  counsellor: { label: 'Counsellor', blurb: 'Their own leads, chats and sessions. Sees only their own row in reports.' },
};
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

export const PERSON_NAME = { min: 2, max: 80 } as const;
export const EMAIL_MAX = 200;

/** A person's name, trimmed and checked. Returns a plain-words problem, or null when fine. */
export const personNameProblem = (raw: string): string | null => {
  const n = raw.trim();
  return n.length < PERSON_NAME.min || n.length > PERSON_NAME.max ? `The name must be ${PERSON_NAME.min} to ${PERSON_NAME.max} characters` : null;
};
/** An email address, trimmed and checked (a sanity check only; Supabase is the judge). */
export const emailProblem = (raw: string): string | null => {
  const e = raw.trim();
  return !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > EMAIL_MAX ? 'Give a proper email address' : null;
};
