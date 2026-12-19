import { API, createTestApp, type TestContext } from './helpers/app';
import { bearer, createOrgWithHospitals, createUser, login, type TestUser } from './helpers/factory';

/**
 * Hospital isolation and authorization. These are the most important Phase 1 tests:
 * a user's rights in Hospital A must never apply to Hospital B.
 */
describe('Hospital isolation & RBAC (e2e)', () => {
  let ctx: TestContext;
  let orgId: string;
  let hospA: string;
  let hospB: string;
  let otherOrgHosp: string;
  let adminA: TestUser;
  let adminATokens: { accessToken: string };

  beforeAll(async () => {
    ctx = await createTestApp();
    const one = await createOrgWithHospitals(ctx.prisma, 2);
    const two = await createOrgWithHospitals(ctx.prisma, 1);
    orgId = one.org.id;
    hospA = one.hospitals[0]!.id;
    hospB = one.hospitals[1]!.id;
    otherOrgHosp = two.hospitals[0]!.id;
    adminA = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospA, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
    adminATokens = await login(ctx, adminA);
  });
  afterAll(() => ctx.close());

  const asAdminA = () => bearer(adminATokens.accessToken);

  it('hospital admin works in their hospital', async () => {
    await ctx.http().get(`${API}/hospitals/${hospA}`).set(asAdminA()).expect(200);
    await ctx.http().get(`${API}/hospitals/${hospA}/staff`).set(asAdminA()).expect(200);
    const dept = await ctx.http().post(`${API}/hospitals/${hospA}/departments`).set(asAdminA())
      .send({ code: 'CARDIO', name: 'Cardiology', type: 'CLINICAL' }).expect(201);
    expect(dept.body.hospitalId).toBe(hospA);
  });

  it('hospital admin of A is denied in B and the denial is audited', async () => {
    const res = await ctx.http().get(`${API}/hospitals/${hospB}/staff`).set(asAdminA()).expect(403);
    expect(res.body.error.code).toBe('HOSPITAL_ACCESS_DENIED');
    await ctx.http().post(`${API}/hospitals/${hospB}/departments`).set(asAdminA()).send({ code: 'X1', name: 'Xray', type: 'DIAGNOSTIC' }).expect(403);
    const denial = await ctx.prisma.auditLog.findFirst({ where: { actorUserId: adminA.id, action: 'hospital.access_denied', entityId: hospB, outcome: 'DENIED' } });
    expect(denial).not.toBeNull();
  });

  it('GET /hospitals lists only accessible hospitals', async () => {
    const res = await ctx.http().get(`${API}/hospitals`).set(asAdminA()).expect(200);
    expect(res.body.map((h: { id: string }) => h.id)).toEqual([hospA]);
  });

  it('rejects malformed and unknown hospital ids', async () => {
    await ctx.http().get(`${API}/hospitals/not-a-uuid/staff`).set(asAdminA()).expect(404);
    await ctx.http().get(`${API}/hospitals/00000000-0000-4000-8000-000000000000/staff`).set(asAdminA()).expect(403);
  });

  it('permissions are granular: a receptionist cannot manage departments or staff', async () => {
    const r = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospA, roles: ['RECEPTIONIST'] }] });
    const t = await login(ctx, r);
    await ctx.http().get(`${API}/hospitals/${hospA}/departments`).set(bearer(t.accessToken)).expect(200);
    const res = await ctx.http().post(`${API}/hospitals/${hospA}/departments`).set(bearer(t.accessToken)).send({ code: 'NEW', name: 'New', type: 'OTHER' }).expect(403);
    expect(res.body.error.code).toBe('PERMISSION_DENIED');
    await ctx.http().get(`${API}/hospitals/${hospA}/audit-logs`).set(bearer(t.accessToken)).expect(403);
    await ctx.http().post(`${API}/hospitals/${hospA}/staff`).set(bearer(t.accessToken)).send({ fullName: 'X', email: 'x1@lumio.test', roleCodes: ['NURSE'] }).expect(403);
  });

  it('a doctor working in both hospitals has rights in each only through their own memberships', async () => {
    const doc = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospA, roles: ['DOCTOR'] }, { hospitalId: hospB, roles: ['DOCTOR'] }] });
    const t = await login(ctx, doc);
    await ctx.http().get(`${API}/hospitals/${hospA}`).set(bearer(t.accessToken)).expect(200);
    await ctx.http().get(`${API}/hospitals/${hospB}`).set(bearer(t.accessToken)).expect(200);
    // Suspending only the Hospital B membership removes B immediately, A unaffected.
    await ctx.prisma.userHospitalAccess.updateMany({ where: { userId: doc.id, hospitalId: hospB }, data: { status: 'SUSPENDED' } });
    await ctx.http().get(`${API}/hospitals/${hospB}`).set(bearer(t.accessToken)).expect(403);
    await ctx.http().get(`${API}/hospitals/${hospA}`).set(bearer(t.accessToken)).expect(200);
  });

  it('organization admin covers every hospital of their organization and nothing else', async () => {
    const oa = await createUser(ctx.prisma, { orgRoles: [{ organizationId: orgId, roles: ['ORGANIZATION_ADMIN'] }], mfa: true });
    const t = await login(ctx, oa);
    await ctx.http().get(`${API}/hospitals/${hospA}/staff`).set(bearer(t.accessToken)).expect(200);
    await ctx.http().get(`${API}/hospitals/${hospB}/staff`).set(bearer(t.accessToken)).expect(200);
    await ctx.http().get(`${API}/hospitals/${otherOrgHosp}/staff`).set(bearer(t.accessToken)).expect(403);
    const list = await ctx.http().get(`${API}/hospitals`).set(bearer(t.accessToken)).expect(200);
    expect(list.body.map((h: { id: string }) => h.id).sort()).toEqual([hospA, hospB].sort());
  });

  it('platform admin manages hospitals but has no access to hospital operations', async () => {
    const sa = await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true });
    const t = await login(ctx, sa);
    const denied = await ctx.http().get(`${API}/hospitals/${hospA}/staff`).set(bearer(t.accessToken)).expect(403);
    expect(denied.body.error.code).toBe('HOSPITAL_ACCESS_DENIED');
    await ctx.http().get(`${API}/hospitals/${hospA}/audit-logs`).set(bearer(t.accessToken)).expect(403);
    await ctx.http().get(`${API}/organizations`).set(bearer(t.accessToken)).expect(200);
    // Hospital admin cannot use platform routes.
    await ctx.http().get(`${API}/organizations`).set(asAdminA()).expect(403);
    await ctx.http().patch(`${API}/hospitals/${hospA}/status`).set(asAdminA()).send({ status: 'SUSPENDED', reason: 'nope' }).expect(403);
  });

  it('a suspended hospital rejects operational requests until reactivated', async () => {
    const sa = await createUser(ctx.prisma, { userType: 'PLATFORM', platformRoles: ['LUMIO_SUPER_ADMIN'], mfa: true });
    const t = await login(ctx, sa);
    const { hospitals } = await createOrgWithHospitals(ctx.prisma, 1);
    const h = hospitals[0]!.id;
    const admin = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: h, roles: ['HOSPITAL_ADMIN'] }], mfa: true });
    const at = await login(ctx, admin);
    await ctx.http().patch(`${API}/hospitals/${h}/status`).set(bearer(t.accessToken)).send({ status: 'SUSPENDED', reason: 'Contract paused' }).expect(200);
    const res = await ctx.http().get(`${API}/hospitals/${h}/staff`).set(bearer(at.accessToken)).expect(403);
    expect(res.body.error.code).toBe('HOSPITAL_NOT_ACTIVE');
    await ctx.http().patch(`${API}/hospitals/${h}/status`).set(bearer(t.accessToken)).send({ status: 'ACTIVE', reason: 'Resumed' }).expect(200);
    await ctx.http().get(`${API}/hospitals/${h}/staff`).set(bearer(at.accessToken)).expect(200);
    const audit = await ctx.prisma.auditLog.findMany({ where: { entityId: h, action: 'hospital.status_changed' } });
    expect(audit).toHaveLength(2);
  });

  describe('staff onboarding and role assignment', () => {
    it('onboards staff with hospital-scoped roles and emails an invitation', async () => {
      const res = await ctx.http().post(`${API}/hospitals/${hospA}/staff`).set(asAdminA())
        .send({ fullName: 'Dr Meena', email: 'meena@lumio.test', roleCodes: ['DOCTOR'], designation: 'Consultant' }).expect(201);
      expect(res.body.invitationEmailSent).toBe(true);
      const roles = await ctx.prisma.userRole.findMany({ where: { userId: res.body.userId }, include: { role: true } });
      expect(roles.map((r) => [r.role.code, r.hospitalId])).toEqual([['DOCTOR', hospA]]);

      // Invitation link sets the password and activates the account.
      const token = ctx.email.lastTokenFor('meena@lumio.test', 'staff_invitation');
      await ctx.http().post(`${API}/auth/password/reset`).send({ token, newPassword: 'meena-first-password' }).expect(204);
      const t = await login(ctx, { id: res.body.userId, email: 'meena@lumio.test' }, 'meena-first-password');
      await ctx.http().get(`${API}/hospitals/${hospA}`).set(bearer(t.accessToken)).expect(200);
      await ctx.http().get(`${API}/hospitals/${hospB}`).set(bearer(t.accessToken)).expect(403);
    });

    it('blocks privilege escalation', async () => {
      const deny = async (body: object, code = 'ROLE_ASSIGNMENT_DENIED') => {
        const res = await ctx.http().post(`${API}/hospitals/${hospA}/staff`).set(asAdminA()).send(body);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe(code);
      };
      await deny({ fullName: 'X', email: 'esc1@lumio.test', roleCodes: ['ORGANIZATION_ADMIN'] });
      await deny({ fullName: 'X', email: 'esc2@lumio.test', roleCodes: ['LUMIO_SUPER_ADMIN'] });
      await deny({ fullName: 'X', email: 'esc3@lumio.test', roleCodes: ['PATIENT'] });
      // Cannot grant roles to yourself.
      const self = await ctx.prisma.staff.findFirstOrThrow({ where: { userId: adminA.id, hospitalId: hospA } });
      const res = await ctx.http().post(`${API}/hospitals/${hospA}/staff/${self.id}/roles`).set(asAdminA()).send({ roleCode: 'DOCTOR' }).expect(403);
      expect(res.body.error.code).toBe('ROLE_ASSIGNMENT_DENIED');
    });

    it('cannot reach staff of another hospital through its own hospital URL', async () => {
      const bStaff = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospB, roles: ['NURSE'] }] });
      const bStaffRow = await ctx.prisma.staff.findFirstOrThrow({ where: { userId: bStaff.id, hospitalId: hospB } });
      await ctx.http().post(`${API}/hospitals/${hospA}/staff/${bStaffRow.id}/roles`).set(asAdminA()).send({ roleCode: 'PHARMACIST' }).expect(404);
      await ctx.http().post(`${API}/hospitals/${hospA}/staff/${bStaffRow.id}/deactivate`).set(asAdminA()).expect(404);
      const list = await ctx.http().get(`${API}/hospitals/${hospA}/staff`).set(asAdminA()).expect(200);
      expect(list.body.items.map((s: { userId: string }) => s.userId)).not.toContain(bStaff.id);
    });

    it("rejects another hospital's departments", async () => {
      const bDept = await ctx.prisma.department.create({ data: { hospitalId: hospB, code: 'B-ONLY', name: 'B only', type: 'CLINICAL' } });
      const res = await ctx.http().post(`${API}/hospitals/${hospA}/staff`).set(asAdminA())
        .send({ fullName: 'Y', email: 'dept-x@lumio.test', roleCodes: ['NURSE'], departmentIds: [bDept.id] }).expect(400);
      expect(res.body.error.code).toBe('DEPARTMENT_NOT_IN_HOSPITAL');
    });

    it('role changes and deactivation take effect immediately', async () => {
      const nurse = await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: hospA, roles: ['NURSE'] }] });
      const t = await login(ctx, nurse);
      const row = await ctx.prisma.staff.findFirstOrThrow({ where: { userId: nurse.id, hospitalId: hospA } });
      await ctx.http().get(`${API}/hospitals/${hospA}/staff`).set(bearer(t.accessToken)).expect(403);
      await ctx.http().post(`${API}/hospitals/${hospA}/staff/${row.id}/roles`).set(asAdminA()).send({ roleCode: 'RECEPTIONIST' }).expect(204);
      await ctx.http().get(`${API}/hospitals/${hospA}/departments`).set(bearer(t.accessToken)).expect(200);
      await ctx.http().delete(`${API}/hospitals/${hospA}/staff/${row.id}/roles/NURSE`).set(asAdminA()).expect(204);
      await ctx.http().post(`${API}/hospitals/${hospA}/staff/${row.id}/deactivate`).set(asAdminA()).expect(204);
      await ctx.http().get(`${API}/hospitals/${hospA}`).set(bearer(t.accessToken)).expect(403);
      const actions = (await ctx.prisma.auditLog.findMany({ where: { hospitalId: hospA, OR: [{ entityId: nurse.id }, { entityId: row.id }] } })).map((a) => a.action);
      expect(actions).toEqual(expect.arrayContaining(['role.granted', 'role.revoked', 'staff.deactivated']));
    });
  });

  it('audit log is readable only for the hospital in scope', async () => {
    const res = await ctx.http().get(`${API}/hospitals/${hospA}/audit-logs?pageSize=100`).set(asAdminA()).expect(200);
    expect(res.body.total).toBeGreaterThan(0);
    expect(res.body.items.every((a: { hospitalId: string }) => a.hospitalId === hospA)).toBe(true);
  });
});
