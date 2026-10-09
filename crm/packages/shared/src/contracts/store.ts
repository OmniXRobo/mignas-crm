import { z } from 'zod';
import { emailSchema } from './auth.js';

/** EA store (ADR 0031): Expert Advisors sold by licence, paid in USDT. Money is USD cents. */

export const planPeriodSchema = z.enum(['monthly', 'yearly', 'lifetime']);
export type PlanPeriod = z.infer<typeof planPeriodSchema>;
export const PLAN_PERIODS: readonly PlanPeriod[] = planPeriodSchema.options;

export const productStatusSchema = z.enum(['draft', 'active', 'archived']);
export type ProductStatus = z.infer<typeof productStatusSchema>;

export const productFileKindSchema = z.enum(['performance', 'guide', 'preset', 'ea', 'image']);
export type ProductFileKind = z.infer<typeof productFileKindSchema>;

export const cryptoNetworkSchema = z.enum(['TRC20', 'BEP20', 'ERC20']);
export type CryptoNetwork = z.infer<typeof cryptoNetworkSchema>;

/** Human names for the networks, shown next to every address. */
export const NETWORK_LABELS: Record<CryptoNetwork, string> = {
  TRC20: 'Tron (TRC20)',
  BEP20: 'BNB Smart Chain (BEP20)',
  ERC20: 'Ethereum (ERC20)',
};

const cents = z.number().int().min(100).max(100_000_000).nullable();
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable()
    .default(null);

export const productInputSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lower-case letters, numbers and dashes.')
      .max(60),
    name: z.string().trim().min(2).max(80),
    model: z.string().trim().min(1).max(80),
    tagline: optText(160),
    description: optText(5000),
    markets: optText(200),
    status: productStatusSchema.default('draft'),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
    priceMonthly: cents.default(null),
    priceYearly: cents.default(null),
    priceLifetime: cents.default(null),
    ibFree: z.boolean().default(false),
    installGuide: optText(20_000),
  })
  .refine(
    (p) =>
      p.status !== 'active' ||
      p.ibFree ||
      p.priceMonthly !== null ||
      p.priceYearly !== null ||
      p.priceLifetime !== null,
    {
      message: 'An EA on sale needs at least one price, or to be free through the IB link.',
      path: ['status'],
    },
  );
export type ProductInput = z.output<typeof productInputSchema>;

export interface ProductFileView {
  id: string;
  kind: ProductFileKind;
  fileName: string;
  fileSize: number;
  createdAt: string;
}

export interface ProductPrices {
  monthly: number | null;
  yearly: number | null;
  lifetime: number | null;
}

/** What clients see in the store. Presets and the EA file appear only to licence holders. */
export interface ProductView {
  id: string;
  slug: string;
  name: string;
  model: string;
  tagline: string | null;
  description: string | null;
  markets: string | null;
  prices: ProductPrices;
  currency: string;
  ibFree: boolean;
  hasInstallGuide: boolean;
  files: ProductFileView[];
  /** The client already holds an active licence for this EA. */
  owned: boolean;
}

export interface StaffProductView extends Omit<ProductView, 'owned'> {
  status: ProductStatus;
  sortOrder: number;
  installGuide: string | null;
  version: number;
  updatedAt: string;
  activeLicences: number;
}

export const walletInputSchema = z.object({
  network: cryptoNetworkSchema,
  address: z.string().trim().min(20).max(80),
  label: optText(60),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});
export type WalletInput = z.output<typeof walletInputSchema>;

export interface WalletView {
  id: string;
  network: CryptoNetwork;
  asset: string;
  address: string;
  label: string | null;
  enabled: boolean;
  sortOrder: number;
}

export const orderCreateSchema = z.object({
  productId: z.uuid(),
  period: planPeriodSchema,
});

export const orderStatusSchema = z.enum([
  'awaiting_payment',
  'verifying',
  'paid',
  'rejected',
  'cancelled',
]);
export type OrderStatus = z.infer<typeof orderStatusSchema>;
export type PaymentStatus = 'checking' | 'confirmed' | 'rejected';

/** Form fields sent with the optional receipt picture (multipart). */
export const paymentSubmitFieldsSchema = z.object({
  walletId: z.uuid(),
  txHash: z
    .string()
    .trim()
    .max(80)
    .transform((v) => v || undefined)
    .optional(),
});

export interface PaymentView {
  id: string;
  network: CryptoNetwork;
  asset: string;
  address: string;
  txHash: string | null;
  explorerUrl: string | null;
  amountMinor: number;
  receivedMinor: number | null;
  status: PaymentStatus;
  /** Where the automatic check stands, in plain words. */
  checkNote: string | null;
  /** True while the chain is still being checked automatically. */
  autoChecking: boolean;
  hasReceipt: boolean;
  createdAt: string;
  verifiedBy: 'chain' | 'staff' | null;
  verifiedAt: string | null;
  rejectReason: string | null;
}

