import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { dbScope } from '../prisma/db-scope';
import { Reflector } from '@nestjs/core';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service';
import { Errors } from '../http/app-exception';
import { clientInfo, type AppRequest } from '../http/request-context';
import { AccessControlService } from './access-control.service';
import { ACCESS_RULE, ALLOW_MFA_PENDING, IS_PUBLIC, type AccessRule } from './decorators';

const uuid = z.uuid();

/**
 * Global guard #2: authorization. Fails closed — a non-public route without an access rule is
 * rejected. Hospital routes resolve permissions for the `:hospitalId` in the URL only.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessControlService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const auth = req.auth;
    if (!auth) throw Errors.unauthorized();

    if (auth.mfaEnrollmentRequired && !this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_PENDING, targets)) {
      throw Errors.forbidden('Set up two-factor authentication to continue.', 'MFA_ENROLLMENT_REQUIRED');
    }

    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, targets);
    if (!rule) throw Errors.forbidden('Route has no access rule', 'ACCESS_RULE_MISSING');

    switch (rule.kind) {
      case 'authenticated':
        return true;

      case 'platform': {
        const perms = await this.access.platformPermissions(auth.userId);
        this.requireAll(perms, rule.permissions);
        req.platformPermissions = perms;
        return true;
      }

      case 'self': {
        // Patient self-service needs the PATIENT role, which comes with a patient profile. Staff and
        // platform accounts that added a patient profile have it too (one email for both).
        const perms = await this.access.selfPermissions(auth.userId);
        if (perms.size === 0) throw Errors.forbidden('This account has no patient profile', 'NO_PATIENT_PROFILE');
        this.requireAll(perms, rule.permissions);
        req.selfPermissions = perms;
        return true;
      }

      case 'hospital': {
        const raw = req.params.hospitalId;
        const hospitalId = typeof raw === 'string' ? raw : undefined;
        if (!hospitalId || !uuid.safeParse(hospitalId).success) throw Errors.notFound('Hospital');
        const result = await this.access.hospitalAccess(auth.userId, hospitalId);
        if (!result.hospital || !result.hasAccess || result.via === 'none') {
          await this.audit.record({
            actorType: 'USER',
            actorUserId: auth.userId,
            action: 'hospital.access_denied',
            entityType: 'Hospital',
            entityId: hospitalId,
            hospitalId: result.hospital ? hospitalId : null,
            outcome: 'DENIED',
            ...clientInfo(req),
            metadata: { route: req.route?.path ?? null, method: req.method },
          });
          throw Errors.forbidden('You do not have access to this hospital', 'HOSPITAL_ACCESS_DENIED');
        }
        if (result.hospital.status !== 'ACTIVE') {
          throw Errors.forbidden('This hospital is not active', 'HOSPITAL_NOT_ACTIVE');
        }
        this.requireAll(result.permissions, rule.permissions);
        if (result.via === 'support') {
          // Every request made through a support grant is on the hospital's audit trail.
          await this.audit.record({
            actorType: 'USER',
            actorUserId: auth.userId,
            action: 'support_access.used',
            entityType: 'Hospital',
            entityId: hospitalId,
            hospitalId,
            organizationId: result.hospital.organizationId,
            accessVia: 'support',
            ...clientInfo(req),
            metadata: { route: req.route?.path ?? null, method: req.method },
          });
        }
        // Database-level isolation for the rest of this request (row-level security).
        dbScope.restrict(result.hospital.id);
        req.hospitalScope = {
          hospitalId: result.hospital.id,
          organizationId: result.hospital.organizationId,
          permissions: result.permissions,
          via: result.via,
        };
        return true;
      }
    }
  }

  private requireAll(held: ReadonlySet<string>, required: readonly string[]): void {
    const missing = required.filter((p) => !held.has(p));
    if (missing.length) throw Errors.forbidden('You do not have permission to perform this action', 'PERMISSION_DENIED');
  }
}
