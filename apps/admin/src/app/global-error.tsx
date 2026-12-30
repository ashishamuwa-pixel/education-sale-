'use client';
import './globals.css';

/** The last safety net: the whole app failed to draw (even the page frame). Kept plain on purpose, with no app components. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <html lang="en" data-theme="dark"><body>
    <main className="grid min-h-screen place-items-center p-4">
      <div role="alert" className="w-full max-w-md rounded-2xl border border-line bg-card p-6 text-center shadow-card">
        <h1 className="text-lg font-semibold">Something went wrong</h1>
        <p className="mt-1 text-sm text-muted">The app could not be drawn. Try again, or reload the page.</p>
        <button type="button" onClick={reset} className="mt-4 inline-flex h-10 items-center justify-center rounded-xl border border-line px-4 text-sm font-medium hover:bg-sunken">Try again</button>
      </div>
    </main>
  </body></html>;
}
