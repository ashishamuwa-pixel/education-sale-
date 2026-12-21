import type { ReactNode } from 'react';
import { GraduationCap } from 'lucide-react';
import { Card } from './ui';

/** The centred card the sign-in pages share. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return <div className="flex min-h-screen items-center justify-center p-4">
    <div className="w-full max-w-md">
      <div className="mb-6 flex flex-col items-center text-center">
        <span className="mb-3 flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand to-violet text-white shadow-md"><GraduationCap size={30} /></span>
        <h1 className="text-2xl font-semibold">JK Shah Classes</h1><p className="text-sm text-muted">Admissions CRM</p>
      </div>
      <div className="space-y-4">{children}</div>
    </div>
  </div>;
}
export const AuthCard = ({ children }: { children: ReactNode }) => <Card className="p-6">{children}</Card>;
export const FIELD = 'h-11 w-full rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-slate-50';
export const LABEL = 'mb-1 block text-xs font-medium text-ink';
