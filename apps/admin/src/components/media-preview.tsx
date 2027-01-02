'use client';
import { useEffect, useRef, useState } from 'react';
import { Film, LayoutList } from 'lucide-react';
import { apiBlob } from '@/lib/api';

/** A library video as the customer would see it at the top of a message: a tile that loads and plays the real file when pressed. */
export function MessageVideo({ id, name, status }: { id: string; name: string | null; status: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  useEffect(() => { if (urlRef.current) { URL.revokeObjectURL(urlRef.current); urlRef.current = null; } setSrc(null); setError(null); }, [id]);
  const load = async () => {
    setLoading(true); setError(null);
    try { const b = await apiBlob(`/videos/${id}/file`); const u = URL.createObjectURL(b); urlRef.current = u; setSrc(u); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not load the video'); }
    finally { setLoading(false); }
  };
  return <div className="overflow-hidden rounded-xl bg-black">
    {src ? <video src={src} controls autoPlay preload="metadata" className="max-h-64 w-full" aria-label={`Video: ${name ?? 'video'}`} />
      : <button type="button" onClick={load} disabled={loading} className="flex h-40 w-full flex-col items-center justify-center gap-2 text-sm text-white/90 hover:bg-white/5 disabled:opacity-70">
        <Film size={26} aria-hidden /><span>{loading ? 'Loading the video…' : `Play video${name ? `: ${name}` : ''}`}</span></button>}
    {error && <p role="alert" className="bg-hot-soft px-3 py-2 text-xs text-hot">{error}</p>}
    {status !== 'approved' && <p className="bg-warm-soft px-3 py-1.5 text-xs text-warm">This video is not approved yet.</p>}
  </div>;
}

/** A carousel's place in the preview (the cards themselves are edited on the Carousel page). */
export function MessageCarouselTile({ name, cards }: { name: string | null; cards: number }) {
  return <div className="flex items-center gap-2 rounded-xl bg-sunken px-3 py-3 text-sm text-ink-2"><LayoutList size={16} className="shrink-0 text-muted" aria-hidden />
    <span className="min-w-0 truncate">Carousel{name ? `: ${name}` : ''}, {cards} {cards === 1 ? 'card' : 'cards'}</span></div>;
}
