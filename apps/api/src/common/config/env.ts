import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const csv = z.string().transform((v) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

/** Every environment variable the API reads. Validated once at boot; the API refuses to start otherwise. */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    TRUST_PROXY: bool.default(false),
    DATABASE_URL: z.string().startsWith('postgres'),
    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_MFA_CHALLENGE_SECRET: z.string().min(32, 'JWT_MFA_CHALLENGE_SECRET must be at least 32 characters'),
    FIELD_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'FIELD_ENCRYPTION_KEY must be 32 bytes, base64-encoded'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    SESSION_ABSOLUTE_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    /** On by default. Off (prototype only): admins may sign in with a password alone; main.ts logs a warning. */
    ENFORCE_PRIVILEGED_MFA: bool.default(true),
    CORS_ORIGINS: csv.default([]),
    PUBLIC_PORTAL_URL: z.url(),
    STAFF_APP_URL: z.url(),
    EMAIL_FROM: z.string().min(3),
    RESEND_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
    /** Attach the documents themselves (prescription, reports, bills...) to patient emails. Off: emails only link to the portal. */
    EMAIL_PATIENT_DOCUMENTS: bool.default(true),
    /** Background workers (outbox relay, notification delivery, reminders, voice retention). Off in tests, which drive them directly. */
    WORKERS_ENABLED: bool.optional(),
    /** 'postgres' when more than one API server runs: live updates reach clients on every server. */
    REALTIME_ADAPTER: z.enum(['local', 'postgres']).default('local'),
    /** 'postgres' keeps the sign-in rate limit shared by every API server. */
    RATE_LIMIT_STORE: z.enum(['memory', 'postgres']).default('memory'),
    OUTBOX_POLL_MS: z.coerce.number().int().min(200).max(60_000).default(2000),
    /** SMS / WhatsApp / voice providers: no adapter is connected until credentials and DLT templates exist. */
    SMS_PROVIDER: z.enum(['none', 'msg91']).default('none'),
    MSG91_AUTH_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
    MSG91_API_URL: z.url().default('https://control.msg91.com'),
    WHATSAPP_PROVIDER: z.enum(['none', 'meta']).default('none'),
    /** Meta WhatsApp Cloud API: a permanent System User token and the business phone number's id. */
    WHATSAPP_ACCESS_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)),
    WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d+$/).optional(),
    WHATSAPP_API_URL: z.url().default('https://graph.facebook.com/v21.0'),
    TELEPHONY_PROVIDER: z.enum(['none', 'exotel']).default('none'),
    EXOTEL_ACCOUNT_SID: z.string().optional().transform((v) => (v ? v : undefined)),
    EXOTEL_API_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
    EXOTEL_API_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)),
    /** api.exotel.com (Singapore cluster) or api.in.exotel.com (Mumbai). */
    EXOTEL_API_URL: z.url().default('https://api.exotel.com'),
    /** Reminder-call flow per hospital: "<hospitalId>=<exotel app id>,…". */
    EXOTEL_OUTBOUND_FLOWS: z
      .string()
      .optional()
      .transform((v, ctx) => {
        const out: Record<string, string> = {};
        for (const pair of (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
          const [h, f] = pair.split('=').map((s) => s.trim());
          if (!h || !f || !/^[0-9a-f-]{36}$/i.test(h) || !/^\d+$/.test(f)) {
            ctx.addIssue({ code: 'custom', message: `Expected <hospitalId>=<flow id>, got "${pair}"` });
            continue;
          }
          out[h.toLowerCase()] = f;
        }
        return out;
      }),
    /** Shared secret for the voice media bridge (telephony + speech + language model) calling /voice/bridge. */
    // Blank means unset (the production settings file ships with it empty until the bridge exists).
    VOICE_BRIDGE_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)).pipe(z.string().min(32).optional()),
    SWAGGER_ENABLED: bool.optional(),
    /** Error monitoring (optional). Events are scrubbed of personal data before they are sent. */
    SENTRY_DSN: z.string().optional().transform((v) => (v ? v : undefined)),
    // Imaging (PACS) over DICOMweb. Unset = not connected.
    DICOMWEB_URL: z.string().optional().transform((v) => (v ? v.replace(/\/$/, '') : undefined)).pipe(z.url().optional()),
    DICOMWEB_TOKEN: z.string().optional().transform((v) => (v ? v : undefined)),
    /** Viewer link for a study; `{studyUid}`, `{accession}` and `{patientId}` are replaced. */
    DICOMWEB_VIEWER_URL: z.string().optional().transform((v) => (v ? v : undefined)),
    /** HTTP basic credentials, for archives that use them instead of a bearer token. */
    DICOMWEB_USERNAME: z.string().optional().transform((v) => (v ? v : undefined)),
    DICOMWEB_PASSWORD: z.string().optional().transform((v) => (v ? v : undefined)),
    // ABDM (India's national health records) as a Health Information Provider. Unset = not connected.
    /** Gateway base, e.g. https://dev.abdm.gov.in/api/hiecm (sandbox) or https://apis.abdm.gov.in/api/hiecm. */
    ABDM_GATEWAY_URL: z.string().optional().transform((v) => (v ? v.replace(/\/$/, '') : undefined)).pipe(z.url().optional()),
    ABDM_CLIENT_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    ABDM_CLIENT_SECRET: z.string().optional().transform((v) => (v ? v : undefined)),
    /** X-CM-ID: sbx in the sandbox, abdm in production. */
    ABDM_CM_ID: z.string().default('sbx'),
    /** Where the gateway publishes the keys it signs its calls to us with (JWKS). Calls are refused without it. */
    ABDM_GATEWAY_JWKS_URL: z.string().optional().transform((v) => (v ? v : undefined)).pipe(z.url().optional()),
    /** DLT-approved SMS template for the care-context linking code (one variable: the code). */
    ABDM_OTP_SMS_TEMPLATE_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    /** Tests only: allow http and private addresses as an HIU's dataPushUrl. Refused in production. */
    ABDM_ALLOW_INSECURE_PUSH: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    SENTRY_ENVIRONMENT: z.string().optional().transform((v) => (v ? v : undefined)),
    SENTRY_MAX_EVENTS_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(30),
    /** Release name shown in monitoring and /health (the deploy script sets the git commit). */
    APP_RELEASE: z.string().max(64).optional().transform((v) => (v ? v : undefined)),
    CONSENT_TERMS_VERSION: z.string().default('2026-12'),
    LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(20).default(5),
    THROTTLE_DEFAULT_PER_MINUTE: z.coerce.number().int().min(10).default(300),
    THROTTLE_AUTH_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    // Online payments (Razorpay). Unset = online payment is not offered.
    RAZORPAY_KEY_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    RAZORPAY_KEY_SECRET: z.string().optional().transform((v) => (v ? v : undefined)),
    RAZORPAY_WEBHOOK_SECRET: z.string().optional().transform((v) => (v ? v : undefined)),
    RAZORPAY_API_URL: z.url().default('https://api.razorpay.com'),
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    // S3-compatible object storage (AWS S3, Cloudflare R2, Wasabi, DigitalOcean Spaces, MinIO).
    S3_ENDPOINT: z.string().optional().transform((v) => (v ? v : undefined)),
    S3_REGION: z.string().default('auto'),
    S3_BUCKET: z.string().optional().transform((v) => (v ? v : undefined)),
    S3_ACCESS_KEY_ID: z.string().optional().transform((v) => (v ? v : undefined)),
    S3_SECRET_ACCESS_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
    /** Path-style URLs (bucket in the path), needed by MinIO and some others. */
    S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    /** Ask the store to encrypt each object at rest (S3 SSE "AES256"). Turn off for stores that reject the header. */
    S3_SERVER_SIDE_ENCRYPTION: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    STORAGE_LOCAL_DIR: z.string().min(1).default('.local/storage'),
    ATTACHMENT_MAX_MB: z.coerce.number().int().min(1).max(200).default(25),
  })
  .superRefine((env, ctx) => {
    if (env.TELEPHONY_PROVIDER === 'exotel') {
      for (const k of ['EXOTEL_ACCOUNT_SID', 'EXOTEL_API_KEY', 'EXOTEL_API_TOKEN', 'VOICE_BRIDGE_TOKEN'] as const) {
        if (!env[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'required when TELEPHONY_PROVIDER=exotel' });
      }
    }
    if (env.ABDM_GATEWAY_URL) {
      for (const k of ['ABDM_CLIENT_ID', 'ABDM_CLIENT_SECRET', 'ABDM_GATEWAY_JWKS_URL'] as const) {
        if (!env[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'required when ABDM_GATEWAY_URL is set' });
      }
    }
    if (env.NODE_ENV === 'production' && env.ABDM_ALLOW_INSECURE_PUSH) ctx.addIssue({ code: 'custom', path: ['ABDM_ALLOW_INSECURE_PUSH'], message: 'must not be set in production' });
    if (env.DICOMWEB_TOKEN && env.DICOMWEB_USERNAME) ctx.addIssue({ code: 'custom', path: ['DICOMWEB_USERNAME'], message: 'use either DICOMWEB_TOKEN or DICOMWEB_USERNAME/PASSWORD, not both' });
    if (env.SMS_PROVIDER === 'msg91' && !env.MSG91_AUTH_KEY) ctx.addIssue({ code: 'custom', path: ['MSG91_AUTH_KEY'], message: 'required when SMS_PROVIDER=msg91' });
    if (env.WHATSAPP_PROVIDER === 'meta') {
      for (const k of ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID'] as const) {
        if (!env[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'required when WHATSAPP_PROVIDER=meta' });
      }
    }
    if (env.STORAGE_DRIVER === 's3') {
      for (const k of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
        if (!env[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'required when STORAGE_DRIVER=s3' });
      }
    }
    if (env.NODE_ENV === 'production') {
      if (env.CORS_ORIGINS.some((o) => o === '*')) {
        ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'wildcard origin is not allowed in production' });
      }
      if (!env.PUBLIC_PORTAL_URL.startsWith('https://') || !env.STAFF_APP_URL.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', path: ['PUBLIC_PORTAL_URL'], message: 'portal URLs must use https in production' });
      }
    }
  });

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
