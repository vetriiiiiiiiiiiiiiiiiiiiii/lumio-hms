/**
 * Limited offline saving: only vitals, nursing notes and medicine doses may be saved while the
 * server cannot be reached. Bookings, payments, dispensing and everything else still need the
 * connection, because a copy saved later could clash with what others did meanwhile.
 *
 * Entries stay in memory only (never on the disk of a shared computer). Each carries an id made
 * here, so sending it again after a lost answer is stored once by the server. Entries are sent in
 * the order they were made, only for the person who made them. An entry the server refuses (the
 * dose was recorded by someone else, the patient was discharged) is kept for the nurse to see and
 * is never retried silently. Entries older than 12 hours are not sent: by then a nurse should
 * re-check and enter them again.
 *
 * Plain module with no Electron or DOM imports, so node --test can check it.
 */
export type EntryKind = 'observation' | 'note' | 'dose';
export type EntryState = 'waiting' | 'rejected' | 'expired';

export interface QueuedEntry {
  id: string;
  kind: EntryKind;
  /** Shown to the nurse, e.g. "Vitals · LUM-ADM-000012 · Anitha R". */
  label: string;
  path: string;
  body: Record<string, unknown>;
  userId: string;
  createdAt: number;
  state: EntryState;
  error?: string;
}

export type SendResult = { ok: true } | { rejected: string } | { offline: true };

const PATHS: Array<[RegExp, EntryKind]> = [
  [/^\/hospitals\/[0-9a-f-]{36}\/admissions\/[0-9a-f-]{36}\/observations$/, 'observation'],
  [/^\/hospitals\/[0-9a-f-]{36}\/admissions\/[0-9a-f-]{36}\/notes$/, 'note'],
  [/^\/hospitals\/[0-9a-f-]{36}\/admissions\/[0-9a-f-]{36}\/administrations$/, 'dose'],
];

export class OfflineQueue {
  private entries: QueuedEntry[] = [];
  private readonly listeners = new Set<(e: readonly QueuedEntry[]) => void>();
  private flushing: Promise<void> | null = null;

  constructor(private readonly maxAgeMs = 12 * 60 * 60_000, private readonly maxEntries = 200) {}

  /** Which writes may wait for the connection. Everything else is refused while offline. */
  static kindOf(method: string, path: string): EntryKind | null {
    if (method !== 'POST') return null;
    for (const [re, kind] of PATHS) if (re.test(path)) return kind;
    return null;
  }

  /**
   * Fixes the entry's time to when it was made: vitals taken, note written, dose given. Without it
   * the server would stamp the sync time.
   */
  static stamp(kind: EntryKind, body: Record<string, unknown>, now = Date.now()): Record<string, unknown> {
    const at = new Date(now).toISOString();
    if (kind === 'observation') return { recordedAt: at, ...body };
    if (kind === 'note') return { writtenAt: at, ...body };
    return body.status === 'ADMINISTERED' ? { administeredAt: at, ...body } : body;
  }

  add(e: Omit<QueuedEntry, 'state' | 'createdAt'>, now = Date.now()): QueuedEntry {
    if (this.entries.filter((x) => x.state === 'waiting').length >= this.maxEntries) throw new Error('Too many entries are waiting to sync. Reconnect before saving more.');
    const entry: QueuedEntry = { ...e, createdAt: now, state: 'waiting' };
    this.entries.push(entry);
    this.emit();
    return entry;
  }

  get all(): readonly QueuedEntry[] {
    return this.entries;
  }

  waitingFor(userId: string): number {
    return this.entries.filter((e) => e.state === 'waiting' && e.userId === userId).length;
  }

  /** Sends waiting entries in order; stops at the first one that cannot reach the server. */
  flush(userId: string, send: (e: QueuedEntry) => Promise<SendResult>, now = () => Date.now()): Promise<void> {
    this.flushing ??= (async () => {
      try {
        for (const e of [...this.entries]) {
          if (e.state !== 'waiting' || e.userId !== userId) continue;
          if (now() - e.createdAt > this.maxAgeMs) {
            this.update(e, { state: 'expired', error: 'Not sent: more than 12 hours old. Check the patient and enter it again.' });
            continue;
          }
          const r = await send(e);
          if ('offline' in r) return;
          if ('ok' in r) this.entries = this.entries.filter((x) => x.id !== e.id);
          else this.update(e, { state: 'rejected', error: r.rejected });
          this.emit();
        }
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  /** The nurse has seen a refused or expired entry. */
  dismiss(id: string): void {
    this.entries = this.entries.filter((e) => !(e.id === id && e.state !== 'waiting'));
    this.emit();
  }

  /** Signing out discards everything, as with the sign-in itself. */
  clear(): void {
    this.entries = [];
    this.emit();
  }

  subscribe(fn: (e: readonly QueuedEntry[]) => void): () => void {
    this.listeners.add(fn);
    fn(this.entries);
    return () => this.listeners.delete(fn);
  }

  private update(e: QueuedEntry, patch: Partial<QueuedEntry>) {
    this.entries = this.entries.map((x) => (x.id === e.id ? { ...x, ...patch } : x));
  }

  private emit() {
    for (const fn of this.listeners) fn(this.entries);
  }
}
