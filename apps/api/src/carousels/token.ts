import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../env';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIFETIME_SECONDS = 60 * 60;
// The word "image:" is part of what is signed, so an address made for a video can never open a picture, or the other way round.
const sign = (secret: string, id: string, exp: number) => createHmac('sha256', secret).update(`image:${id.toLowerCase()}:${exp}`).digest('base64url');

/**
 * The address WhatsApp fetches one carousel picture from: the picture's id, an expiry (one hour) and a signature made with MEDIA_LINK_SECRET. Returns null until
 * both MEDIA_LINK_SECRET and PUBLIC_API_URL are set (WhatsApp cannot reach a private address). Only a picture of an approved carousel is ever served.
 */
export function imageLink(id: string, now = Date.now()): string | null {
  const e = env();
  if (!e.MEDIA_LINK_SECRET || !e.PUBLIC_API_URL || !UUID.test(id)) return null;
  const exp = Math.floor(now / 1000) + LIFETIME_SECONDS;
  return `${e.PUBLIC_API_URL.replace(/\/+$/, '')}/api/v1/media/image/${id.toLowerCase()}/${exp}/${sign(e.MEDIA_LINK_SECRET, id, exp)}`;
}

/** True only for a genuine, unexpired address of this picture. */
export function checkImageLink(id: string, exp: string, sig: string, now = Date.now()): boolean {
  const secret = env().MEDIA_LINK_SECRET;
  if (!secret || !UUID.test(id) || !/^[0-9]{9,12}$/.test(exp) || sig.length > 64) return false;
  if (Number(exp) * 1000 < now) return false;
  const want = Buffer.from(sign(secret, id, Number(exp))), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

// Email pictures: a separate word ("emailimage:") is signed, so an address made for WhatsApp can never open an email picture (and the other way round), and a longer
// life, because a lead may open the email days after it arrives. The address still works only while an approved email message carries the picture.
const EMAIL_LIFETIME_SECONDS = 90 * 24 * 60 * 60;
const signEmail = (secret: string, id: string, exp: number) => createHmac('sha256', secret).update(`emailimage:${id.toLowerCase()}:${exp}`).digest('base64url');

/** The address a mail app fetches one email picture from (90 days). Null until MEDIA_LINK_SECRET and PUBLIC_API_URL are both set. */
export function emailImageLink(id: string, now = Date.now()): string | null {
  const e = env();
  if (!e.MEDIA_LINK_SECRET || !e.PUBLIC_API_URL || !UUID.test(id)) return null;
  const exp = Math.floor(now / 1000) + EMAIL_LIFETIME_SECONDS;
  return `${e.PUBLIC_API_URL.replace(/\/+$/, '')}/api/v1/media/email-image/${id.toLowerCase()}/${exp}/${signEmail(e.MEDIA_LINK_SECRET, id, exp)}`;
}

/** True only for a genuine, unexpired address of this email picture. */
export function checkEmailImageLink(id: string, exp: string, sig: string, now = Date.now()): boolean {
  const secret = env().MEDIA_LINK_SECRET;
  if (!secret || !UUID.test(id) || !/^[0-9]{9,12}$/.test(exp) || sig.length > 64) return false;
  if (Number(exp) * 1000 < now) return false;
  const want = Buffer.from(signEmail(secret, id, Number(exp))), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
