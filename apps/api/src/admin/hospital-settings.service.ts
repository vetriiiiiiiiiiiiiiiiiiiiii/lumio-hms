import { Injectable } from '@nestjs/common';
import type { Prisma } from '@lumio/db';
import { AuditService } from '../audit/audit.service';
import type { AuthContext, ClientInfo, HospitalScope } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';

const PROFILE = ['name', 'legalName', 'phone', 'email', 'addressLine1', 'addressLine2', 'city', 'state', 'postalCode'] as const;
const DOCUMENT = ['registrationNumber', 'documentFooter'] as const;
type Input = Partial<Record<(typeof PROFILE)[number] | (typeof DOCUMENT)[number], string | null | undefined>>;

const SELECT = {
  id: true, code: true, name: true, legalName: true, status: true, timezone: true, phone: true, email: true,
  addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true, country: true, settings: true, updatedAt: true,
} satisfies Prisma.HospitalSelect;

/** The hospital's own profile and what its printed documents carry. */
@Injectable()
export class HospitalSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private view(h: Prisma.HospitalGetPayload<{ select: typeof SELECT }>) {
    const s = (h.settings ?? {}) as Record<string, unknown>;
    const { settings: _s, ...rest } = h;
    return { ...rest, documents: { registrationNumber: (s.registrationNumber as string) ?? null, documentFooter: (s.documentFooter as string) ?? null } };
  }

  async get(hospitalId: string) {
    return this.view(await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: SELECT }));
  }

  async update(scope: HospitalScope, actor: AuthContext, input: Input, client: ClientInfo) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.hospital.findUniqueOrThrow({ where: { id: scope.hospitalId }, select: SELECT });
      const data: Prisma.HospitalUpdateInput = {};
      const changed: string[] = [];
      for (const k of PROFILE) {
        if (input[k] === undefined) continue;
        if (k === 'name' && input[k] === null) continue;
        if ((before[k] ?? null) !== input[k]) {
          (data as Record<string, unknown>)[k] = input[k];
          changed.push(k);
        }
      }
      const settings = { ...((before.settings ?? {}) as Record<string, unknown>) };
      for (const k of DOCUMENT) {
        if (input[k] === undefined) continue;
        if ((settings[k] ?? null) !== input[k]) {
          if (input[k] === null) delete settings[k];
          else settings[k] = input[k];
          changed.push(k);
        }
      }
      if (!changed.length) return this.view(before);
      if (DOCUMENT.some((k) => changed.includes(k))) data.settings = settings as Prisma.InputJsonValue;
      const after = await tx.hospital.update({ where: { id: scope.hospitalId }, data, select: SELECT });
      await this.audit.record(
        { actorType: 'USER', actorUserId: actor.userId, action: 'hospital.settings_updated', entityType: 'Hospital', entityId: scope.hospitalId, hospitalId: scope.hospitalId, organizationId: scope.organizationId, accessVia: scope.via, metadata: { changed }, ...client },
        tx,
      );
      return this.view(after);
    });
  }
}
