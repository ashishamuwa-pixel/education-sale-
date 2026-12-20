import { cx } from './ui';

/** A call transcript as lines. "AI:" lines are in the brand colour; the other speaker is plain. */
export function Transcript({ text }: { text: string }) {
  return <div className="space-y-1.5 rounded-xl bg-page p-3 text-sm" aria-label="Transcript">{text.split('\n').filter(Boolean).map((line, i) => {
    const m = /^([^:]{1,24}):\s*(.*)$/.exec(line);
    return <p key={i}>{m ? <><span className={cx('font-semibold', m[1] === 'AI' ? 'text-brand' : 'text-ink')}>{m[1]}:</span> {m[2]}</> : line}</p>;
  })}</div>;
}
