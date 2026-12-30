import { env } from '../env';
import { LiveEngine } from './live';
import { PullEngine } from './pull';
import { BolifyEngine } from './bolify/engine';
import { MockEngine } from './mock/engine';
import type { AutomationEngine } from './types';

let current: AutomationEngine | undefined;
/** The engine this deployment talks to, chosen by ENGINE_MODE. One instance per process. */
export function getEngine(): AutomationEngine {
  const mode = env().ENGINE_MODE;
  return (current ??= mode === 'live' ? new LiveEngine() : mode === 'pull' ? new PullEngine() : mode === 'bolify' ? new BolifyEngine() : new MockEngine());
}
export const setEngineForTests = (e: AutomationEngine | undefined) => { current = e; };
export type { AutomationEngine } from './types';
