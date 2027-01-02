/**
 * Tara's answers are plain text with a little markup: **bold**, lines that start with "- ", a lead as [Name](#lead-ID) and a page as [Leads](#leads).
 * They are turned into pieces here and drawn as ordinary React elements: nothing is ever inserted as HTML, and a link that is not a lead or one of the known pages is shown as its plain words.
 */
export type Piece = { kind: 'text'; text: string } | { kind: 'bold'; text: string } | { kind: 'link'; text: string; href: string };
export type Block = { kind: 'p'; pieces: Piece[] } | { kind: 'list'; items: Piece[][] };

const PAGES: Record<string, string> = {
  leads: '/leads', pipeline: '/pipeline', 'follow-ups': '/follow-ups', inbox: '/inbox', counselling: '/counselling', timeline: '/timeline',
  messages: '/content/whatsapp', reports: '/reports', courses: '/courses', automations: '/automations',
};
const LEAD = /^lead-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Where a link target goes, or null when it is not one we know. */
export function targetOf(anchor: string): string | null {
  const lead = LEAD.exec(anchor); if (lead) return `/leads/${lead[1]!.toLowerCase()}`;
  return Object.prototype.hasOwnProperty.call(PAGES, anchor) ? PAGES[anchor]! : null;
}

export function inline(line: string): Piece[] {
  const out: Piece[] = []; const re = /\[([^\]\n]{1,80})\]\(#([a-z0-9-]{1,60})\)|\*\*([^*\n]{1,200})\*\*/gi; let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m.index > last) out.push({ kind: 'text', text: line.slice(last, m.index) });
    if (m[3] !== undefined) out.push({ kind: 'bold', text: m[3] });
    else { const href = targetOf(m[2]!); out.push(href ? { kind: 'link', text: m[1]!, href } : { kind: 'text', text: m[1]! }); }
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ kind: 'text', text: line.slice(last) });
  return out;
}

export function parseAnswer(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd(); if (!line.trim()) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) { const last = blocks[blocks.length - 1]; const pieces = inline(item[1]!); if (last?.kind === 'list') last.items.push(pieces); else blocks.push({ kind: 'list', items: [pieces] }); }
    else blocks.push({ kind: 'p', pieces: inline(line) });
  }
  return blocks;
}

/** A card Tara made, waiting for a person's answer. */
export interface TaraCard { id: string; action: 'add_note' | 'add_todo' | 'move_stage'; leadId: string; leadName: string; text: string; expiresAt: string }
export interface TaraReply { text: string; card: TaraCard | null; ai: boolean }
export interface TaraStatus { aiAvailable: boolean; ready: { key: string; label: string }[] }
