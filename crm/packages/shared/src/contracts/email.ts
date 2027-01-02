import { z } from 'zod';

/**
 * Company email (ADR 0065): each person connects their own company mailbox (IMAP to read, SMTP
 * to send) and works with it inside the CRM. The mail server itself is set once per business.
 */

/** Hostinger Email's published server settings (docs/integrations/company-email.md). */
export const HOSTINGER_MAIL_SERVER = {
  imapHost: 'imap.hostinger.com',
  imapPort: 993,
  smtpHost: 'smtp.hostinger.com',
  smtpPort: 465,
  smtpSecurity: 'tls',
} as const;

/** `tls`: encrypted from the first byte (993, 465). `starttls`: upgraded and required (587). */
export const SMTP_SECURITY = ['tls', 'starttls'] as const;
export type SmtpSecurity = (typeof SMTP_SECURITY)[number];

const hostname = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(253)
  .regex(/^(?=.*[a-z])[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/, {
    message: 'Enter the server name, e.g. imap.hostinger.com.',
  });
const port = z.coerce.number().int().min(1).max(65535);
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/, {
    message: 'Enter a domain such as mignasllc.com.',
  });

export const mailServerSchema = z.object({
  imapHost: hostname,
  imapPort: port,
  smtpHost: hostname,
  smtpPort: port,
  smtpSecurity: z.enum(SMTP_SECURITY),
  /** Only addresses at these domains may connect; empty: any address the server accepts. */
  domains: z.array(domain).max(10).default([]),
});
export type MailServerInput = z.infer<typeof mailServerSchema>;
export type MailServerSettings = z.output<typeof mailServerSchema>;

export const MAILBOX_STATUSES = ['connected', 'error'] as const;
export type MailboxStatus = (typeof MAILBOX_STATUSES)[number];

/** One person's mailbox as an administrator sees it: never the password or any mail. */
export interface TeamMailboxRow {
  userId: string;
  userName: string;
  address: string;
  status: MailboxStatus;
  lastError: string | null;
  lastCheckedAt: string | null;
  connectedAt: string;
}

export interface MailServerView {
  server: (MailServerSettings & { updatedAt: string }) | null;
  mailboxes: TeamMailboxRow[];
}

export const mailboxConnectSchema = z.object({
  address: z.email().trim().toLowerCase().max(254),
  /** Empty keeps the saved password (changing only the name or signature). */
  password: z.string().max(200).default(''),
  /** The name people see next to the address; empty: the person's name in the CRM. */
  displayName: z.string().trim().max(100).default(''),
  /** Plain text, put in the box of every new message, reply and forward. */
  signature: z.string().max(2000).default(''),
});
export type MailboxConnectInput = z.infer<typeof mailboxConnectSchema>;

/** A photo or logo under the signature: PNG or JPEG, sent inside each message (not linked). */
export const SIGNATURE_IMAGE_MAX_BYTES = 300 * 1024;
export const SIGNATURE_IMAGE_TYPES = ['image/png', 'image/jpeg'] as const;
/** Shown at most this wide in sent mail, height in proportion; a larger file stays sharp. */
export const SIGNATURE_IMAGE_SHOW_MAX_WIDTH = 240;
/** Smallest and largest picture accepted, in pixels on either side. */
export const SIGNATURE_IMAGE_MIN_SIDE = 16;
export const SIGNATURE_IMAGE_MAX_SIDE = 2000;

export interface SignatureImageView {
  contentType: (typeof SIGNATURE_IMAGE_TYPES)[number];
  width: number;
  height: number;
  /** The width and height it is shown at in sent mail. */
  showWidth: number;
  showHeight: number;
  size: number;
  updatedAt: string;
}

export interface MyMailboxView {
  /** The business has set its mail server; until then nobody can connect. */
  serverConfigured: boolean;
  domains: string[];
  mailbox: {
    address: string;
    displayName: string;
    signature: string;
    signatureImage: SignatureImageView | null;
    status: MailboxStatus;
    lastError: string | null;
    lastCheckedAt: string | null;
  } | null;
}

/** Folders by their role (RFC 6154 special-use), whatever the server names them. */
export const MAIL_FOLDERS = ['inbox', 'sent', 'drafts', 'junk', 'trash', 'archive'] as const;
export type MailFolder = (typeof MAIL_FOLDERS)[number];

export interface MailFolderView {
  folder: MailFolder;
  total: number;
  unread: number;
}

export const mailListQuerySchema = z.object({
  folder: z.enum(MAIL_FOLDERS).default('inbox'),
  q: z.string().trim().max(200).optional(),
  unread: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(false),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type MailListQuery = z.output<typeof mailListQuerySchema>;

export const MAIL_PAGE_SIZE = 25;

export interface MailAddress {
  name: string;
  address: string;
}

export interface MailSummary {
  uid: number;
  folder: MailFolder;
  from: MailAddress | null;
  to: MailAddress[];
  subject: string;
  date: string | null;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
}

export interface MailList {
  rows: MailSummary[];
  total: number;
  more: boolean;
}

export interface MailAttachmentView {
  index: number;
  fileName: string;
  contentType: string;
  size: number;
}

export interface MailMessageView extends MailSummary {
  messageId: string | null;
  cc: MailAddress[];
  replyTo: MailAddress[];
  /** The sender's HTML, untouched: the page shows it in a sandbox with remote images off. */
  html: string | null;
  text: string;
  attachments: MailAttachmentView[];
}

export const mailRefSchema = z.object({
  folder: z.enum(MAIL_FOLDERS),
  uid: z.coerce.number().int().positive(),
});
export type MailRef = z.infer<typeof mailRefSchema>;

export const mailFlagsSchema = z.object({
  seen: z.boolean().optional(),
  flagged: z.boolean().optional(),
});

const recipients = z.array(z.email().trim().toLowerCase().max(254)).max(50).default([]);

/** Sent as the `message` field (JSON) of a multipart request, with files as `files`. */
export const mailSendSchema = z
  .object({
    to: recipients,
    cc: recipients,
    bcc: recipients,
    subject: z.string().trim().max(500).default(''),
    /** Plain text, as written: the page puts the signature in the box, above any quote. */
    body: z.string().max(200_000).default(''),
    /** Answers this message: threading headers, and marked answered. */
    replyTo: mailRefSchema.optional(),
    /** Forwards this message: its attachments go along. */
    forwardOf: mailRefSchema.optional(),
    /**
     * Puts the signature picture in the message, right under the signature text where the body
     * still has it, otherwise at the end. Ignored when the person has no picture.
     */
    signatureImage: z.boolean().default(false),
  })
  .refine((m) => m.to.length + m.cc.length + m.bcc.length > 0, {
    path: ['to'],
    message: 'Add at least one recipient.',
  })
  .refine((m) => m.to.length + m.cc.length + m.bcc.length <= 50, {
    path: ['to'],
    message: 'Send to 50 people or fewer at a time.',
  });
export type MailSendInput = z.infer<typeof mailSendSchema>;

/** SMTP servers commonly refuse more; Hostinger's limit is 35 MB per message. */
export const MAIL_ATTACHMENTS_MAX_BYTES = 20 * 1024 * 1024;
export const MAIL_ATTACHMENTS_MAX_FILES = 10;

export interface MailSendResult {
  messageId: string;
  /** False when the server sent it but the copy could not be put in Sent. */
  savedToSent: boolean;
}
