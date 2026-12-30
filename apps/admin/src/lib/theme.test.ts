import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_BOOT, THEME_KEY, applyTheme, readTheme } from './theme';

function fakeBrowser(stored?: string) {
  const data = new Map<string, string>(stored ? [[THEME_KEY, stored]] : []);
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
  const root = { dataset: {} as Record<string, string> };
  vi.stubGlobal('document', { documentElement: root });
  return { data, root };
}
afterEach(() => vi.unstubAllGlobals());

describe('the theme', () => {
  it('is dark until someone picks light', () => {
    fakeBrowser(); expect(readTheme()).toBe('dark');
    fakeBrowser('light'); expect(readTheme()).toBe('light');
    fakeBrowser('something odd'); expect(readTheme()).toBe('dark');
  });
  it('is saved and put on the page', () => {
    const { data, root } = fakeBrowser();
    applyTheme('light');
    expect(root.dataset.theme).toBe('light'); expect(data.get(THEME_KEY)).toBe('light');
  });
  it('is chosen before first paint by the boot script', () => {
    const { root } = fakeBrowser('light');
    new Function(THEME_BOOT)();
    expect(root.dataset.theme).toBe('light');
  });
});