export interface OrderView {
  id: string;
  product: { id: string; name: string; model: string };
  period: PlanPeriod;
  amountMinor: number;
  currency: string;
  status: OrderStatus;
  createdAt: string;
  paidAt: string | null;
  licenceId: string | null;
  payments: PaymentView[];
}

export interface ClientRef {
  id: string;
  displayName: string;
  email: string;
  phone: string | null;
}

export interface StaffPaymentView extends PaymentView {
  orderId: string;
  orderStatus: OrderStatus;
  period: PlanPeriod;
  product: { id: string; name: string };
  client: ClientRef;
  verifiedByName: string | null;
}

export const paymentDecisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('confirm') }),
  z.object({ action: z.literal('reject'), reason: z.string().trim().min(3).max(300) }),
  /** Look on the chain again now (after the client fixed the transaction id, or a network hiccup). */
  z.object({ action: z.literal('recheck') }),
]);

export type LicenceStatus = 'active' | 'expired' | 'revoked';
export type LicenceSource = 'purchase' | 'ib' | 'manual' | 'migrated';

export interface LicenceView {
  id: string;
  product: { id: string; slug: string; name: string; model: string };
  /** The full key; null for keys carried over from the old system, which only kept a fingerprint. */
  key: string | null;
  keyPrefix: string;
  legacy: boolean;
  period: PlanPeriod | null;
  source: LicenceSource;
  status: LicenceStatus;
  startsAt: string;
  expiresAt: string | null;
  accountLogin: string | null;
}

export interface StaffLicenceView extends Omit<LicenceView, 'key'> {
  client: ClientRef;
  issuedByName: string | null;
  revokeReason: string | null;
  lastCheckAt: string | null;
}

export const licenceIssueSchema = z.object({
  portalAccountId: z.uuid(),
  productId: z.uuid(),
  period: planPeriodSchema,
});
export const licenceRevokeSchema = z.object({ reason: z.string().trim().min(3).max(300) });

/** The EA's online check (public, rate-limited). */
export const licenceCheckSchema = z.object({
  key: z.string().trim().min(8).max(80),
  /** The MT5 account number the EA is running on. */
  account: z
    .string()
    .trim()
    .regex(/^\d{3,20}$/),
  /** The EA's slug, so a key for one EA cannot run another. */
  product: z.string().trim().max(60).optional(),
});

export const ibStatusSchema = z.enum(['not_ib', 'pending', 'verified', 'rejected']);
export type IbStatus = z.infer<typeof ibStatusSchema>;
export type SetupStatus =
  'none' | 'queued' | 'installing' | 'running' | 'stopping' | 'stopped' | 'error';

/** A client links a real MT5 account so we run their chosen EA on our server. */
export const tradingAccountInputSchema = z.object({
  broker: z.string().trim().min(2).max(80),
  server: z.string().trim().min(2).max(120),
  login: z
    .string()
    .trim()
    .regex(/^\d{3,20}$/, 'Your MT5 account number (digits only).'),
  password: z.string().min(4).max(64),
  /** Which EA to run. Optional at first: they can choose once a licence is ready. */
  productId: z.uuid().nullable().default(null),
  /** Opened through our IB link, so the EA is free on this account once staff confirm it. */
  viaIb: z.boolean().default(false),
});

export const tradingAccountUpdateSchema = z.object({
  productId: z.uuid().nullable().optional(),
  password: z.string().min(4).max(64).optional(),
  /** Start or stop the EA on our server. */
  running: z.boolean().optional(),
});

export interface TradingAccountView {
  id: string;
  broker: string;
  server: string;
  login: string;
  ibStatus: IbStatus;
  ibNote: string | null;
  product: { id: string; name: string } | null;
  setupStatus: SetupStatus;
  setupNote: string | null;
  lastHeartbeatAt: string | null;
  createdAt: string;
}

export interface StaffTradingAccountView extends TradingAccountView {
  client: ClientRef;
}

export const ibDecisionSchema = z.object({
  verified: z.boolean(),
  note: optText(300),
});

/** One broker we are an IB with, and our sign-up link there. */
export const ibBrokerSchema = z.object({
  broker: z.string().trim().min(2).max(80),
  link: z.url().max(500),
});
export type IbBroker = z.output<typeof ibBrokerSchema>;

/** The IB links shown at the top of the client portal, one button per broker. */
export const ibSettingsSchema = z.object({
  brokers: z.array(ibBrokerSchema).max(6).default([]),
  /** One or two lines telling clients what they get. */
  note: optText(500),
});
export type IbSettings = z.output<typeof ibSettingsSchema>;

/** Self sign-up on the client portal. */
export const portalSignupSchema = z.object({
  email: emailSchema,
  displayName: z.string().trim().min(2).max(120),
  phone: z
    .string()
    .trim()
    .regex(/^\+[1-9]\d{6,14}$/, 'Use the international format, e.g. +971501234567.'),
  country: optText(80),
  locale: z.enum(['en', 'ar']).default('en'),
});
