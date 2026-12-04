import { z } from 'zod';

/** Appointments with clients and their reminders (ADR 0045). */

export const APPOINTMENT_KINDS = [
  'phone',
  'whatsapp_voice',
  'whatsapp_video',
  'zoom',
  'google_meet',
  'in_person',
] as const;
export type AppointmentKind = (typeof APPOINTMENT_KINDS)[number];

/** Kinds that take a meeting link. */
export const LINK_KINDS: readonly AppointmentKind[] = ['zoom', 'google_meet'];

export const APPOINTMENT_STATUSES = ['scheduled', 'done', 'cancelled'] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/** True when the runtime knows this IANA time zone. */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const timeZone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isTimeZone, 'Choose a time zone from the list.');

const httpsUrl = z
  .url({ protocol: /^https$/ })
  .max(500, 'Use a shorter link.')
  .nullable()
  .optional();

const fields = {
  startsAt: z.iso.datetime({ offset: true }),
  durationMin: z.number().int().min(5).max(480).default(30),
  customerTimeZone: timeZone,
  kind: z.enum(APPOINTMENT_KINDS),
  joinUrl: httpsUrl,
  place: z.string().trim().max(300).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
  managerId: z.uuid().nullable().optional(),
  remindCustomer: z.boolean().default(true),
};

export const appointmentInputSchema = z.object({ conversationId: z.uuid(), ...fields });
export type AppointmentInput = z.input<typeof appointmentInputSchema>;

export const appointmentPatchSchema = z
  .object({
    startsAt: fields.startsAt.optional(),
    durationMin: z.number().int().min(5).max(480).optional(),
    customerTimeZone: timeZone.optional(),
    kind: fields.kind.optional(),
    joinUrl: fields.joinUrl,
    place: fields.place,
    note: fields.note,
    managerId: fields.managerId,
    remindCustomer: z.boolean().optional(),
    status: z.enum(APPOINTMENT_STATUSES).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const appointmentListQuerySchema = z.object({
  conversationId: z.uuid().optional(),
  /** upcoming (from 1 hour ago), past, or all. */
  when: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
  /** Only appointments the viewer holds or joins as manager. */
  mine: z.enum(['true', 'false']).default('false'),
});

/** Where a reminder message stands. */
export type ReminderState = 'off' | 'waiting' | 'sent' | 'failed';

export interface AppointmentView {
  id: string;
  conversationId: string;
  contact: { id: string; name: string; phone: string | null };
  owner: { id: string; name: string } | null;
  manager: { id: string; name: string } | null;
  startsAt: string;
  durationMin: number;
  customerTimeZone: string;
  kind: AppointmentKind;
  joinUrl: string | null;
  place: string | null;
  note: string | null;
  status: AppointmentStatus;
  remindCustomer: boolean;
  customerReminder: { state: ReminderState; at: string | null; error: string | null };
  managerMessage: { state: ReminderState; at: string | null; error: string | null };
  /** Minutes before the start that reminders go. */
  leadMinutes: number;
  can: { edit: boolean };
}

export const appointmentSettingsSchema = z.object({
  leadMinutes: z.number().int().min(5).max(240),
  customerTemplateName: z.string().trim().min(1).max(512).nullable(),
  customerTemplateLanguage: z.string().trim().min(2).max(15).nullable(),
  managerTemplateName: z.string().trim().min(1).max(512).nullable(),
  managerTemplateLanguage: z.string().trim().min(2).max(15).nullable(),
  managerChannelAccountId: z.uuid().nullable(),
});
export type AppointmentSettingsInput = z.infer<typeof appointmentSettingsSchema>;

export interface AppointmentSettingsView extends AppointmentSettingsInput {
  /** The business's WhatsApp API numbers, for the manager message. */
  numbers: { id: string; name: string; displayPhone: string | null }[];
  /** Approved templates (name and language) across the business's numbers. */
  templates: { name: string; language: string; bodyVariables: number }[];
  can: { edit: boolean };
}

export const alertPhoneSchema = z.object({
  /** International format, e.g. +971501234567; null removes it. */
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9]\d{6,14}$/, 'Use the international format, for example +971501234567.')
    .nullable(),
});

/** Staff who can join an appointment as manager. */
export interface AppointmentPerson {
  id: string;
  name: string;
  /** They saved their own WhatsApp number for appointment messages. */
  hasWhatsApp: boolean;
}

/**
 * The usual time zone for a phone number's country, by calling code. Countries with several
 * zones get their most populous one; staff can change it on the appointment.
 */
