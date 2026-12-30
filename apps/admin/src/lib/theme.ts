/** Dark is the default look; the choice is saved in this browser only. */
export type Theme = 'dark' | 'light';
export const THEME_KEY = 'crm-theme';

export const readTheme = (): Theme => {
  try { return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
};
export const applyTheme = (t: Theme) => {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch { /* private mode: the choice just is not remembered */ }
};
/** Runs before the first paint (see the layout) so a light-theme user never sees a dark flash. */
export const THEME_BOOT = `try{document.documentElement.dataset.theme=localStorage.getItem('${THEME_KEY}')==='light'?'light':'dark'}catch(e){document.documentElement.dataset.theme='dark'}`;
