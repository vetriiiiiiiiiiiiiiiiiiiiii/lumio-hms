import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { deliveryListSchema, liveEventsQuerySchema, notificationListSchema, notificationPreferencesSchema, notificationTemplateSchema } from '@lumio/validation';
import type { z } from 'zod';
import { CurrentAuth, CurrentHospital, HospitalAccess, PlatformAccess, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext, HospitalScope } from '../common/http/request-context';
import { ApiZodBody, ApiZodQuery, ZodBody, ZodQuery } from '../common/http/zod';
import { JobLeaseService } from '../common/cluster/job-lease.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { allowedTopics, topicFor, type LiveEvent, type LiveTopic } from '../realtime/topics';
import { NotificationService } from './notification.service';
import { OutboxWorker } from './outbox.worker';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** The patient's own notifications and channel choices. */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalNotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  private async patientId(auth: AuthContext) {
    const a = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!a) throw Errors.notFound('Patient profile');
    return a.patientId;
  }

  @Get('notifications')
  @SelfAccess('self.records.read')
  @ApiZodQuery(notificationListSchema)
  @ApiOperation({ summary: 'My notifications, newest first, with the unread count' })
  async list(@CurrentAuth() a: AuthContext, @ZodQuery(notificationListSchema) q: z.output<typeof notificationListSchema>) {
    return this.notifications.listForPatient(await this.patientId(a), q);
  }

  @Post('notifications/read-all')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'Mark all my notifications read' })
  async readAll(@CurrentAuth() a: AuthContext) {
    return this.notifications.markRead(await this.patientId(a), 'all');
  }

  @Post('notifications/:id/read')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'Mark one notification read' })
  async read(@CurrentAuth() a: AuthContext, @Param('id', uuidPipe) id: string) {
    return this.notifications.markRead(await this.patientId(a), id);
  }

  @Get('notification-preferences')
  @SelfAccess('self.profile.manage')
  @ApiOperation({ summary: 'My channels: on/off, consent, and whether the hospital has the channel connected' })
  async prefs(@CurrentAuth() a: AuthContext) {
    return this.notifications.preferences(await this.patientId(a));
  }

  @Put('notification-preferences')
  @SelfAccess('self.profile.manage')
  @ApiZodBody(notificationPreferencesSchema)
  @ApiOperation({ summary: 'Turn channels on or off (SMS, WhatsApp and calls also record or withdraw consent)' })
  async setPrefs(@CurrentAuth() a: AuthContext, @ZodBody(notificationPreferencesSchema) body: z.output<typeof notificationPreferencesSchema>) {
    return this.notifications.setPreferences(await this.patientId(a), a.userId, body);
  }
}

