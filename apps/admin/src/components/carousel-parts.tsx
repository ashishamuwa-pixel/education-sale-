'use client';
import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { apiBlob } from '@/lib/api';
import { cx } from './ui';
import type { CarouselCardItem, PictureItem } from '@/lib/types';

/** Pictures never change once added, so each is fetched once (signed in) and kept for the visit. */
const cache = new Map<string, Promise<string>>();
const urlFor = (id: string) => { let p = cache.get(id); if (!p) { p = apiBlob(`/images/${id}/file`).then((b) => URL.createObjectURL(b)); p.catch(() => cache.delete(id)); cache.set(id, p); } return p; };

export function PictureThumb({ id, alt, className, ratio }: { id: string; alt: string; className?: string; ratio?: number }) {
  const style = ratio ? { aspectRatio: String(ratio) } : undefined;
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { let live = true; setSrc(null); setFailed(false); urlFor(id).then((u) => live && setSrc(u)).catch(() => live && setFailed(true)); return () => { live = false; }; }, [id]);
  if (failed) return <div role="img" aria-label={`${alt} could not be loaded`} style={style} className={cx('flex items-center justify-center bg-sunken text-faint', className)}><ImageOff size={20} aria-hidden /></div>;
  if (!src) return <div aria-hidden style={style} className={cx('animate-pulse bg-sunken', !ratio && 'min-h-24', className)} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} style={style} className={cx('object-cover', className)} />;
}

/** What a lead would swipe through: the intro words (if given) in a message bubble, then the cards side by side. Pictures come from the shelf; nothing is sent. */
export function CarouselPreview({ cards, images, intro, className }: { cards: CarouselCardItem[]; images: PictureItem[]; intro?: string; className?: string }) {
  const by = new Map(images.map((i) => [i.id, i]));
  return <div className={cx('rounded-2xl bg-sunken p-3', className)} role="group" aria-label="Preview of the carousel">
    {intro && <div className="mb-2 max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-good-soft px-3 py-2 text-sm text-ink">{intro}</div>}
    <ol className="flex snap-x gap-2 overflow-x-auto pb-1" aria-label="Cards in the preview">
      {cards.map((c, i) => { const p = by.get(c.imageId);
        return <li key={i} className="w-44 shrink-0 snap-start overflow-hidden rounded-2xl bg-card shadow-card">
          {p ? <PictureThumb id={p.id} alt={`Picture on card ${i + 1}: ${p.name}`} className="w-full" ratio={p.width / p.height} /> : <div className="flex aspect-square items-center justify-center bg-sunken text-xs text-muted">No picture yet</div>}
          <div className="space-y-2 p-2.5"><p className="break-words text-sm text-ink">{c.text || <span className="text-faint">Card text</span>}</p>
            {c.buttons.filter((b) => b.trim() !== '').map((b, j) => <p key={j} className="rounded-full border border-line-2 px-3 py-1.5 text-center text-xs font-medium text-brand">{b}</p>)}</div>
        </li>; })}
    </ol>
  </div>;
}
