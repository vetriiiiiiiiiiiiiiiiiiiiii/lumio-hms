import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, auth, getServer } from './api';

/** Mirrors the server's live topics (apps/api/src/realtime/topics.ts). */
export type LiveTopic = 'appointments' | 'clinical' | 'lab' | 'radiology' | 'pharmacy' | 'inventory' | 'billing' | 'ipd' | 'voice';
export interface LiveEvent { id: string; type: string; topic: LiveTopic; entity: string; entityId: string; at: string }
type Listener = (e: LiveEvent) => void;

/**
 * One Socket.IO connection for the whole app. Messages only say that something changed; screens
 * re-read through the API. After a disconnect, missed events are fetched from /live/events so a
 * screen never stays stale, and the database stays the source of truth.
 */
class LiveClient {
  private socket: Socket | null = null;
  private hospitalId: string | null = null;
  private cursor: string | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly seen = new Set<string>();
  private readonly statusListeners = new Set<(s: boolean) => void>();
  connected = false;

  async start(hospitalId: string) {
    if (this.hospitalId === hospitalId && this.socket) return;
    this.stop();
    this.hospitalId = hospitalId;
    try {
      this.cursor = (await api<{ cursor: string }>(`/hospitals/${hospitalId}/live/events`)).cursor;
    } catch {
      this.cursor = null;
    }
    const s = io(getServer(), {
      path: '/api/v1/realtime',
      transports: ['websocket'],
      auth: (cb) => cb({ token: auth.accessToken ?? '' }),
      reconnectionDelay: 2000,
      reconnectionDelayMax: 30_000,
    });
    this.socket = s;
    s.on('ready', () => void this.onReady());
    s.on('event', (e: LiveEvent) => this.dispatch(e));
    s.on('disconnect', (reason) => {
      this.setConnected(false);
      // The server closes the socket when the access token expires: refresh it, then reconnect.
      if (reason === 'io server disconnect') setTimeout(() => void api('/auth/me').then(() => s.connect()).catch(() => undefined), 1000);
    });
  }

  stop() {
    this.socket?.disconnect();
    this.socket = null;
    this.hospitalId = null;
    this.setConnected(false);
  }

  private async onReady() {
    if (!this.socket || !this.hospitalId) return;
    const ack = (await this.socket.emitWithAck('subscribe', { hospitalId: this.hospitalId })) as { ok: boolean };
    this.setConnected(ack.ok);
    await this.catchUp();
  }

  private async catchUp() {
    if (!this.hospitalId || !this.cursor) return;
    try {
      for (let i = 0; i < 5; i++) {
        const after: string = this.cursor ?? '';
        const r: { events: LiveEvent[]; cursor: string } = await api(`/hospitals/${this.hospitalId}/live/events?after=${encodeURIComponent(after)}`);
        this.cursor = r.cursor;
        r.events.forEach((e: LiveEvent) => this.dispatch(e));
        if (r.events.length < 200) break;
      }
    } catch {
      /* the next reconnect tries again */
    }
  }

  private dispatch(e: LiveEvent) {
    if (this.seen.has(e.id)) return;
    this.seen.add(e.id);
    if (this.seen.size > 2000) this.seen.clear();
    this.cursor = `${e.at}_${e.id}` > (this.cursor ?? '') ? `${e.at}_${e.id}` : this.cursor;
    this.listeners.forEach((l) => l(e));
  }

  private setConnected(v: boolean) {
    this.connected = v;
    this.statusListeners.forEach((l) => l(v));
  }

  on(l: Listener) {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }

  onStatus(l: (s: boolean) => void) {
    this.statusListeners.add(l);
    return () => void this.statusListeners.delete(l);
  }
}

export const live = new LiveClient();

/** Re-runs `refresh` (debounced) whenever an event arrives on one of the topics. */
export function useLiveRefresh(topics: LiveTopic[], refresh: () => unknown) {
  const ref = useRef(refresh);
  ref.current = refresh;
  const key = topics.join(',');
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = live.on((e) => {
      if (!key.split(',').includes(e.topic)) return;
      if (t) clearTimeout(t);
      t = setTimeout(() => void ref.current(), 400);
    });
    return () => {
      off();
      if (t) clearTimeout(t);
    };
  }, [key]);
}

export function useLiveStatus() {
  const [on, setOn] = useState(live.connected);
  useEffect(() => live.onStatus(setOn), []);
  return on;
}
