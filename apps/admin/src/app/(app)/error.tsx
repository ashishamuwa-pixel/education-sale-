'use client';
import { useEffect } from 'react';
import { Card, ErrorState } from '@/components/ui';

/** A screen broke while drawing. The sidebar and top bar stay; this panel replaces just the screen, and Try again redraws it. */
export default function ScreenError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error('Screen error', error.digest ?? ''); }, [error]);
  return <div className="mx-auto max-w-xl pt-10"><Card><ErrorState title="Something went wrong on this screen" message="Nothing you did was lost. Try again, and if it keeps happening tell whoever looks after the CRM." onRetry={reset} /></Card></div>;
}
