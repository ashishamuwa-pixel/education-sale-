import { env } from '../env';
import { unsubscribeToken } from '../unsubscribe/token';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/** One line, no control characters: a subject can never carry a header of its own. */
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
const footerOf = () => (env().EMAIL_FOOTER_TEXT ?? '').replace(/\\n/g, '\n').trim();

export interface Composed { subject: string; text: string; html: string; headers: Record<string, string> }

const wrap = (inner: string) => `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a">${inner}</div>`;
const paragraphs = (s: string) => escapeHtml(s).replace(/\r\n?/g, '\n').split('\n').join('<br>');

/** The one picture above the words (when the message carries one): a hosted picture, its name as the alternative text, never wider than the mail window. */
const picture = (i?: { link: string; alt: string } | null) =>
  i ? `<img src="${escapeHtml(i.link)}" alt="${escapeHtml(i.alt)}" style="display:block;max-width:100%;height:auto;border:0;margin:0 0 16px">` : '';

/**
 * The text that really goes out for a lead: the approved library email as written, then the business footer (yours, from EMAIL_FOOTER_TEXT) and a signed
 * unsubscribe link. Nothing else is added. Refuses to build an email without the footer or without the means to sign the link, so a real email can never go out
 * without them. The header lets a mail app offer its own one-click unsubscribe (that needs PUBLIC_API_URL, because the mail app posts to the API).
 */
export function composeLeadEmail(m: { leadId: string; subject: string; body: string; image?: { link: string; alt: string } | null }): Composed {
  const e = env(); const footer = footerOf();
  if (!footer) throw new Error('Email is not fully set up: EMAIL_FOOTER_TEXT is missing');
  const token = unsubscribeToken(m.leadId);
  if (!token) throw new Error('Email is not fully set up: UNSUBSCRIBE_SECRET is missing');
  const page = `${e.ADMIN_URL.replace(/\/+$/, '')}/unsubscribe/${token}`;
  const api = e.PUBLIC_API_URL ? `${e.PUBLIC_API_URL.replace(/\/+$/, '')}/api/v1/unsubscribe/${token}` : null;
  const headers: Record<string, string> = api ? { 'List-Unsubscribe': `<${api}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : { 'List-Unsubscribe': `<${page}>` };
  return {
    subject: oneLine(m.subject),
    text: `${m.body.trim()}\n\n--\n${footer}\nUnsubscribe: ${page}\n`,
    html: wrap(`${picture(m.image)}<div>${paragraphs(m.body.trim())}</div><hr style="border:none;border-top:1px solid #ddd;margin:24px 0 12px"><div style="font-size:12px;color:#666">${paragraphs(footer)}<br><a href="${escapeHtml(page)}" style="color:#666">Unsubscribe</a></div>`),
    headers,
  };
}

/** The test email to an admin's own address: the business footer, no unsubscribe link (it is not sent to a lead). */
export function composeTestEmail(): Composed {
  const footer = footerOf();
  if (!footer) throw new Error('Email is not fully set up: EMAIL_FOOTER_TEXT is missing');
  const body = 'This is a test email from your admissions CRM. If you can read it, real email sending works for this address.';
  return { subject: 'Test email from your admissions CRM', text: `${body}\n\n--\n${footer}\n`, html: wrap(`<div>${paragraphs(body)}</div><hr style="border:none;border-top:1px solid #ddd;margin:24px 0 12px"><div style="font-size:12px;color:#666">${paragraphs(footer)}</div>`), headers: {} };
}
