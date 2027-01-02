import { fmtSize } from './videos';
import type { CarouselCardItem, CarouselItem, PictureItem } from './types';

export { fmtSize };

/** A card being built: the picture, one line of words, and the labels of its quick-reply buttons (the same number on every card). */
export type CardDraft = CarouselCardItem;
export const emptyCard = (buttons = 0): CardDraft => ({ imageId: '', text: '', buttons: Array.from({ length: buttons }, () => '') });

export const aspectOf = (p: { width: number; height: number }) => p.width / p.height;
/** The same shape, to within 2 percent: a carousel needs it, and the server checks it again. */
export const sameShape = (a: { width: number; height: number }, b: { width: number; height: number }) => { const r = aspectOf(a) / aspectOf(b); return r >= 0.98 && r <= 1.02; };
/** A shape people can read: "square", "wide (1.91 : 1)", "tall (4 : 5)" and so on. */
export function shapeName(p: { width: number; height: number }): string {
  const r = aspectOf(p);
  if (r >= 0.98 && r <= 1.02) return 'square';
  return r > 1 ? `wide (${r.toFixed(2).replace(/\.?0+$/, '')} : 1)` : `tall (1 : ${(1 / r).toFixed(2).replace(/\.?0+$/, '')})`;
}

export interface CardLimits { minCards: number; maxCards: number; textMax: number; buttonMax: number }
export interface CardProblem { card: number | null; message: string }
/** What is wrong with a carousel before it is sent to the server, in plain words (the same rules the database applies). An empty list means it can be saved. */
export function checkCarousel(name: string, cards: CardDraft[], images: PictureItem[], limits: CardLimits): CardProblem[] {
  const out: CardProblem[] = []; const by = new Map(images.map((i) => [i.id, i]));
  if (name.trim() === '') out.push({ card: null, message: 'Give the carousel a name' });
  if (cards.length < limits.minCards) out.push({ card: null, message: `A carousel needs at least ${limits.minCards} cards` });
  if (cards.length > limits.maxCards) out.push({ card: null, message: `A carousel can have at most ${limits.maxCards} cards` });
  const first = cards[0] ? by.get(cards[0].imageId) : undefined;
  cards.forEach((c, i) => {
    const pic = by.get(c.imageId); const n = i + 1;
    if (!pic) out.push({ card: n, message: `Card ${n}: choose a picture` });
    else if (first && i > 0 && !sameShape(first, pic)) out.push({ card: n, message: `Card ${n}: this picture has a different shape from the first card` });
    const t = c.text.trim();
    if (t === '') out.push({ card: n, message: `Card ${n}: write one line of text` });
    else if (t.length > limits.textMax) out.push({ card: n, message: `Card ${n}: the text is ${t.length} characters, the most is ${limits.textMax}` });
    else if (/[\r\n]/.test(c.text)) out.push({ card: n, message: `Card ${n}: write the text on one line` });
    c.buttons.forEach((b, j) => {
      const l = b.trim();
      if (l === '') out.push({ card: n, message: `Card ${n}: write the label of button ${j + 1}` });
      else if (l.length > limits.buttonMax) out.push({ card: n, message: `Card ${n}: button ${j + 1} is ${l.length} characters, the most is ${limits.buttonMax}` });
    });
  });
  return out;
}

/** The request body for saving: text and labels trimmed. */
export const toBody = (name: string, courseId: string, cards: CardDraft[]) => ({
  name: name.trim(), courseId: courseId || null, cards: cards.map((c) => ({ imageId: c.imageId, text: c.text.trim(), buttons: c.buttons.map((b) => b.trim()) })),
});

/** Changes how many buttons every card has, keeping the labels already typed. */
export const withButtonCount = (cards: CardDraft[], n: number): CardDraft[] => cards.map((c) => ({ ...c, buttons: Array.from({ length: n }, (_, i) => c.buttons[i] ?? '') }));

export function moveCard<T>(cards: T[], from: number, to: number): T[] {
  if (to < 0 || to >= cards.length || from === to) return cards;
  const next = cards.slice(); const [x] = next.splice(from, 1); next.splice(to, 0, x!); return next;
}

export const carouselsByStatus = (items: CarouselItem[]) => ({
  draft: items.filter((i) => i.status === 'draft').length, in_review: items.filter((i) => i.status === 'in_review').length,
  approved: items.filter((i) => i.status === 'approved').length, retired: items.filter((i) => i.status === 'retired').length,
});

export const imageSpaceText = (l: { usedBytes: number; spaceBytes: number }) => `${fmtSize(l.usedBytes)} of ${fmtSize(l.spaceBytes)} used`;

/** What is wrong with a picture file before it is sent, or null. The server reads the file's own bytes and checks again. */
export function checkPictureFile(file: { name: string; size: number; type?: string }, maxBytes: number): string | null {
  if (file.size === 0) return 'This file is empty';
  if (file.size > maxBytes) return `This picture is ${fmtSize(file.size)}. The most is ${fmtSize(maxBytes)}, so make it smaller and try again`;
  if (!/\.(jpe?g|png)$/i.test(file.name)) return 'Choose a JPEG or a PNG picture (a file that ends in .jpg, .jpeg or .png)';
  return null;
}

export const cardCountText = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`;
