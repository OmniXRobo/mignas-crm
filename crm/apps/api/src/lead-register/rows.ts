import {
  type ColumnMapping,
  isEmail,
  normalizeKey,
  parseBudget,
  parseLeadDate,
  phoneKey,
  type RegisterColumn,
} from '@flydesk/shared';
import { type Cell, isBlank } from './sheets.js';

/** One data row of an uploaded register, with its row number in the file (1 = headings). */
export interface RawRow {
  n: number;
  cells: Cell[];
}

/** A row read through the column mapping: the values the CRM keeps, or why it cannot. */
export interface ParsedRow {
  n: number;
  name: string | null;
  /** The number as written (text, keeps + and leading zeros). */
  mobile: string | null;
  /** Digits with country code, for finding the same person again. */
  mobileKey: string | null;
  email: string | null;
  leadDate: string | null;
  currentBusiness: string | null;
  experience: string | null;
  interest: string | null;
  /** AED. */
  budget: number | null;
  /** The status as written; null when blank. */
  status: string | null;
  errors: string[];
}

/** A cell as text: whole numbers without exponent or ".0", text trimmed. */
export function cellText(c: Cell | undefined): string | null {
  if (c === null || c === undefined) return null;
  if (typeof c === 'number') {
    if (!Number.isFinite(c)) return null;
    if (Number.isInteger(c)) return BigInt(c).toString();
    return String(c);
  }
  const t = c.trim();
  return t ? t : null;
}

const LIMITS: Partial<Record<RegisterColumn, number>> = {
  name: 120,
  currentBusiness: 500,
  experience: 500,
  interest: 500,
  status: 120,
};

export function parseRow(
  raw: RawRow,
  mapping: ColumnMapping,
  opts: { countryCode: string | null; date1904: boolean },
): ParsedRow {
  const errors: string[] = [];
  const cell = (col: RegisterColumn): Cell => {
    const i = mapping[col];
    return i === null ? null : (raw.cells[i] ?? null);
  };
  const text = (col: RegisterColumn, label: string): string | null => {
    const v = cellText(cell(col));
    const max = LIMITS[col];
    if (v && max && v.length > max) {
      errors.push(`${label} is longer than ${String(max)} characters.`);
      return v.slice(0, max);
    }
    return v;
  };
  const name = text('name', 'Name');
  const mobile = cellText(cell('mobile'));
  let mobileKey: string | null = null;
  if (mobile) {
    mobileKey = phoneKey(mobile, opts.countryCode);
    if (!mobileKey) errors.push(`Mobile number “${mobile}” is not a valid number.`);
  }
  const emailRaw = cellText(cell('email'));
  const email = emailRaw ? emailRaw.toLowerCase() : null;
  if (email && !isEmail(email)) errors.push(`Email “${emailRaw ?? ''}” is not a valid address.`);
  if (!mobile && !email) errors.push('No mobile number or email.');
  const dateCell = cell('date');
  const leadDate = parseLeadDate(
    typeof dateCell === 'string' ? dateCell.trim() || null : dateCell,
    {
      date1904: opts.date1904,
    },
  );
  if (leadDate === undefined) errors.push(`Date “${cellText(dateCell) ?? ''}” is not a date.`);
  const budgetCell = cell('budget');
  const budget = parseBudget(typeof budgetCell === 'string' ? budgetCell : budgetCell);
  if (budget === undefined)
    errors.push(`Budget “${cellText(budgetCell) ?? ''}” is not an amount in AED.`);
  return {
    n: raw.n,
    name,
    mobile,
    mobileKey,
    email,
    leadDate: leadDate ?? null,
    currentBusiness: text('currentBusiness', 'Current business'),
    experience: text('experience', 'Relevant experience'),
    interest: text('interest', 'Investment interest'),
    budget: budget ?? null,
    status: text('status', 'Status'),
    errors,
  };
}

/** Data rows that have something in them, numbered as in the file. */
export function dataRows(rows: Cell[][]): { headings: string[]; rows: RawRow[] } {
  const start = rows.findIndex((r) => r.some((c) => !isBlank(c)));
  if (start < 0) return { headings: [], rows: [] };
  const headings = (rows[start] ?? []).map((c) => cellText(c) ?? '');
  const out: RawRow[] = [];
  for (let i = start + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    if (r.some((c) => !isBlank(c))) out.push({ n: i + 1, cells: r });
  }
  return { headings, rows: out };
}

export const statusKey = (s: string): string => normalizeKey(s);
