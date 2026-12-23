const KEY = 'lumio.largeText';

/** Every size in the app is relative, so one setting on the page makes text and buttons bigger. */
export function applyTextSize(): void {
  document.documentElement.style.fontSize = largeText() ? '118.75%' : '';
}
export function largeText(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}
export function setLargeText(on: boolean): void {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private window: this session only */ }
  document.documentElement.style.fontSize = on ? '118.75%' : '';
}
