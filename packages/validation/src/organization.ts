import { z } from 'zod';
import { codeSchema, emailSchema, personNameSchema, phoneSchema } from './common';

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(200),
  code: codeSchema,
});

export const createHospitalSchema = z.object({
  organizationId: z.uuid(),
  name: z.string().trim().min(2).max(200),
  code: codeSchema,
  timezone: z.string().min(1).max(64).default('Asia/Kolkata'),
  phone: phoneSchema.optional(),
  email: emailSchema.optional(),
  addressLine1: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(12).optional(),
});

export const updateHospitalStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'INACTIVE']),
  reason: z.string().trim().min(3).max(500),
});

export const createDepartmentSchema = z.object({
  name: z.string().trim().min(2).max(150),
  code: codeSchema,
  type: z.enum(['CLINICAL', 'DIAGNOSTIC', 'PHARMACY', 'BILLING', 'ADMINISTRATIVE', 'NURSING', 'OTHER']),
  description: z.string().trim().max(1000).optional(),
});

export const createStaffSchema = z.object({
  fullName: personNameSchema,
  email: emailSchema,
  phone: phoneSchema.optional(),
  designation: z.string().trim().max(100).optional(),
  employeeCode: z.string().trim().max(40).optional(),
  roleCodes: z.array(z.string().min(2).max(60)).min(1).max(10),
  departmentIds: z.array(z.uuid()).max(20).default([]),
});
export type CreateStaffInput = z.infer<typeof createStaffSchema>;
