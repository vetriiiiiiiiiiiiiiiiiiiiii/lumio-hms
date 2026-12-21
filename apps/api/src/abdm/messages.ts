/**
 * Shapes of the gateway's calls into the HIP (v3), as NHA's sample code models them
 * (ABDM-wrapper: DiscoverRequest, InitV3Response, ConfirmResponse, HIPNotifyRequest,
 * HIPHealthInformationRequest, OnGenerateTokenResponse, LinkOnAddCareContextsV3Response).
 * Unknown fields are allowed so a gateway change does not break us; what we act on is checked.
 */
import { z } from 'zod';

const id = z.string().min(1).max(200);
const careContextRef = z.object({ referenceNumber: id, display: z.string().max(500).optional(), hiType: z.string().max(50).optional() }).passthrough();
const patientCareContexts = z.object({ referenceNumber: id, display: z.string().max(500).optional(), careContexts: z.array(careContextRef).max(200), hiType: z.string().max(50).optional(), count: z.number().int().optional() }).passthrough();
const ident = z.object({ type: z.string().max(40), value: z.string().max(200) }).passthrough();

export const discoverSchema = z.object({
  transactionId: id,
  hipId: z.string().max(100).optional(),
  patient: z.object({
    id: z.string().max(200).optional(),
    name: z.string().max(300).optional(),
    gender: z.string().max(10).optional(),
    yearOfBirth: z.union([z.number().int(), z.string().regex(/^\d{4}$/)]).optional(),
    verifiedIdentifiers: z.array(ident).max(20).default([]),
    unverifiedIdentifiers: z.array(ident).max(20).default([]),
  }).passthrough(),
}).passthrough();

export const linkInitSchema = z.object({ transactionId: id, abhaAddress: id, patient: z.array(patientCareContexts).min(1).max(20) }).passthrough();

export const linkConfirmSchema = z.object({ confirmation: z.object({ linkRefNumber: id, token: z.string().min(1).max(20) }).passthrough() }).passthrough();

const range = z.object({ from: z.string().min(1), to: z.string().min(1) }).passthrough();
export const consentNotifySchema = z.object({
  notification: z.object({
    status: z.enum(['GRANTED', 'REVOKED', 'EXPIRED', 'DENIED']),
    consentId: id,
    consentDetail: z.object({
      consentId: id.optional(),
      patient: z.object({ id }).passthrough(),
      careContexts: z.array(z.object({ patientReference: id, careContextReference: id }).passthrough()).max(500),
      purpose: z.object({ code: z.string().max(50).optional() }).passthrough().optional(),
      hip: z.object({ id }).passthrough(),
      hiu: z.object({ id: z.string().max(200).optional() }).passthrough().optional(),
      hiTypes: z.array(z.string().max(50)).max(20),
      permission: z.object({ accessMode: z.string().max(20), dateRange: range, dataEraseAt: z.string().min(1) }).passthrough(),
    }).passthrough().optional(),
  }).passthrough(),
}).passthrough();

export const hiRequestSchema = z.object({
  transactionId: id,
  hiRequest: z.object({
    consent: z.object({ id }).passthrough(),
    dateRange: range,
    dataPushUrl: z.string().url().max(2000),
    keyMaterial: z.object({
      cryptoAlg: z.string().max(20),
      curve: z.string().max(40),
      dhPublicKey: z.object({ expiry: z.string().optional(), parameters: z.string().optional(), keyValue: z.string().min(1).max(2000) }).passthrough(),
      nonce: z.string().min(1).max(200),
    }).passthrough(),
  }).passthrough(),
}).passthrough();

const resp = z.object({ requestId: z.string().max(200) }).passthrough().optional();
const err = z.object({ code: z.union([z.string(), z.number()]).optional(), message: z.string().optional() }).passthrough().nullish();
export const onGenerateTokenSchema = z.object({ abhaAddress: z.string().max(200).optional(), linkToken: z.string().max(8000).nullish(), response: resp, error: err }).passthrough();
export const onAddCareContextSchema = z.object({ abhaAddress: z.string().max(200).optional(), status: z.string().max(100).nullish(), response: resp, error: err }).passthrough();

export type DiscoverMsg = z.infer<typeof discoverSchema>;
export type LinkInitMsg = z.infer<typeof linkInitSchema>;
export type LinkConfirmMsg = z.infer<typeof linkConfirmSchema>;
export type ConsentNotifyMsg = z.infer<typeof consentNotifySchema>;
export type HiRequestMsg = z.infer<typeof hiRequestSchema>;
