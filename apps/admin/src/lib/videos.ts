import type { VideoItem } from './types';

/** A file size people can read: "850 KB", "4.2 MB". Whole KB under 1 MB, one decimal above. */
export function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

/** What is wrong with a file before it is sent, in plain words, or null. The server checks again (and checks it really is an MP4). */
export function checkVideoFile(file: { name: string; size: number }, maxBytes: number): string | null {
  if (file.size === 0) return 'This file is empty';
  if (file.size > maxBytes) return `This video is ${fmtSize(file.size)}. WhatsApp accepts at most ${fmtSize(maxBytes)}, so make it smaller and try again`;
  if (!/\.mp4$/i.test(file.name)) return 'Choose an MP4 video (a file that ends in .mp4)';
  return null;
}

export const videoSpaceText = (l: { usedBytes: number; spaceBytes: number }) => `${fmtSize(l.usedBytes)} of ${fmtSize(l.spaceBytes)} used`;

export const videosByStatus = (items: VideoItem[]) => ({
  draft: items.filter((i) => i.status === 'draft').length, in_review: items.filter((i) => i.status === 'in_review').length,
  approved: items.filter((i) => i.status === 'approved').length, retired: items.filter((i) => i.status === 'retired').length,
});
