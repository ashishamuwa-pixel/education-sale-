import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { authenticate } from './auth/authenticate';
import { capture } from './capture/controller';
import { unsubscribe } from './unsubscribe/controller';
import { bolifyToolWebhook, bolifyWebhook, emailWebhook, engineWebhook, whatsappVerify, whatsappWebhook } from './hooks/controller';
import { sending } from './sending/controller';
import { pullHandoffs } from './engine/pull';
import { counselling } from './counselling/controller';
import { courses } from './courses/controller';
import { reports } from './reports/controller';
import { followUps } from './follow-ups/controller';
import { todos } from './todos/controller';
import { inbox } from './inbox/controller';
import { callsRead } from './calls/read';
import { callsImport } from './calls/bolify-import';
import { automations } from './automations/controller';
import { flow } from './flow/controller';
import { templates } from './templates/controller';
import { videos } from './videos/controller';
import { carousels } from './carousels/controller';
import { campaigns } from './campaigns/controller';
import { tara } from './tara/controller';
import { team } from './team/controller';
import { leadsManage } from './leads/manage';
import { leadsMerge } from './leads/merge';
import { leadsDelete } from './leads/delete';
import { home } from './home/controller';
import { dev } from './dev/controller';
import { leads } from './leads/controller';
import { leadsRead } from './leads/read';
import { me } from './me/controller';
import { env } from './env';
import { ApiError } from './http';
import { rateLimit } from './rateLimit';
import { sources } from './sources/controller';

