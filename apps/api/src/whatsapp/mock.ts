import { asService } from '../db';
import { leadSays, type Lang } from '../engine/mock/content';
import type { OutgoingText, SentText, WhatsAppProvider } from './types';

/**
 * Nothing real is sent. The message is accepted and reported as simulated. So the demo has something to show, the simulated
 * lead answers a person's message after a short while (the mock engine delivers that answer like any other reply), up to
 * three times per lead.
 */
export class MockWhatsApp implements WhatsAppProvider {
  async sendText(m: OutgoingText): Promise<SentText> {
    const says = leadSays(await this.lang(m.leadId), 'interested');
    await asService((tx) => tx.query(
      `insert into mock_engine.tasks (lead_id, kind, due_at, payload)
       select l.lead_id, 'lead_reply', now() + (case when (l.policy ->> 'demoSpeed')::boolean then interval '4 seconds' else interval '2 minutes' end),
              jsonb_build_object('text', $2::text, 'to_message', $3::text)
       from mock_engine.leads l
       where l.lead_id = $1
         and not exists (select 1 from mock_engine.tasks t where t.lead_id = l.lead_id and t.payload ->> 'to_message' = $3)
         and (select count(*) from mock_engine.tasks t where t.lead_id = l.lead_id and t.payload ? 'to_message') < 3`,
      [m.leadId, says, m.idempotencyKey]));
    return { providerRef: `mock-wa:${m.idempotencyKey}`, simulated: true };
  }
  private lang = (leadId: string) => asService((tx) => tx.query<{ lang: Lang | null }>(`select state ->> 'lang' as lang from mock_engine.leads where lead_id = $1`, [leadId])).then((r) => r.rows[0]?.lang ?? 'en');
}
