import { cx } from './ui';

/** A call transcript as a conversation. "AI:" lines sit on the left in the brand tint; the other speaker is on the right. Text is shown exactly as kept. */
export function Transcript({ text }: { text: string }) {
  const lines = text.split('\n').filter(Boolean).map((line) => {
    const m = /^([^:]{1,24}):\s*(.*)$/.exec(line);
    return m ? { who: m[1]!, body: m[2]! } : { who: '', body: line };
  });
  return <ol className="space-y-2 rounded-xl border border-line bg-sunken/40 p-3 text-sm" aria-label="Transcript">{lines.map((l, i) => {
    const ai = l.who === 'AI';
    return <li key={i} className={cx('flex', l.who && !ai ? 'justify-end' : 'justify-start')}>
      <div className={cx('max-w-[85%] rounded-xl px-3 py-2', ai ? 'rounded-bl-sm bg-brand-soft' : l.who ? 'rounded-br-sm border border-line bg-card' : 'text-muted')}>
        {l.who && <p className={cx('mb-0.5 text-[11px] font-semibold', ai ? 'text-brand' : 'text-muted')}>{l.who}</p>}
        <p className="whitespace-pre-wrap break-words">{l.body}</p></div></li>;
  })}</ol>;
}