export function createApp() {
  const app = new Hono();
  app.use('*', async (c, next) => {
    const id = randomUUID();
    c.header('X-Request-Id', id);
    const t = Date.now();
    await next();
    // One JSON line per request: no bodies, no secrets, no phone numbers.
    if (process.env.NODE_ENV !== 'test') console.log(JSON.stringify({ id, method: c.req.method, path: new URL(c.req.url).pathname.replace(/[0-9a-f-]{36}/gi, ':id'), status: c.res.status, ms: Date.now() - t }));
  });
  app.use('*', secureHeaders());
  app.use('*', cors({ origin: (o) => (env().API_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean).includes(o) ? o : null), allowHeaders: ['Authorization', 'Content-Type'] }));
  const small = bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ success: false, error: { code: 'TOO_LARGE', message: 'Request too large' } }, 413) });
  const videoUpload = bodyLimit({ maxSize: 17 * 1024 * 1024, onError: (c) => c.json({ success: false, error: { code: 'TOO_LARGE', message: 'The video is bigger than 16 MB, which is the most WhatsApp accepts. Make it smaller and try again' } }, 413) });
  const imageUpload = bodyLimit({ maxSize: 6 * 1024 * 1024, onError: (c) => c.json({ success: false, error: { code: 'TOO_LARGE', message: 'The picture is bigger than 5 MB. Make it smaller and try again' } }, 413) });
  // Every request is small, except a video upload (16 MB) or a picture upload (5 MB), which are checked after the person has signed in.
  app.use('*', (c, next) => (c.req.method === 'POST' && ['/api/v1/videos', '/api/v1/images'].includes(new URL(c.req.url).pathname) ? next() : small(c, next)));

  // The engine mode is shown on purpose: a server left on "mock" places no real AI call, and this is the quickest way to see it. No key or setting value is ever shown.
  app.get('/api/v1/health', (c) => c.json({ success: true, data: { ok: true, engine: env().ENGINE_MODE } }));

  // Public: lead capture. Limited per source and caller address.
  app.post('/api/v1/capture/:sourceId',
    rateLimit(() => env().CAPTURE_RATE_PER_MINUTE, (c) => `${c.req.param('sourceId')}|${c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct'}`),
    capture);

  // Public: the unsubscribe page behind an email's link. Limited per caller address; a bad link is a plain 404.
  app.get('/api/v1/unsubscribe/:token', rateLimit(() => 60, (c) => 'u|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), unsubscribe.get);
  app.post('/api/v1/unsubscribe/:token', rateLimit(() => 30, (c) => 'p|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), unsubscribe.post);

  // Public: the automation engine's results. Signed by the engine; the adapter checks it.
  app.post('/api/v1/hooks/engine', rateLimit(() => 600, (c) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct'), engineWebhook);

  // Public: Bolify's result callback. Checked against BOLIFY_WEBHOOK_SECRET; closed until that is set.
  app.get('/api/v1/hooks/whatsapp', rateLimit(() => 60, (c) => 'wv|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), whatsappVerify);
  app.post('/api/v1/hooks/whatsapp', rateLimit(() => 600, (c) => 'wh|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), whatsappWebhook);
  app.post('/api/v1/hooks/email', rateLimit(() => 600, (c) => 'eh|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), emailWebhook);
  app.post('/api/v1/hooks/bolify-tool', rateLimit(() => 600, (c) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct'), bolifyToolWebhook);
  app.post('/api/v1/hooks/bolify', rateLimit(() => 600, (c) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct'), bolifyWebhook);

  // Public address, key-protected: the automation team collects hand-offs here (only while ENGINE_MODE=pull).
  const pullLimit = rateLimit(() => 600, (c) => c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct');
  app.post('/api/v1/engine/handoffs/claim', pullLimit, pullHandoffs.claim);
  app.post('/api/v1/engine/handoffs/:id/received', pullLimit, pullHandoffs.received);
  app.post('/api/v1/engine/handoffs/:id/failed', pullLimit, pullHandoffs.failed);

  // Development only: sign in as a sample person. Answers 404 unless DEV_LOGIN=1 and not in production.
  app.get('/api/v1/dev/people', dev.people);
  app.post('/api/v1/dev/token', dev.token);

  // Signed in.
  app.use('/api/v1/sources/*', authenticate);
  app.use('/api/v1/sources', authenticate);
  app.get('/api/v1/sources', sources.list);
  app.post('/api/v1/sources', sources.create);
  app.put('/api/v1/sources/:id', sources.update);
  app.post('/api/v1/sources/:id/active', sources.setActive);
  app.post('/api/v1/sources/:id/rotate', sources.rotate);
  app.delete('/api/v1/sources/:id', sources.deactivate);
  app.post('/api/v1/sources/:id/import', sources.importRows);
  app.use('/api/v1/leads/*', authenticate);
  app.use('/api/v1/leads', authenticate);
  app.use('/api/v1/me', authenticate);
  app.use('/api/v1/pipeline', authenticate);
  app.use('/api/v1/calls', authenticate);
  app.use('/api/v1/calls/attempts', authenticate);
  app.use('/api/v1/calls/import', authenticate);
  app.use('/api/v1/follow-ups', authenticate);
  app.use('/api/v1/todos', authenticate);
  app.use('/api/v1/todos/*', authenticate);
  app.use('/api/v1/settings/*', authenticate);
  app.use('/api/v1/team/*', authenticate);
  app.use('/api/v1/team', authenticate);
  app.get('/api/v1/team', team.list);
  app.post('/api/v1/team', team.add);
  app.put('/api/v1/team/:id', team.rename);
  app.post('/api/v1/team/:id/role', team.setRole);
  app.post('/api/v1/team/:id/active', team.setActive);
  app.get('/api/v1/team/:id/open-leads', team.openLeads);
  app.post('/api/v1/team/:id/password-link', team.passwordLink);
  app.use('/api/v1/automations', authenticate);
  app.get('/api/v1/automations', automations.get);
  app.put('/api/v1/automations', automations.save);
  app.use('/api/v1/sending', authenticate);
  app.use('/api/v1/sending/*', authenticate);
  app.get('/api/v1/sending', sending.get);
  app.put('/api/v1/sending/enabled', sending.setEnabled);
  app.put('/api/v1/sending/cap', sending.setCap);
  app.post('/api/v1/sending/recipients', sending.addRecipient);
  app.delete('/api/v1/sending/recipients/:id', sending.removeRecipient);
  app.put('/api/v1/sending/templates/:id', sending.linkTemplate);
  app.post('/api/v1/sending/templates/:id/test', rateLimit(() => 12, (c) => 'sc|' + c.get('caller').userId), sending.testCarousel);
  app.post('/api/v1/sending/test', rateLimit(() => 6, (c) => 'st|' + c.get('caller').userId), sending.test);
  app.put('/api/v1/sending/email/enabled', sending.setEmailEnabled);
  app.put('/api/v1/sending/email/cap', sending.setEmailCap);
  app.post('/api/v1/sending/email/recipients', sending.addEmailRecipient);
  app.post('/api/v1/sending/email/test', rateLimit(() => 6, (c) => 'se|' + c.get('caller').userId), sending.emailTest);
  app.use('/api/v1/flow/*', authenticate);
  app.get('/api/v1/flow/timeline', flow.get);
  app.get('/api/v1/flow/campaign-plan', flow.campaignPlan);
  app.put('/api/v1/flow/timeline', flow.save);
  app.put('/api/v1/flow/enabled', flow.setEnabled);
  app.use('/api/v1/campaigns', authenticate);
  app.use('/api/v1/campaigns/*', authenticate);
  app.get('/api/v1/campaigns', campaigns.list);
  app.post('/api/v1/campaigns', rateLimit(() => 20, (c) => 'cc|' + c.get('caller').userId), campaigns.create);
  app.post('/api/v1/campaigns/preview', rateLimit(() => 60, (c) => 'cp|' + c.get('caller').userId), campaigns.preview);   // before :id so "preview" is not read as an id
  app.get('/api/v1/campaigns/:id', campaigns.get);
  app.get('/api/v1/campaigns/:id/leads', campaigns.leads);
  app.post('/api/v1/campaigns/:id/start', rateLimit(() => 20, (c) => 'cs|' + c.get('caller').userId), campaigns.start);
  app.post('/api/v1/campaigns/:id/pause', campaigns.pause);
  app.post('/api/v1/campaigns/:id/resume', campaigns.resume);
  app.post('/api/v1/campaigns/:id/cancel', campaigns.cancel);
  app.use('/api/v1/templates', authenticate);
  app.use('/api/v1/templates/*', authenticate);
  app.get('/api/v1/templates', templates.list);
  app.post('/api/v1/templates', templates.save);
  app.post('/api/v1/templates/ai-draft', templates.aiDraft);   // before :id so "ai-draft" is not read as an id
  app.put('/api/v1/templates/:id', templates.save);
  app.post('/api/v1/templates/:id/status', templates.move);
  app.use('/api/v1/videos', authenticate);
  app.use('/api/v1/videos/*', authenticate);
  app.get('/api/v1/videos', videos.list);
  app.post('/api/v1/videos', videoUpload, videos.add);
  app.put('/api/v1/videos/:id', videos.update);
  app.post('/api/v1/videos/:id/status', videos.move);
  app.delete('/api/v1/videos/:id', videos.remove);
  app.get('/api/v1/videos/:id/file', videos.preview);
  app.put('/api/v1/templates/:id/video', videos.link);
  app.use('/api/v1/carousels', authenticate);
  app.use('/api/v1/carousels/*', authenticate);
  app.use('/api/v1/images', authenticate);
  app.use('/api/v1/images/*', authenticate);
  app.get('/api/v1/carousels', carousels.list);
  app.post('/api/v1/carousels', carousels.create);
  app.put('/api/v1/carousels/:id', carousels.update);
  app.post('/api/v1/carousels/:id/status', carousels.move);
  app.delete('/api/v1/carousels/:id', carousels.remove);
  app.post('/api/v1/images', imageUpload, carousels.addImage);
  app.delete('/api/v1/images/:id', carousels.removeImage);
  app.get('/api/v1/images/:id/file', carousels.imageFile);
  app.put('/api/v1/templates/:id/carousel', carousels.link);
  app.put('/api/v1/templates/:id/image', carousels.linkPicture);
  app.put('/api/v1/templates/:id/buttons', templates.saveButtons);
  // Public: the file WhatsApp fetches for a video message. A signed, one-hour address of an approved video; limited per caller address.
  app.get('/api/v1/media/image/:id/:exp/:sig', rateLimit(() => 300, (c) => 'mi|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), carousels.serveImage);
  app.get('/api/v1/media/email-image/:id/:exp/:sig', rateLimit(() => 600, (c) => 'me|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), carousels.serveEmailImage);
  app.get('/api/v1/media/video/:id/:exp/:sig', rateLimit(() => 120, (c) => 'mv|' + (c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'direct')), videos.serve);
  app.use('/api/v1/tara', authenticate);
  app.use('/api/v1/tara/*', authenticate);
  app.get('/api/v1/tara', tara.status);
  app.post('/api/v1/tara/ask', tara.ask);
  app.post('/api/v1/tara/actions/:id/decision', tara.decide);
  app.use('/api/v1/home', authenticate);
  app.get('/api/v1/home', home.summary);
  app.use('/api/v1/home/weekly', authenticate);
  app.get('/api/v1/home/weekly', home.weekly);
  app.use('/api/v1/notifications/*', authenticate);
  app.post('/api/v1/notifications/read', home.markRead);
  app.use('/api/v1/reports', authenticate);
  app.get('/api/v1/reports', reports.summary);
  app.use('/api/v1/courses/*', authenticate);
  app.use('/api/v1/courses', authenticate);
  app.use('/api/v1/batches/*', authenticate);
  app.get('/api/v1/courses', courses.list);
  app.post('/api/v1/courses', courses.create);
  app.put('/api/v1/courses/:id', courses.update);
  app.post('/api/v1/courses/:id/active', courses.setActive);
  app.post('/api/v1/courses/:id/batches', courses.createBatch);
  app.put('/api/v1/batches/:id', courses.updateBatch);
  app.post('/api/v1/batches/:id/active', courses.setBatchActive);
  app.use('/api/v1/counselling/*', authenticate);
  app.use('/api/v1/counselling', authenticate);
  app.get('/api/v1/counselling', counselling.list);
  app.get('/api/v1/counselling/clashes', counselling.clashes);   // before :id so "clashes" is not read as an id
  app.post('/api/v1/counselling', counselling.book);
  app.post('/api/v1/counselling/:id/reschedule', counselling.reschedule);
  app.post('/api/v1/counselling/:id/status', counselling.setStatus);
  app.put('/api/v1/counselling/:id/note', counselling.setNote);
  app.get('/api/v1/follow-ups', followUps.list);
  app.put('/api/v1/settings/demo-speed', followUps.setDemoSpeed);
  app.put('/api/v1/settings/duplicate-test-mode', automations.setDuplicateTestMode);
  app.use('/api/v1/inbox/*', authenticate);
  app.use('/api/v1/inbox', authenticate);
  app.use('/api/v1/messages/*', authenticate);
  app.get('/api/v1/inbox', inbox.list);
  app.get('/api/v1/inbox/:leadId', inbox.thread);
  app.post('/api/v1/inbox/:leadId/messages', inbox.send);
  app.post('/api/v1/inbox/:leadId/read', inbox.read);
  app.post('/api/v1/messages/:id/retry', inbox.retry);
  app.get('/api/v1/pipeline', leadsRead.pipeline);
  app.get('/api/v1/calls', callsRead.list);
  app.get('/api/v1/calls/attempts', callsRead.attempts);
  app.post('/api/v1/calls/import', rateLimit(() => 60, (c) => `calls-import|${c.get('caller').userId}`), callsImport.run);
  app.post('/api/v1/leads/:id/stage', leadsRead.moveStage);
  app.get('/api/v1/me', me);
  app.get('/api/v1/leads', leadsRead.list);
  app.post('/api/v1/leads', leadsManage.create);
  app.get('/api/v1/leads/filters', leadsRead.filters);   // before :id so "filters" is not read as an id
  app.get('/api/v1/leads/assignees', leadsManage.assignees);   // before :id so "assignees" is not read as an id
  app.post('/api/v1/leads/assign', leadsManage.assignMany);
  app.post('/api/v1/leads/merge', leadsMerge.merge);   // before :id so "merge" is not read as an id
  app.get('/api/v1/leads/deleted', leadsDelete.list);   // before :id so "deleted" is not read as an id
  app.post('/api/v1/leads/:id/delete', leadsDelete.remove);
  app.post('/api/v1/leads/:id/restore', leadsDelete.restore);
  app.get('/api/v1/leads/:id/merge-candidates', leadsMerge.candidates);
  app.post('/api/v1/leads/:id/unmerge', leadsMerge.unmerge);
  app.get('/api/v1/leads/:id', leadsRead.get);
  app.put('/api/v1/leads/:id', leadsManage.update);
  app.post('/api/v1/leads/:id/owner', leadsManage.setOwner);
  app.post('/api/v1/leads/:id/notes', leadsManage.addNote);
  app.post('/api/v1/leads/:id/todos', todos.add);
  app.get('/api/v1/todos', todos.list);
  app.put('/api/v1/todos/:id/due', todos.setDue);
  app.post('/api/v1/todos/:id/done', todos.done);
  app.post('/api/v1/todos/:id/cancel', todos.cancel);
  app.post('/api/v1/leads/:id/reveal-phone', leadsRead.revealPhone);
  app.post('/api/v1/leads/:id/takeover', leads.takeOver);
  app.post('/api/v1/leads/:id/opt-out', leads.optOut);
  app.post('/api/v1/leads/:id/email-opt-out', leads.emailOptOut);

  app.onError((e, c) => {
    if (e instanceof ApiError) return c.json({ success: false, error: { code: e.code, message: e.message, field: e.field } }, e.status);
    console.error(JSON.stringify({ level: 'error', message: e instanceof Error ? e.message : 'unknown' }));
    return c.json({ success: false, error: { code: 'INTERNAL', message: 'Something went wrong' } }, 500);
  });
  app.notFound((c) => c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Not found' } }, 404));
  return app;
}