/** Hospital administration of messages, plus missed-event recovery for live screens. */
@ApiTags('notifications')
@ApiBearerAuth()
@Controller('hospitals/:hospitalId')
export class HospitalNotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  @Get('notifications/deliveries')
  @HospitalAccess('notification.manage')
  @ApiZodQuery(deliveryListSchema)
  @ApiOperation({ summary: 'Delivery log (masked destinations) with counts by channel and status' })
  async deliveries(@CurrentHospital() s: HospitalScope, @ZodQuery(deliveryListSchema) q: z.output<typeof deliveryListSchema>) {
    return this.notifications.deliveries(s.hospitalId, q);
  }

  @Post('notifications/deliveries/:id/retry')
  @HospitalAccess('notification.manage')
  @ApiOperation({ summary: 'Retry a failed delivery' })
  async retry(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @Param('id', uuidPipe) id: string) {
    return this.notifications.retry(s.hospitalId, a.userId, id);
  }

  @Get('notifications/templates')
  @HospitalAccess('notification.manage')
  @ApiOperation({ summary: 'Built-in wording per event and this hospital’s overrides' })
  async templates(@CurrentHospital() s: HospitalScope) {
    return this.notifications.templates(s.hospitalId);
  }

  @Put('notifications/templates')
  @HospitalAccess('notification.manage')
  @ApiZodBody(notificationTemplateSchema)
  @ApiOperation({ summary: 'Override the wording of one event on one channel for this hospital' })
  async saveTemplate(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @ZodBody(notificationTemplateSchema) body: z.output<typeof notificationTemplateSchema>) {
    return this.notifications.saveTemplate(s.hospitalId, a.userId, body);
  }

  @Delete('notifications/templates/:id')
  @HospitalAccess('notification.manage')
  @ApiOperation({ summary: 'Remove an override (the built-in wording applies again)' })
  async removeTemplate(@CurrentAuth() a: AuthContext, @CurrentHospital() s: HospitalScope, @Param('id', uuidPipe) id: string) {
    return this.notifications.removeTemplate(s.hospitalId, a.userId, id);
  }

  @Get('live/events')
  @HospitalAccess('hospital.read')
  @ApiZodQuery(liveEventsQuerySchema)
  @ApiOperation({ summary: 'Events after a cursor, for topics you may follow (recover what a live screen missed). Without a cursor: a starting cursor and no events.' })
  async events(@CurrentHospital() s: HospitalScope, @ZodQuery(liveEventsQuerySchema) q: z.output<typeof liveEventsQuerySchema>) {
    const mine = allowedTopics(s.permissions);
    const topics = (q.topics ?? mine).filter((t: LiveTopic) => mine.includes(t));
    let after: { at: Date; id: string } | null = null;
    if (q.after) {
      const [at, id] = q.after.split('_');
      if (!at || !id || Number.isNaN(Date.parse(at))) throw Errors.badRequest('Invalid cursor', 'VALIDATION_FAILED');
      after = { at: new Date(at), id };
    }
    const prefixes = topicPrefixes(topics);
    if (!after) {
      // First call: no history, just a starting point. Screens load current state from the API.
      const latest = await this.prisma.transactionalOutbox.findFirst({ where: { hospitalId: s.hospitalId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, createdAt: true } });
      return { topics, events: [], cursor: latest ? `${latest.createdAt.toISOString()}_${latest.id}` : `${new Date(0).toISOString()}_00000000-0000-0000-0000-000000000000` };
    }
    const rows = prefixes.length
      ? await this.prisma.transactionalOutbox.findMany({
          where: {
            hospitalId: s.hospitalId,
            AND: [
              { OR: prefixes.map((p) => ({ eventType: { startsWith: p } })) },
              { OR: [{ createdAt: { gt: after.at } }, { createdAt: after.at, id: { gt: after.id } }] },
            ],
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: q.limit,
          select: { id: true, eventType: true, aggregateType: true, aggregateId: true, createdAt: true },
        })
      : [];
    const events: LiveEvent[] = rows.flatMap((r) => {
      const topic = topicFor(r.eventType);
      return topic && topics.includes(topic) ? [{ id: r.id, type: r.eventType, topic, entity: r.aggregateType, entityId: r.aggregateId, at: r.createdAt.toISOString() }] : [];
    });
    const last = rows[rows.length - 1];
    return { topics, events, cursor: last ? `${last.createdAt.toISOString()}_${last.id}` : q.after! };
  }
}

/** Platform view of the event pipeline: counts and errors only, never payloads or patient data. */
@ApiTags('platform')
@ApiBearerAuth()
@Controller('platform/jobs')
export class PlatformJobsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: OutboxWorker,
    private readonly leases: JobLeaseService,
  ) {}

  @Get()
  @PlatformAccess('platform.system.read')
  @ApiOperation({ summary: 'Outbox relay and notification delivery health' })
  async status() {
    const [outbox, oldest, failed, deliveries, periodic] = await Promise.all([
      this.prisma.transactionalOutbox.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.transactionalOutbox.findFirst({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
      this.prisma.transactionalOutbox.findMany({ where: { status: 'FAILED' }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, eventType: true, attempts: true, lastError: true, createdAt: true } }),
      this.prisma.notificationDelivery.groupBy({ by: ['channel', 'status'], _count: { _all: true } }),
      this.leases.list(),
    ]);
    return {
      workersEnabled: this.worker.enabled,
      outbox: Object.fromEntries(outbox.map((o) => [o.status, o._count._all])),
      oldestPendingSeconds: oldest ? Math.round((Date.now() - oldest.createdAt.getTime()) / 1000) : 0,
      recentFailures: failed.map((f) => ({ ...f, createdAt: f.createdAt.toISOString() })),
      deliveries: deliveries.map((d) => ({ channel: d.channel, status: d.status, count: d._count._all })),
      /** Scheduled jobs that run once across all API servers: when each last ran, how, and on which server. */
      periodicJobs: periodic.map((j) => ({ name: j.name, lastRunAt: j.lastRunAt?.toISOString() ?? null, ok: j.lastOk, server: j.lastHolder })),
    };
  }
}

function topicPrefixes(topics: LiveTopic[]): string[] {
  const map: Record<LiveTopic, string[]> = {
    appointments: ['appointment.', 'patient.checked_in', 'visit.', 'doctor.schedule_changed'],
    clinical: ['consultation.', 'prescription.', 'referral.'],
    lab: ['lab.'],
    radiology: ['radiology.'],
    pharmacy: ['pharmacy.'],
    inventory: ['inventory.'],
    billing: ['billing.'],
    ipd: ['admission.', 'bed.', 'patient.discharged', 'discharge_summary.'],
    voice: ['voice.'],
  };
  return topics.flatMap((t) => map[t]);
}
