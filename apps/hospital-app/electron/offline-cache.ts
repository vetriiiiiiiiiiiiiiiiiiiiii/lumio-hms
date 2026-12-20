/**
 * Offline mode for the hospital app: a read-only copy of screens already loaded in this session.
 *
 * Kept in memory only, like the sign-in itself: nothing about patients is written to the disk of a
 * shared hospital computer, and signing out or closing the app clears it. Changes are never queued
 * while offline: a booking, payment or dispense saved later could clash with what others did in
 * the meantime (double booking, double payment), so the app refuses them until the server is back.
 *
 * Plain module with no Electron or DOM imports, so the renderer can use it and node --test can check it.
 */
export interface Cached {
  body: unknown;
  /** When the server sent it (ms since epoch). */
  at: number;
}

export class OfflineCache {
  private readonly entries = new Map<string, Cached>();

  constructor(
    private readonly maxEntries = 300,
    /** Older copies are not shown: by then they are too likely to mislead. */
    private readonly maxAgeMs = 12 * 60 * 60_000,
  ) {}

  /** Only reads are kept, and never files or sign-in responses. */
  static cacheable(method: string, path: string): boolean {
    return method === 'GET' && !path.startsWith('/auth/') && !/\/download(\?|$)/.test(path);
  }

  put(key: string, body: unknown, now = Date.now()): void {
    this.entries.delete(key);
    this.entries.set(key, { body, at: now });
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
  }

  get(key: string, now = Date.now()): Cached | null {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (now - hit.at > this.maxAgeMs) {
      this.entries.delete(key);
      return null;
    }
    return hit;
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

export type OfflineState = { offline: false } | { offline: true; showingSavedFrom: number | null };

/** Small observable for the "offline" banner. */
export class OfflineStatus {
  private state: OfflineState = { offline: false };
  private readonly listeners = new Set<(s: OfflineState) => void>();

  get current(): OfflineState {
    return this.state;
  }

  subscribe(fn: (s: OfflineState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  /** A request reached the server. */
  online(): void {
    if (this.state.offline) this.set({ offline: false });
  }

  /** A request failed to reach the server; `savedAt` when a saved copy was shown instead. */
  failed(savedAt: number | null): void {
    const prev = this.state.offline ? this.state.showingSavedFrom : null;
    // Show the oldest copy on screen, so the banner never overstates how fresh the data is.
    const showing = savedAt === null ? prev : prev === null ? savedAt : Math.min(prev, savedAt);
    this.set({ offline: true, showingSavedFrom: showing });
  }

  private set(s: OfflineState) {
    this.state = s;
    for (const fn of this.listeners) fn(s);
  }
}
