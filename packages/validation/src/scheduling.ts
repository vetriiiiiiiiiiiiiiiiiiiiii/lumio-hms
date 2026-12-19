import { z } from 'zod';
import { isoDateSchema, uuid } from './common';

/** "HH:MM" (24 h) → minutes from midnight. "24:00" is allowed as an end time. */
export const clockTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-4]):[0-5]\d$/, 'Use HH:MM (24-hour)')
  .transform((v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)))
  .refine((m) => m <= 1440, 'Time must be at most 24:00');

export const doctorProfileSchema = z.object({
  specialization: z.string().trim().min(2).max(100),
  qualifications: z.string().trim().max(200).optional(),
  registrationNumber: z.string().trim().max(50).optional(),
  registrationCouncil: z.string().trim().max(100).optional(),
  bio: z.string().trim().max(1000).optional(),
  consultationFee: z.coerce.number().min(0).max(1_000_000).optional(),
  isAcceptingAppointments: z.boolean().default(true),
});
export type DoctorProfileInput = z.output<typeof doctorProfileSchema>;

export const doctorScheduleSchema = z
  .object({
    departmentId: uuid,
    daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    startTime: clockTimeSchema,
    endTime: clockTimeSchema,
    slotMinutes: z.number().int().min(5).max(240),
    capacity: z.number().int().min(1).max(100).default(1),
    validFrom: isoDateSchema,
    validTo: isoDateSchema.optional(),
  })
  .refine((v) => v.startTime < v.endTime, { message: 'End time must be after start time', path: ['endTime'] })
  .refine((v) => v.endTime - v.startTime >= v.slotMinutes, { message: 'The session is shorter than one slot', path: ['slotMinutes'] })
  .refine((v) => !v.validTo || v.validTo >= v.validFrom, { message: 'End date must be on or after start date', path: ['validTo'] })
  .refine((v) => new Set(v.daysOfWeek).size === v.daysOfWeek.length, { message: 'Days must not repeat', path: ['daysOfWeek'] });
export type DoctorScheduleInput = z.output<typeof doctorScheduleSchema>;

export const availabilityExceptionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('UNAVAILABLE'),
      date: isoDateSchema,
      startTime: clockTimeSchema.optional(),
      endTime: clockTimeSchema.optional(),
      reason: z.string().trim().max(200).optional(),
    })
    .refine((v) => (v.startTime === undefined) === (v.endTime === undefined), { message: 'Give both start and end time, or neither for the whole day', path: ['endTime'] })
    .refine((v) => v.startTime === undefined || v.endTime === undefined || v.startTime < v.endTime, { message: 'End time must be after start time', path: ['endTime'] }),
  z
    .object({
      type: z.literal('EXTRA_HOURS'),
      date: isoDateSchema,
      departmentId: uuid,
      startTime: clockTimeSchema,
      endTime: clockTimeSchema,
      slotMinutes: z.number().int().min(5).max(240),
      capacity: z.number().int().min(1).max(100).default(1),
      reason: z.string().trim().max(200).optional(),
    })
    .refine((v) => v.startTime < v.endTime, { message: 'End time must be after start time', path: ['endTime'] }),
]);
export type AvailabilityExceptionInput = z.output<typeof availabilityExceptionSchema>;

export const slotQuerySchema = z.object({ date: isoDateSchema });

export const appointmentSourceSchema = z.enum(['WEB', 'PHONE', 'WALK_IN', 'STAFF', 'AI_CALL']);
export const appointmentStatusSchema = z.enum(['PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED', 'CANCELLED', 'NO_SHOW', 'RESCHEDULED']);

/** Staff booking. WALK_IN without startAt joins today's queue immediately. */
export const staffBookingSchema = z
  .object({
    patientId: uuid,
    doctorStaffId: uuid,
    departmentId: uuid.optional(),
    startAt: z.iso.datetime({ offset: true }).optional(),
    source: z.enum(['PHONE', 'WALK_IN', 'STAFF']),
    reason: z.string().trim().max(300).optional(),
    checkInNow: z.boolean().default(false),
  })
  .refine((v) => v.source === 'WALK_IN' || v.startAt, { message: 'Choose a slot', path: ['startAt'] })
  .refine((v) => v.startAt || v.departmentId, { message: 'Choose a department for a walk-in', path: ['departmentId'] });
export type StaffBookingInput = z.output<typeof staffBookingSchema>;

export const rescheduleSchema = z.object({
  startAt: z.iso.datetime({ offset: true }),
  reason: z.string().trim().max(300).optional(),
});
export type RescheduleInput = z.output<typeof rescheduleSchema>;

export const cancelSchema = z.object({ reason: z.string().trim().min(3).max(300) });
export type CancelInput = z.output<typeof cancelSchema>;

export const statusChangeSchema = z.object({
  status: z.enum(['IN_CONSULTATION', 'COMPLETED', 'NO_SHOW']),
  reason: z.string().trim().max(300).optional(),
});
export type StatusChangeInput = z.output<typeof statusChangeSchema>;

export const appointmentListSchema = z.object({
  tab: z.enum(['today', 'upcoming', 'all', 'checked_in', 'waiting', 'completed', 'cancelled']).default('today'),
  date: isoDateSchema.optional(),
  departmentId: uuid.optional(),
  doctorStaffId: uuid.optional(),
  source: appointmentSourceSchema.optional(),
  status: appointmentStatusSchema.optional(),
  patientId: uuid.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type AppointmentListInput = z.output<typeof appointmentListSchema>;

/** Patient portal: hold a slot (5 minutes), then confirm. */
export const portalHoldSchema = z.object({
  hospitalId: uuid,
  doctorStaffId: uuid,
  startAt: z.iso.datetime({ offset: true }),
  /** Set when the hold is for moving this existing appointment (skips the one-per-day check for it). */
  rescheduleOf: uuid.optional(),
});
export type PortalHoldInput = z.output<typeof portalHoldSchema>;

export const portalConfirmSchema = z.object({ holdId: uuid, reason: z.string().trim().max(300).optional() });
export type PortalConfirmInput = z.output<typeof portalConfirmSchema>;