const ZONES: [prefix: string, zone: string][] = [
  ['971', 'Asia/Dubai'],
  ['966', 'Asia/Riyadh'],
  ['974', 'Asia/Qatar'],
  ['973', 'Asia/Bahrain'],
  ['968', 'Asia/Muscat'],
  ['965', 'Asia/Kuwait'],
  ['962', 'Asia/Amman'],
  ['961', 'Asia/Beirut'],
  ['964', 'Asia/Baghdad'],
  ['963', 'Asia/Damascus'],
  ['967', 'Asia/Aden'],
  ['970', 'Asia/Gaza'],
  ['972', 'Asia/Jerusalem'],
  ['20', 'Africa/Cairo'],
  ['212', 'Africa/Casablanca'],
  ['213', 'Africa/Algiers'],
  ['216', 'Africa/Tunis'],
  ['218', 'Africa/Tripoli'],
  ['249', 'Africa/Khartoum'],
  ['234', 'Africa/Lagos'],
  ['254', 'Africa/Nairobi'],
  ['255', 'Africa/Dar_es_Salaam'],
  ['256', 'Africa/Kampala'],
  ['251', 'Africa/Addis_Ababa'],
  ['233', 'Africa/Accra'],
  ['27', 'Africa/Johannesburg'],
  ['91', 'Asia/Kolkata'],
  ['92', 'Asia/Karachi'],
  ['880', 'Asia/Dhaka'],
  ['94', 'Asia/Colombo'],
  ['977', 'Asia/Kathmandu'],
  ['93', 'Asia/Kabul'],
  ['98', 'Asia/Tehran'],
  ['90', 'Europe/Istanbul'],
  ['994', 'Asia/Baku'],
  ['995', 'Asia/Tbilisi'],
  ['374', 'Asia/Yerevan'],
  ['998', 'Asia/Tashkent'],
  ['86', 'Asia/Shanghai'],
  ['852', 'Asia/Hong_Kong'],
  ['886', 'Asia/Taipei'],
  ['81', 'Asia/Tokyo'],
  ['82', 'Asia/Seoul'],
  ['65', 'Asia/Singapore'],
  ['60', 'Asia/Kuala_Lumpur'],
  ['66', 'Asia/Bangkok'],
  ['84', 'Asia/Ho_Chi_Minh'],
  ['63', 'Asia/Manila'],
  ['62', 'Asia/Jakarta'],
  ['61', 'Australia/Sydney'],
  ['64', 'Pacific/Auckland'],
  ['44', 'Europe/London'],
  ['353', 'Europe/Dublin'],
  ['33', 'Europe/Paris'],
  ['49', 'Europe/Berlin'],
  ['39', 'Europe/Rome'],
  ['34', 'Europe/Madrid'],
  ['351', 'Europe/Lisbon'],
  ['31', 'Europe/Amsterdam'],
  ['32', 'Europe/Brussels'],
  ['41', 'Europe/Zurich'],
  ['43', 'Europe/Vienna'],
  ['46', 'Europe/Stockholm'],
  ['47', 'Europe/Oslo'],
  ['45', 'Europe/Copenhagen'],
  ['358', 'Europe/Helsinki'],
  ['48', 'Europe/Warsaw'],
  ['420', 'Europe/Prague'],
  ['36', 'Europe/Budapest'],
  ['40', 'Europe/Bucharest'],
  ['30', 'Europe/Athens'],
  ['380', 'Europe/Kyiv'],
  ['7', 'Europe/Moscow'],
  ['1', 'America/New_York'],
  ['52', 'America/Mexico_City'],
  ['55', 'America/Sao_Paulo'],
  ['54', 'America/Argentina/Buenos_Aires'],
  ['57', 'America/Bogota'],
  ['51', 'America/Lima'],
  ['56', 'America/Santiago'],
];

/** The time zone to start from for a client's phone (E.164, with or without +), or null. */
export function timeZoneForPhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (!digits) return null;
  let best: [string, string] | null = null;
  for (const z of ZONES)
    if (digits.startsWith(z[0]) && (!best || z[0].length > best[0].length)) best = z;
  return best?.[1] ?? null;
}

// ───────────── Meeting links from the business's own Zoom or Google account (ADR 0046) ─────────────

export const MEETING_PROVIDERS = ['zoom', 'google_meet'] as const;
export type MeetingProvider = (typeof MEETING_PROVIDERS)[number];

const hostEmail = z.email('Use an email address.').trim().toLowerCase().max(254);

export const zoomSetupSchema = z.object({
  provider: z.literal('zoom'),
  accountId: z.string().trim().min(5).max(100),
  clientId: z.string().trim().min(5).max(100),
  /** Left empty to keep the saved secret. */
  clientSecret: z.string().trim().max(200).optional(),
  /** The Zoom user who hosts meetings: an email, or "me" for the app's owner. */
  hostUser: z.union([z.literal('me'), hostEmail]).default('me'),
  /** Host each meeting as the consultant's own Zoom user (their email), when they have one. */
  perConsultant: z.boolean().default(false),
});

export const googleMeetSetupSchema = z.object({
  provider: z.literal('google_meet'),
  /** The service account's JSON key file; left empty to keep the saved key. */
  serviceAccountKey: z.string().trim().max(10_000).optional(),
  /** The Workspace user the service account acts as. */
  hostEmail,
  perConsultant: z.boolean().default(false),
  /** Clients join without knocking (Meet access type OPEN); otherwise TRUSTED. */
  openAccess: z.boolean().default(true),
});

export const meetingProviderSetupSchema = z.discriminatedUnion('provider', [
  zoomSetupSchema,
  googleMeetSetupSchema,
]);
export type MeetingProviderSetup = z.input<typeof meetingProviderSetupSchema>;

export interface MeetingProvidersView {
  zoom: {
    accountId: string;
    clientId: string;
    hostUser: string;
    perConsultant: boolean;
    updatedAt: string;
  } | null;
  googleMeet: {
    clientEmail: string;
    hostEmail: string;
    perConsultant: boolean;
    openAccess: boolean;
    updatedAt: string;
  } | null;
  can: { edit: boolean };
}

export const meetingLinkSchema = z.object({
  conversationId: z.uuid(),
  provider: z.enum(MEETING_PROVIDERS),
  startsAt: z.iso.datetime({ offset: true }),
  durationMin: z.number().int().min(5).max(480).default(30),
  customerTimeZone: timeZone,
  /** The appointment being changed, left out of the overlap count. */
  appointmentId: z.uuid().optional(),
});
export type MeetingLinkInput = z.input<typeof meetingLinkSchema>;

export interface MeetingLinkView {
  joinUrl: string;
  /** Who hosts it: an email, or "me" for the Zoom app's owner. */
  host: string;
  /** Other meetings of this kind that overlap it under the same host. */
  overlapping: number;
}
