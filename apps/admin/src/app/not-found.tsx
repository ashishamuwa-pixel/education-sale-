import Link from 'next/link';
import { SearchX } from 'lucide-react';

export default function NotFound() {
  return <main className="grid min-h-screen place-items-center p-4">
    <div className="w-full max-w-md rounded-2xl border border-line bg-card p-6 text-center shadow-card">
      <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-brand-soft text-brand"><SearchX size={22} aria-hidden /></div>
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="mt-1 text-sm text-muted">There is no screen at this address. It may have been moved, or the link is wrong.</p>
      <Link href="/" className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-gradient-to-r from-grad-a to-grad-b px-4 text-sm font-medium text-white shadow-sm">Go to Home</Link>
    </div>
  </main>;
}
