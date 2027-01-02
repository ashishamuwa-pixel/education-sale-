import { describe, expect, it } from 'vitest';
import { checkVideoFile, fmtSize, videoSpaceText, videosByStatus } from './videos';
import type { VideoItem } from './types';

const MAX = 16 * 1024 * 1024;
describe('fmtSize', () => {
  it('reads sizes in KB under a megabyte and MB above', () => {
    expect(fmtSize(100)).toBe('1 KB'); expect(fmtSize(850 * 1024)).toBe('850 KB'); expect(fmtSize(1024 * 1024)).toBe('1 MB'); expect(fmtSize(4.24 * 1024 * 1024)).toBe('4.2 MB'); expect(fmtSize(MAX)).toBe('16 MB');
  });
});
describe('checkVideoFile', () => {
  it('stops an empty, too big or non-MP4 file before it is sent', () => {
    expect(checkVideoFile({ name: 'a.mp4', size: 1000 }, MAX)).toBeNull(); expect(checkVideoFile({ name: 'A.MP4', size: MAX }, MAX)).toBeNull();
    expect(checkVideoFile({ name: 'a.mp4', size: 0 }, MAX)).toMatch(/empty/); expect(checkVideoFile({ name: 'a.mp4', size: MAX + 1 }, MAX)).toMatch(/at most 16 MB/);
    expect(checkVideoFile({ name: 'a.mov', size: 1000 }, MAX)).toMatch(/MP4/);
  });
});
describe('the space and status counts', () => {
  it('reads the space and counts each status', () => {
    expect(videoSpaceText({ usedBytes: 5 * 1024 * 1024, spaceBytes: 200 * 1024 * 1024 })).toBe('5 MB of 200 MB used');
    const v = (status: VideoItem['status']) => ({ status }) as VideoItem;
    expect(videosByStatus([v('draft'), v('approved'), v('approved'), v('retired')])).toEqual({ draft: 1, in_review: 0, approved: 2, retired: 1 });
  });
});
