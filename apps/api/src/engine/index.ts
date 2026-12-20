import { env } from '../env';
import { LiveEngine } from './live';
import { MockEngine } from './mock/engine';
import type { AutomationEngine } from './types';

let current: AutomationEngine | undefined;
/** The engine this deployment talks to, chosen by ENGINE_MODE. One instance per process. */
export function getEngine(): AutomationEngine {
  return (current ??= env().ENGINE_MODE === 'live' ? new LiveEngine() : new MockEngine());
}
export const setEngineForTests = (e: AutomationEngine | undefined) => { current = e; };
export type { AutomationEngine } from './types';
