import { z } from 'zod';

export const emailSchema = z
  .email()
  .max(254)
  .transform((v) => v.trim().toLowerCase());

/** Minimum 12 chars; strength beyond length is checked server-side against a breached list. */
export const passwordSchema = z.string().min(12).max(256);

/** A staff ID (ADR 0025): lowercase letters, digits, dot, dash or underscore; no "@". */
export const loginIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9][a-z0-9._-]{2,31}$/,
    'Use 3 to 32 letters or numbers (dot, dash and underscore are allowed), no spaces.',
  );

export const loginRequestSchema = z.object({
  /** An email, or a staff ID for staff who sign in without one. */
  email: z.union([emailSchema, loginIdSchema]),
  password: z.string().min(1).max(256),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/**
 * Result of the password step (ADR 0008):
 * - `done`: this device already passed an authenticator check, so the session is active.
 * - `mfa`: new device; enter the 6-digit code from Google Authenticator once.
 * - `enroll`: first sign-in; scan the QR code to set up Google Authenticator.
 */
export const loginResponseSchema = z.object({ next: z.enum(['done', 'mfa', 'enroll']) });
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const totpCodeSchema = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

export const totpVerifyRequestSchema = z.object({ code: totpCodeSchema });
export type TotpVerifyRequest = z.infer<typeof totpVerifyRequestSchema>;

export const totpEnrollStartResponseSchema = z.object({
  otpauthUrl: z.string(),
  secretBase32: z.string(),
});
export type TotpEnrollStartResponse = z.infer<typeof totpEnrollStartResponseSchema>;

export const themeSchema = z.enum(['light', 'dark', 'system']);
export const colorThemeSchema = z.enum([
  'classic-green',
  'green-gold',
  'emerald-amber',
  'teal-coral',
]);
export const localeSchema = z.enum(['en', 'ar']);
export const fontScaleSchema = z.enum(['small', 'default', 'large']);
export type Locale = z.infer<typeof localeSchema>;
export type ColorTheme = z.infer<typeof colorThemeSchema>;

export const preferencesSchema = z.object({
  locale: localeSchema,
  theme: themeSchema,
  colorTheme: colorThemeSchema,
  fontScale: fontScaleSchema,
  timezone: z.string().min(1).max(64),
});
export type Preferences = z.infer<typeof preferencesSchema>;
export const updatePreferencesSchema = preferencesSchema.partial();

export const meResponseSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  displayName: z.string(),
  roles: z.array(z.object({ key: z.string(), name: z.string(), level: z.number().int() })),
  level: z.number().int().min(0).max(4),
  permissions: z.array(z.string()),
  mfa: z.object({ totp: z.boolean() }),
  /** Whether this business asks for an authenticator code on new devices (ADR 0043). */
  authenticatorRequired: z.boolean(),
  /** Signed in with a one-time password: everything but choosing a new one is blocked. */
  passwordMustChange: z.boolean(),
  preferences: preferencesSchema,
  impersonatedBy: z.string().nullable(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>;

export const sessionSummarySchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;

/** A browser that has passed the authenticator check and skips it on later sign-ins. */
export const trustedDeviceSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  lastUsedAt: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});
export type TrustedDevice = z.infer<typeof trustedDeviceSchema>;

/** Client portal (L4): passwordless email one-time code. */
export const portalOtpRequestSchema = z.object({ email: emailSchema });
export const portalOtpVerifySchema = z.object({ email: emailSchema, code: totpCodeSchema });
