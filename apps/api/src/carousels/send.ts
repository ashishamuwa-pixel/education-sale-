import { asService } from '../db';
import type { OutgoingCarousel, OutgoingImage } from '../whatsapp/types';
import { imageLink } from './token';

interface Info { status: string; version: number; cards: { imageId: string; buttons: string[] }[] }

/**
 * The cards of an approved carousel, ready for WhatsApp: each picture as a short-lived signed address. Refuses (so the message is retried later and says why) when the carousel
 * is no longer approved, when it is not the version the Meta template was linked for, or when the two settings the addresses need are missing. Never sends a carousel
 * that was changed or withdrawn after the message was planned.
 */
export async function loadOutgoingCarousel(id: string, expectVersion: number | null): Promise<OutgoingCarousel> {
  const info = await asService((tx) => tx.query<{ i: Info | null }>('select public.carousel_send_info($1) as i', [id])).then((x) => x.rows[0]?.i ?? null);
  if (!info || info.status !== 'approved') throw new Error('The carousel on this message is not approved any more');
  if (expectVersion !== null && info.version !== expectVersion) throw new Error('The carousel was changed after this message was planned. Link its Meta template again');
  const cards = info.cards.map((c) => { const link = imageLink(c.imageId); return link ? { imageLink: link, buttons: c.buttons } : null; });
  if (cards.some((c) => c === null)) throw new Error('Carousel messages are not set up: MEDIA_LINK_SECRET and PUBLIC_API_URL are missing');
  return { cards: cards as { imageLink: string; buttons: string[] }[] };
}

/**
 * The picture of a message, ready for WhatsApp as its header: a short-lived signed address. Refuses when no approved WhatsApp message carries the picture any more (it was taken
 * off, or the message was changed or retired after it was planned), and when the two settings the address needs are missing. Never sends the words without their picture.
 */
export async function loadOutgoingPicture(id: string): Promise<OutgoingImage> {
  const ok = await asService((tx) => tx.query<{ ok: boolean }>('select public.image_send_ok($1) as ok', [id])).then((x) => x.rows[0]?.ok === true);
  if (!ok) throw new Error('The picture on this message is not approved any more');
  const link = imageLink(id);
  if (!link) throw new Error('Picture messages are not set up: MEDIA_LINK_SECRET and PUBLIC_API_URL are missing');
  return { link };
}
