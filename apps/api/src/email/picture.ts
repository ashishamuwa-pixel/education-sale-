import { asService } from '../db';
import { emailImageLink } from '../carousels/token';

export interface EmailPicture { link: string; alt: string }

/**
 * The picture of an email, ready for the mail app: a 90-day signed address and the alternative text (the picture's name). Refuses (so the email is retried later and says why)
 * when no approved email message carries the picture any more (it was taken off, or the message was changed or retired after the email was planned), and when the two settings
 * the address needs are missing. Never sends the words without their picture.
 */
export async function loadEmailPicture(id: string): Promise<EmailPicture> {
  const info = await asService((tx) => tx.query<{ i: { name: string | null } | null }>('select public.email_image_send_info($1) as i', [id])).then((x) => x.rows[0]?.i ?? null);
  if (!info) throw new Error('The picture on this email is not approved any more');
  const link = emailImageLink(id);
  if (!link) throw new Error('Email pictures are not set up: MEDIA_LINK_SECRET and PUBLIC_API_URL are missing');
  return { link, alt: (info.name ?? 'Picture').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) };
}
