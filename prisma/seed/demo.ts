import type { PrismaClient } from '@prisma/client';
import { hash } from 'argon2';
import { seedDiagnosticsCatalogue } from './diagnostics-catalogue';
import { seedPharmacyCatalogue } from './pharmacy-catalogue';

/**
 * Development/pilot bootstrap: one organization, two hospitals, a platform admin and one
 * hospital admin per hospital. Refuses to run in production. Passwords come from the
 * SEED_ADMIN_PASSWORD environment variable; nothing is hard-coded.
 * All seeded admins hold roles that require MFA, so they must enrol on first login.
 */
export async function seedDemoData(prisma: PrismaClient): Promise<void> {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error('Demo seed is disabled in production (set ALLOW_DEMO_SEED=true for a prototype server)');
  }
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password || password.length < 12) {
    throw new Error('Set SEED_ADMIN_PASSWORD (12+ characters) to seed demo users');
  }
  const passwordHash = await hash(password, { type: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });

  const org = await prisma.organization.upsert({
    where: { code: 'LUMIO-DEMO' },
    create: { code: 'LUMIO-DEMO', name: 'Lumio Demo Healthcare' },
    update: {},
  });

  const hospitals = await Promise.all(
    [
      { code: 'HOSP-A', name: 'Lumio Demo Hospital A', city: 'Chennai' },
      { code: 'HOSP-B', name: 'Lumio Demo Hospital B', city: 'Coimbatore' },
    ].map((h) =>
      prisma.hospital.upsert({
        where: { code: h.code },
        create: { ...h, organizationId: org.id, state: 'Tamil Nadu' },
        update: {},
      }),
    ),
  );

  const roles = await prisma.role.findMany();
  const roleId = (code: string) => {
    const r = roles.find((x) => x.code === code);
    if (!r) throw new Error(`Run the reference seed first (missing role ${code})`);
    return r.id;
  };

  const upsertUser = (email: string, fullName: string, userType: 'PLATFORM' | 'STAFF') =>
    prisma.user.upsert({
      where: { email },
      create: { email, fullName, userType, status: 'ACTIVE', passwordHash, passwordChangedAt: new Date(), emailVerifiedAt: new Date() },
      update: {},
    });

  const superAdmin = await upsertUser('superadmin@lumio.local', 'Lumio Platform Admin', 'PLATFORM');
  if (!(await prisma.userRole.findFirst({ where: { userId: superAdmin.id, roleId: roleId('LUMIO_SUPER_ADMIN'), revokedAt: null } }))) {
    await prisma.userRole.create({ data: { userId: superAdmin.id, roleId: roleId('LUMIO_SUPER_ADMIN') } });
  }

  for (const h of hospitals) {
    const admin = await upsertUser(`admin.${h.code.toLowerCase()}@lumio.local`, `${h.name} Admin`, 'STAFF');
    await prisma.userHospitalAccess.upsert({
      where: { userId_hospitalId: { userId: admin.id, hospitalId: h.id } },
      create: { userId: admin.id, hospitalId: h.id, isDefault: true },
      update: {},
    });
    await prisma.staff.upsert({
      where: { userId_hospitalId: { userId: admin.id, hospitalId: h.id } },
      create: { userId: admin.id, hospitalId: h.id, designation: 'Hospital Administrator' },
      update: {},
    });
    if (!(await prisma.userRole.findFirst({ where: { userId: admin.id, hospitalId: h.id, roleId: roleId('HOSPITAL_ADMIN'), revokedAt: null } }))) {
      await prisma.userRole.create({ data: { userId: admin.id, roleId: roleId('HOSPITAL_ADMIN'), hospitalId: h.id } });
    }
    for (const d of [
      { code: 'GEN-MED', name: 'General Medicine', type: 'CLINICAL' as const },
      { code: 'CARDIO', name: 'Cardiology', type: 'CLINICAL' as const },
      { code: 'LAB', name: 'Laboratory', type: 'DIAGNOSTIC' as const },
      { code: 'RAD', name: 'Radiology', type: 'DIAGNOSTIC' as const },
      { code: 'PHARM', name: 'Pharmacy', type: 'PHARMACY' as const },
      { code: 'BILL', name: 'Billing', type: 'BILLING' as const },
    ]) {
      await prisma.department.upsert({
        where: { hospitalId_code: { hospitalId: h.id, code: d.code } },
        create: { ...d, hospitalId: h.id },
        update: {},
      });
    }
    await prisma.warehouse.upsert({
      where: { hospitalId_code: { hospitalId: h.id, code: 'PHARM-MAIN' } },
      create: { hospitalId: h.id, code: 'PHARM-MAIN', name: `${h.name} Main Pharmacy`, type: 'PHARMACY' },
      update: {},
    });

    await seedDiagnosticsCatalogue(prisma, h.id);

    // Front desk and doctors with OPD sessions so booking works out of the box.
    const code = h.code.toLowerCase();
    const addStaff = async (email: string, fullName: string, role: string, designation: string) => {
      const u = await upsertUser(email, fullName, 'STAFF');
      await prisma.userHospitalAccess.upsert({ where: { userId_hospitalId: { userId: u.id, hospitalId: h.id } }, create: { userId: u.id, hospitalId: h.id, isDefault: true }, update: {} });
      const st = await prisma.staff.upsert({ where: { userId_hospitalId: { userId: u.id, hospitalId: h.id } }, create: { userId: u.id, hospitalId: h.id, designation }, update: {} });
      if (!(await prisma.userRole.findFirst({ where: { userId: u.id, hospitalId: h.id, roleId: roleId(role), revokedAt: null } }))) {
        await prisma.userRole.create({ data: { userId: u.id, roleId: roleId(role), hospitalId: h.id } });
      }
      return st;
    };
    await addStaff(`reception.${code}@lumio.local`, `${h.name} Reception`, 'RECEPTIONIST', 'Front desk');
    const inDept = async (staffId: string, deptCode: string) => {
      const dept = await prisma.department.findUniqueOrThrow({ where: { hospitalId_code: { hospitalId: h.id, code: deptCode } } });
      await prisma.staffDepartment.upsert({ where: { staffId_departmentId: { staffId, departmentId: dept.id } }, create: { staffId, departmentId: dept.id, isPrimary: true }, update: {} });
    };
    await inDept((await addStaff(`lab.tech.${code}@lumio.local`, 'Suresh Babu', 'LAB_TECHNICIAN', 'Laboratory technician')).id, 'LAB');
    await inDept((await addStaff(`lab.verifier.${code}@lumio.local`, 'Dr Lakshmi Narayanan', 'LAB_VERIFIER', 'Pathologist')).id, 'LAB');
    await inDept((await addStaff(`radiographer.${code}@lumio.local`, 'Priya Selvam', 'RADIOLOGY_STAFF', 'Radiographer')).id, 'RAD');
    await inDept((await addStaff(`dr.kavya.${code}@lumio.local`, 'Dr Kavya Raman', 'RADIOLOGIST', 'Consultant radiologist')).id, 'RAD');
    const pharmacist = await addStaff(`pharmacist.${code}@lumio.local`, 'Anitha Rajan', 'PHARMACIST', 'Pharmacist');
    await inDept(pharmacist.id, 'PHARM');
    await inDept((await addStaff(`stores.${code}@lumio.local`, 'Karthik Subramani', 'INVENTORY_MANAGER', 'Stores in-charge')).id, 'PHARM');
    await inDept((await addStaff(`billing.${code}@lumio.local`, 'Deepa Murugan', 'BILLING_STAFF', 'Cashier')).id, 'BILL');
    await seedPharmacyCatalogue(prisma, h.id, pharmacist.id);
    await addStaff(`nurse.${code}@lumio.local`, 'Revathi Krishnan', 'NURSE', 'Staff nurse');
    // DEMO AI receptionist settings: off (no phone line is connected); answers are placeholders.
    await prisma.voiceAgentConfiguration.upsert({
      where: { hospitalId: h.id },
      create: { hospitalId: h.id, enabled: false, languages: ['en', 'ta'], emergencyNumber: '112', workingHours: [1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '08:00', close: '20:00' })) },
      update: {},
    });
    if (!(await prisma.voiceFaq.count({ where: { hospitalId: h.id } }))) {
      await prisma.voiceFaq.createMany({
        data: [
          { hospitalId: h.id, language: 'en', question: 'What are the visiting hours?', answer: 'DEMO: Visiting hours are 4 pm to 7 pm every day.' },
          { hospitalId: h.id, language: 'en', question: 'Where can I park?', answer: 'DEMO: Parking is available in the basement, entry from the main gate.' },
          { hospitalId: h.id, language: 'ta', question: 'வருகை நேரம் என்ன?', answer: 'DEMO: தினமும் மாலை 4 மணி முதல் 7 மணி வரை.' },
        ],
      });
    }
    // DEMO wards and rates: placeholders the hospital replaces with its own.
    for (const w of [{ code: 'GW', name: 'General Ward', type: 'GENERAL' as const, dailyRate: 1200, beds: ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'] }, { code: 'PVT', name: 'Private Rooms', type: 'PRIVATE' as const, dailyRate: 3500, beds: ['P1', 'P2', 'P3'] }, { code: 'ICU', name: 'Intensive Care Unit', type: 'ICU' as const, dailyRate: 8000, beds: ['ICU1', 'ICU2'] }]) {
      const ward = await prisma.ward.upsert({ where: { hospitalId_code: { hospitalId: h.id, code: w.code } }, create: { hospitalId: h.id, code: w.code, name: w.name, type: w.type, dailyRate: w.dailyRate }, update: {} });
      for (const b of w.beds) await prisma.bed.upsert({ where: { wardId_code: { wardId: ward.id, code: b } }, create: { hospitalId: h.id, wardId: ward.id, code: b }, update: {} });
    }
    const doctors = [
      { email: `dr.meena.${code}@lumio.local`, name: 'Dr Meena Krishnan', dept: 'CARDIO', specialization: 'Cardiology', qualifications: 'MBBS, MD, DM (Cardiology)', fee: 800 },
      { email: `dr.arun.${code}@lumio.local`, name: 'Dr Arun Prakash', dept: 'GEN-MED', specialization: 'General Medicine', qualifications: 'MBBS, MD', fee: 400 },
    ];
    for (const d of doctors) {
      const st = await addStaff(d.email, d.name, 'DOCTOR', 'Consultant');
      const dept = await prisma.department.findUniqueOrThrow({ where: { hospitalId_code: { hospitalId: h.id, code: d.dept } } });
      await prisma.staffDepartment.upsert({ where: { staffId_departmentId: { staffId: st.id, departmentId: dept.id } }, create: { staffId: st.id, departmentId: dept.id, isPrimary: true }, update: {} });
      await prisma.doctorProfile.upsert({ where: { staffId: st.id }, create: { staffId: st.id, specialization: d.specialization, qualifications: d.qualifications, consultationFee: d.fee }, update: {} });
      if ((await prisma.doctorSchedule.count({ where: { doctorStaffId: st.id } })) === 0) {
        for (const day of [1, 2, 3, 4, 5, 6]) {
          for (const [startMinute, endMinute] of [[9 * 60, 13 * 60], [16 * 60, 19 * 60]] as const) {
            await prisma.doctorSchedule.create({ data: { hospitalId: h.id, doctorStaffId: st.id, departmentId: dept.id, dayOfWeek: day, startMinute, endMinute, slotMinutes: 15, capacity: 1, validFrom: new Date('2026-01-01T00:00:00Z') } });
          }
        }
      }
    }
  }
  console.log('Demo data ready: 1 organization, 2 hospitals, platform admin, and per hospital an admin, a receptionist, 2 doctors with OPD schedules (Mon–Sat 09:00–13:00, 16:00–19:00), lab, radiology, pharmacy, stores, billing and nursing staff, demo wards and beds, a demo lab/radiology catalogue, and demo medicines with opening stock and billable services.');
}
