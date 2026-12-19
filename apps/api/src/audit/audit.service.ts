import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@lumio/db';
import { PrismaService } from '../common/prisma/prisma.service';

export interface AuditEntry {
  actorType: 'USER' | 'PATIENT' | 'SYSTEM' | 'AI_AGENT';
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  organizationId?: string | null;
  hospitalId?: string | null;
  outcome?: 'SUCCESS' | 'DENIED' | 'FAILURE';
  accessVia?: string | null;
  requestId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  /** Identifiers and field names only. Never PHI, passwords or tokens. */
  metadata?: Prisma.InputJsonValue;
}

type Db = Pick<PrismaService, 'auditLog'> | Prisma.TransactionClient;

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes an audit entry. Pass `tx` to make the audit row part of the business transaction
   * (required for sensitive changes: if the audit write fails, the change rolls back).
   */
  async record(entry: AuditEntry, tx?: Db): Promise<void> {
    const db = tx ?? this.prisma;
    const data = {
      actorType: entry.actorType,
      actorUserId: entry.actorUserId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      organizationId: entry.organizationId ?? null,
      hospitalId: entry.hospitalId ?? null,
      outcome: entry.outcome ?? 'SUCCESS',
      accessVia: entry.accessVia ?? null,
      requestId: entry.requestId ?? null,
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
      metadata: entry.metadata,
    };
    if (tx) {
      await db.auditLog.create({ data });
      return;
    }
    try {
      await db.auditLog.create({ data });
    } catch (err) {
      // Stand-alone audit writes (e.g. denials) must not mask the original response, but are never silently lost.
      this.logger.error({ msg: 'audit write failed', action: entry.action, error: (err as Error).message });
    }
  }
}
