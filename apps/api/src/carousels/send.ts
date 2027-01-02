import { asService } from '../db';
import type { OutgoingCarousel } from '../whatsapp/types';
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
