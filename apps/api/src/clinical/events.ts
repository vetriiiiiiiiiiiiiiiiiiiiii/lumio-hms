import type { Prisma } from '@lumio/db';
import type { AuditService } from '../audit/audit.service';
import type { ClinicalCtx, Tx } from './context';

/** Audit row + outbox event in the caller's transaction. Metadata: ids and codes only. */
export async function clinicalEvent(
  audit: AuditService,
  tx: Tx,
  ctx: ClinicalCtx,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, string | number | boolean | null>,
  outbox?: { eventType: string; payload: Prisma.InputJsonValue },
) {
  await audit.record(
    {
      actorType: ctx.actor.type,
      actorUserId: ctx.actor.userId,
      action,
      entityType,
      entityId,
      hospitalId: ctx.scope.hospitalId,
      organizationId: ctx.scope.organizationId,
      accessVia: ctx.scope.via,
      requestId: ctx.actor.client?.requestId ?? null,
      ipAddress: ctx.actor.client?.ipAddress ?? null,
      userAgent: ctx.actor.client?.userAgent ?? null,
      metadata,
    },
    tx,
  );
  if (outbox) {
    await tx.transactionalOutbox.create({
      data: { eventType: outbox.eventType, aggregateType: entityType, aggregateId: entityId, hospitalId: ctx.scope.hospitalId, payload: outbox.payload },
    });
  }
}
