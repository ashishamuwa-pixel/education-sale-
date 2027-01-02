import { asService } from '../db';
import { loadOutgoingCarousel, loadOutgoingPicture } from '../carousels/send';
import { videoLink } from '../videos/token';
import type { WhatsAppProvider } from './types';

interface ClaimedMessage { message_id: string; attempts: number; lead_id: string; phone: string; body: string; allowed: boolean; template_name: string | null; template_lang: string | null; template_params: unknown; template_image: string | null; template_carousel: string | null; template_carousel_version: number | null; template_video: string | null }

/** Never put a phone number, token or response body in a stored error: keep it short and generic. */
const safeError = (e: unknown) => (e instanceof Error ? e.message : 'unknown error').replace(/\+?\d[\d\s-]{8,}\d/g, '[number]').replace(/Bearer\s+\S+/gi, 'Bearer [hidden]').slice(0, 200);

/** Sends queued messages a person wrote, through the provider adapter. Safe to run from several workers at once. */
export async function dispatchMessages(provider: WhatsAppProvider, limit = 20): Promise<{ sent: number; failed: number }> {
  const rows = await asService((tx) => tx.query<ClaimedMessage>('select * from public.claim_messages($1)', [limit])).then((r) => r.rows);
  let sent = 0, failed = 0;
  for (const r of rows) {
    try {
      const params = Array.isArray(r.template_params) ? r.template_params.filter((x): x is string => typeof x === 'string') : [];
      // A message that carries a video: the video must still be approved now, and the address WhatsApp fetches it from needs MEDIA_LINK_SECRET and PUBLIC_API_URL.
      // Without either the message is not sent (it is retried with growing waits and says why), never sent without its video.
      let video: { link: string } | undefined;
      if (r.template_video && r.allowed) {
        const info = await asService((tx) => tx.query<{ i: { status: string } | null }>('select public.video_public_info($1) as i', [r.template_video])).then((x) => x.rows[0]?.i ?? null);
        if (!info || info.status !== 'approved') throw new Error('The video on this message is not approved any more');
        const link = videoLink(r.template_video);
        if (!link) throw new Error('Video messages are not set up: MEDIA_LINK_SECRET and PUBLIC_API_URL are missing');
        video = { link };
      }
      // A message that carries a carousel: still approved, still the version the Meta template was linked for, and the picture addresses need their two settings.
      // Otherwise it is not sent (it is retried with growing waits and says why), never sent without its cards.
      const carousel = r.template_carousel && r.allowed ? await loadOutgoingCarousel(r.template_carousel, r.template_carousel_version) : undefined;
      // A message that carries one picture: an approved message still carries it, and the address settings exist. Otherwise it is not sent and says why.
      const image = r.template_image && r.allowed ? await loadOutgoingPicture(r.template_image) : undefined;
      if ((carousel && video) || (image && (video || carousel))) throw new Error('A message carries a video, a carousel or a picture, only one');
      const out = await provider.sendText({ idempotencyKey: r.message_id, leadId: r.lead_id, to: r.phone, body: r.body,
        ...(video ? { video } : {}),
        ...(carousel ? { carousel } : {}),
        ...(image ? { image } : {}),
        ...(r.allowed ? { allowed: true } : {}),   // absent means "not cleared": only the database can clear a message
        ...(r.template_name && r.template_lang ? { template: { name: r.template_name, lang: r.template_lang, params } } : {}) });
      await asService((tx) => tx.query('select public.complete_message($1, $2, $3)', [r.message_id, out.providerRef, out.simulated]));
      sent++;
    } catch (e) {
      await asService((tx) => tx.query('select public.fail_message($1, $2)', [r.message_id, safeError(e)]));
      failed++;
    }
  }
  return { sent, failed };
}
