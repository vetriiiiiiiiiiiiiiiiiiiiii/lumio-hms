import { Inject, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConnectedSocket, MessageBody, OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { liveTopics } from '@lumio/validation';
import { AccessControlService } from '../common/auth/access-control.service';
import type { AccessTokenClaims } from '../common/auth/jwt-auth.guard';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { PrismaService } from '../common/prisma/prisma.service';
import { allowedTopics, topicFor, type LiveEvent, type LiveTopic } from './topics';

interface SocketData {
  userId: string;
  sessionId: string;
  userType: string;
  patientId: string | null;
  expiresAt: number;
}

/**
 * Live updates (Socket.IO at /api/v1/realtime). The database and REST API stay the source of truth:
 * a message only says "something changed" (ids, no patient details) and screens re-read through the API.
 * Staff join `h:<hospitalId>:<topic>` rooms only for hospitals and topics their permissions allow;
 * a patient account joins the `p:<patientId>` rooms of its own profiles (itself and family members).
 */
@WebSocketGateway({ path: '/api/v1/realtime' })
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger('Realtime');
  private readonly expiry = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly access: AccessControlService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async handleConnection(socket: Socket) {
    try {
      const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : '';
      const claims = await this.jwt.verifyAsync<AccessTokenClaims & { exp: number }>(token, { secret: this.config.JWT_ACCESS_SECRET, algorithms: ['HS256'] });
      if (claims.typ !== 'access') throw new Error('wrong token type');
      const session = await this.liveSession(claims.sid, claims.sub);
      if (!session) throw new Error('session ended');
      const data: SocketData = { userId: claims.sub, sessionId: claims.sid, userType: session.userType, patientId: null, expiresAt: claims.exp * 1000 };
      // Each patient profile the account manages (its own and family members') has a notification room.
      const profiles = await this.prisma.patientPortalAccount.findMany({ where: { userId: claims.sub }, select: { patientId: true, relationship: true } });
      if (session.userType === 'PATIENT' && !profiles.length) throw new Error('no patient record');
      data.patientId = profiles.find((p) => p.relationship === 'SELF')?.patientId ?? profiles[0]?.patientId ?? null;
      for (const p of profiles) await socket.join(`p:${p.patientId}`);
      socket.data = data;
      // The socket lives no longer than the access token; the client reconnects with a fresh one.
      this.expiry.set(socket.id, setTimeout(() => socket.disconnect(true), Math.max(0, data.expiresAt - Date.now())));
      socket.emit('ready', { userType: data.userType });
    } catch {
      socket.emit('error_message', { code: 'AUTH_TOKEN_INVALID', message: 'Sign in again to receive live updates' });
      socket.disconnect(true);
    }
  }

  handleDisconnect(socket: Socket) {
    const t = this.expiry.get(socket.id);
    if (t) clearTimeout(t);
    this.expiry.delete(socket.id);
  }

  /** Join a hospital's live topics. Returns the topics actually joined; others are silently not granted. */
  @SubscribeMessage('subscribe')
  async subscribe(@ConnectedSocket() socket: Socket, @MessageBody() body: { hospitalId?: unknown; topics?: unknown }) {
    const d = socket.data as SocketData | undefined;
    if (!d || d.userType === 'PATIENT') return { ok: false, code: 'FORBIDDEN', topics: [] };
    const hospitalId = typeof body?.hospitalId === 'string' && /^[0-9a-f-]{36}$/i.test(body.hospitalId) ? body.hospitalId : null;
    if (!hospitalId) return { ok: false, code: 'VALIDATION_FAILED', topics: [] };
    const session = await this.liveSession(d.sessionId, d.userId);
    if (!session) {
      socket.disconnect(true);
      return { ok: false, code: 'AUTH_SESSION_REVOKED', topics: [] };
    }
    if (session.mfaRequired) return { ok: false, code: 'MFA_ENROLLMENT_REQUIRED', topics: [] };
    const access = await this.access.hospitalAccess(d.userId, hospitalId);
    if (!access.hasAccess || access.hospital?.status !== 'ACTIVE') return { ok: false, code: 'HOSPITAL_ACCESS_DENIED', topics: [] };
    const wanted = Array.isArray(body.topics) ? (body.topics.filter((t) => (liveTopics as readonly unknown[]).includes(t)) as LiveTopic[]) : [...liveTopics];
    const granted = allowedTopics(access.permissions).filter((t) => wanted.includes(t));
    for (const room of [...socket.rooms]) if (room.startsWith(`h:${hospitalId}:`)) await socket.leave(room);
    for (const t of granted) await socket.join(`h:${hospitalId}:${t}`);
    return { ok: true, topics: granted };
  }

  @SubscribeMessage('unsubscribe')
  async unsubscribe(@ConnectedSocket() socket: Socket, @MessageBody() body: { hospitalId?: unknown }) {
    for (const room of [...socket.rooms]) if (typeof body?.hospitalId === 'string' && room.startsWith(`h:${body.hospitalId}:`)) await socket.leave(room);
    return { ok: true };
  }

  /** Called by the outbox relay after the change is committed. */
  publish(ev: { id: string; eventType: string; aggregateType: string; aggregateId: string; hospitalId: string | null; createdAt: Date }) {
    const topic = topicFor(ev.eventType);
    if (!topic || !ev.hospitalId || !this.server) return;
    const msg: LiveEvent = { id: ev.id, type: ev.eventType, topic, entity: ev.aggregateType, entityId: ev.aggregateId, at: ev.createdAt.toISOString() };
    this.server.to(`h:${ev.hospitalId}:${topic}`).emit('event', msg);
  }

  notifyPatient(patientId: string, notificationId: string) {
    this.server?.to(`p:${patientId}`).emit('notification', { id: notificationId });
  }

  /** Drop this server's sockets whose session was revoked (sign-out elsewhere, admin revocation). Runs on every server. */
  async sweepRevoked() {
    if (!this.server) return;
    const sockets = await this.server.local.fetchSockets();
    const ids = [...new Set(sockets.map((s) => (s.data as SocketData | undefined)?.sessionId).filter((x): x is string => !!x))];
    if (!ids.length) return;
    const live = new Set((await this.prisma.session.findMany({ where: { id: { in: ids }, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } })).map((s) => s.id));
    for (const s of sockets) if (!live.has((s.data as SocketData | undefined)?.sessionId ?? '')) s.disconnect(true);
  }

  private async liveSession(sessionId: string, userId: string) {
    const s = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { userId: true, revokedAt: true, expiresAt: true, user: { select: { status: true, userType: true, mfa: { select: { enabledAt: true } }, roles: { where: { revokedAt: null, role: { requiresMfa: true } }, select: { id: true }, take: 1 } } } },
    });
    if (!s || s.userId !== userId || s.revokedAt || s.expiresAt <= new Date() || s.user.status === 'DISABLED') return null;
    return { userType: s.user.userType as string, mfaRequired: this.config.ENFORCE_PRIVILEGED_MFA && s.user.roles.length > 0 && !s.user.mfa?.enabledAt };
  }
}
