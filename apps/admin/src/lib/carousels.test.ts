import { describe, expect, it } from 'vitest';
import { cardCountText, carouselsByStatus, checkCarousel, checkPictureFile, emptyCard, moveCard, sameShape, shapeName, toBody, withButtonCount } from './carousels';
import type { CarouselItem, PictureItem } from './types';

const pic = (id: string, width = 800, height = 800): PictureItem => ({ id, name: id, fileName: `${id}.png`, mime: 'image/png', width, height, sizeBytes: 1000, isSample: false, createdAt: '2027-01-01T00:00:00Z', usedBy: 0 });
const L = { minCards: 2, maxCards: 10, textMax: 160, buttonMax: 25 };
const card = (imageId: string, text = 'Words', buttons: string[] = []) => ({ imageId, text, buttons });

describe('shapes', () => {
  it('treats pictures within 2 percent of each other as the same shape', () => {
    expect(sameShape({ width: 800, height: 800 }, { width: 500, height: 500 })).toBe(true); expect(sameShape({ width: 1200, height: 628 }, { width: 1200, height: 630 })).toBe(true);
    expect(sameShape({ width: 1200, height: 628 }, { width: 800, height: 800 })).toBe(false);
  });
  it('names a shape in plain words', () => { expect(shapeName({ width: 500, height: 500 })).toBe('square'); expect(shapeName({ width: 1200, height: 628 })).toBe('wide (1.91 : 1)'); expect(shapeName({ width: 400, height: 500 })).toBe('tall (1 : 1.25)'); });
});

describe('checkCarousel', () => {
  const imgs = [pic('a'), pic('b'), pic('w', 1200, 628)];
  it('accepts 2 to 10 good cards', () => { expect(checkCarousel('Intro', [card('a'), card('b')], imgs, L)).toEqual([]); });
  it('needs a name and 2 to 10 cards', () => {
    expect(checkCarousel(' ', [card('a'), card('b')], imgs, L).map((p) => p.message)).toEqual(['Give the carousel a name']);
    expect(checkCarousel('x', [card('a')], imgs, L).map((p) => p.message)).toEqual(['A carousel needs at least 2 cards']);
    expect(checkCarousel('x', Array.from({ length: 11 }, () => card('a')), imgs, L).map((p) => p.message)).toEqual(['A carousel can have at most 10 cards']);
  });
  it('points at the card that is wrong', () => {
    expect(checkCarousel('x', [card('a'), card('')], imgs, L)).toEqual([{ card: 2, message: 'Card 2: choose a picture' }]);
    expect(checkCarousel('x', [card('a'), card('w')], imgs, L)).toEqual([{ card: 2, message: 'Card 2: this picture has a different shape from the first card' }]);
    expect(checkCarousel('x', [card('a', ''), card('b', 'y'.repeat(161))], imgs, L).map((p) => p.message)).toEqual(['Card 1: write one line of text', 'Card 2: the text is 161 characters, the most is 160']);
    expect(checkCarousel('x', [card('a', 'two\nlines'), card('b')], imgs, L).map((p) => p.message)).toEqual(['Card 1: write the text on one line']);
  });
  it('checks button labels and reports each problem once', () => {
    expect(checkCarousel('x', [card('a', 'w', ['']), card('b', 'w', ['z'.repeat(26)])], imgs, L).map((p) => p.message)).toEqual(['Card 1: write the label of button 1', 'Card 2: button 1 is 26 characters, the most is 25']);
    expect(checkCarousel('x', [card('a', 'w', ['z'.repeat(25)]), card('b', 'w', ['ok'])], imgs, L)).toEqual([]);
  });
});

describe('building', () => {
  it('starts a card with the right number of empty buttons and keeps typed labels when the number changes', () => {
    expect(emptyCard(2)).toEqual({ imageId: '', text: '', buttons: ['', ''] });
    expect(withButtonCount([card('a', 'x', ['Yes'])], 2)[0]!.buttons).toEqual(['Yes', '']); expect(withButtonCount([card('a', 'x', ['Yes', 'No'])], 1)[0]!.buttons).toEqual(['Yes']); expect(withButtonCount([card('a', 'x', ['Yes'])], 0)[0]!.buttons).toEqual([]);
  });
  it('moves a card up or down and ignores a move off either end', () => {
    expect(moveCard(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']); expect(moveCard(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'c', 'b']); expect(moveCard(['a', 'b'], 0, -1)).toEqual(['a', 'b']); expect(moveCard(['a', 'b'], 1, 2)).toEqual(['a', 'b']);
  });
  it('trims what is sent and sends no course as null', () => {
    expect(toBody(' Intro ', '', [card('a', ' Hi ', [' Yes '])])).toEqual({ name: 'Intro', courseId: null, cards: [{ imageId: 'a', text: 'Hi', buttons: ['Yes'] }] });
  });
});

describe('small helpers', () => {
  it('counts carousels by status', () => {
    const it = (status: CarouselItem['status']) => ({ status }) as CarouselItem;
    expect(carouselsByStatus([it('draft'), it('approved'), it('approved'), it('retired')])).toEqual({ draft: 1, in_review: 0, approved: 2, retired: 1 });
  });
  it('checks a picture file by size and name before sending', () => {
    expect(checkPictureFile({ name: 'a.png', size: 0 }, 5242880)).toBe('This file is empty'); expect(checkPictureFile({ name: 'a.png', size: 6 * 1024 * 1024 }, 5242880)).toMatch(/6 MB.*most is 5 MB/);
    expect(checkPictureFile({ name: 'a.gif', size: 100 }, 5242880)).toMatch(/JPEG or a PNG/); expect(checkPictureFile({ name: 'A.JPEG', size: 100 }, 5242880)).toBeNull();
  });
  it('says 1 card and 3 cards', () => { expect(cardCountText(1)).toBe('1 card'); expect(cardCountText(3)).toBe('3 cards'); });
});
