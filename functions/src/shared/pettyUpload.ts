/**
 * Raising requisitions from a file (Andy, 2026-12-23, 4A 5A 6A): the Excel template (one line per item), or
 * a PDF of it, is read into requisitions to check before saving. Lines next to each other with the same date,
 * requester, category and payee are one requisition. Each one is then saved waiting for signatures.
 * Shared by the upload page and the uploadPettyRequests function.
 */
import { MAX_PETTY_CASH_ITEMS, cleanMpesaCode, lineAmountCents, MPESA_CODE, type PettyCashItem } from './pettyCash.js';

export const UPLOAD_COLUMNS = ['Date', 'Requested by', 'Category', 'Description', 'Quantity', 'Unit price (KES)', 'Paid to', 'Payment code'] as const;
/** At most this many requisitions in one upload. */
export const MAX_UPLOAD_REQUISITIONS = 60;

export interface UploadRequisition {
  /** The sheet line of its first item, to point at in the preview. */
  line: number;
  /** YYYY-MM-DD, or '' when the line had no date (it then counts in this month). */
  date: string;
  requestedBy: string;
  category: string;
  /** "Other" says what it is for: the first item's description. */
  categoryNote: string | null;
  items: PettyCashItem[];
  payee: string | null;
  mpesaCode: string | null;
  problems: string[];
}

type Cell = string | number | boolean | Date | null | undefined;
const text = (v: Cell) => (v == null ? '' : v instanceof Date ? dayOf(v) : String(v)).replace(/\s+/g, ' ').trim();
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A date cell (a real date, an Excel day number, "2026-12-04", "4/12/2026" or "4 Dec 2026") as YYYY-MM-DD, or ''. */
export function dayOf(v: Cell): string {
  if (v instanceof Date) return new Date(v.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86_400_000).toISOString().slice(0, 10);
  const s = text(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const w = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})$/.exec(s);
  const mon = w ? ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(w[2]!.toLowerCase()) : -1;
  return w && mon >= 0 ? `${w[3]}-${String(mon + 1).padStart(2, '0')}-${w[1]!.padStart(2, '0')}` : '';
}

/** Shillings in a cell (a number, or "21,700" / "KES 1,500.50") as cents, or null. */
export function centsOf(v: Cell): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v * 100) : null;
  const s = text(v).replace(/^(kes|kshs?)\.?/i, '').replace(/[,\s]/g, '');
  return /^\d+(\.\d{1,2})?$/.test(s) && Number(s) > 0 ? Math.round(Number(s) * 100) : null;
}
function quantityOf(v: Cell): number | null {
  if (v == null || text(v) === '') return 1;
  const n = typeof v === 'number' ? v : Number(text(v).replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n <= 100000 ? n : null;
}

/** The category as the app spells it ("transport" → "Transport", "office and supplies" → "Office & supplies"), or null. */
export function matchCategory(value: string, categories: readonly string[]): string | null {
  const v = norm(value.replace(/\band\b/gi, '&'));
  if (!v) return null;
  return categories.find((c) => norm(c) === v) ?? categories.find((c) => norm(c).startsWith(v) || v.startsWith(norm(c))) ?? null;
}

/** Which column holds each heading, found in the first 15 rows (a title or logo row may sit above). */
function findHeader(rows: Cell[][]): { at: number; cols: number[] } | null {
  for (let at = 0; at < Math.min(rows.length, 15); at++) {
    const row = rows[at] ?? [];
    const cols = UPLOAD_COLUMNS.map((name) => {
      const n = norm(name);
      const short = norm(name.replace(/\s*\(.*\)$/, ''));
      return row.findIndex((c) => { const t = norm(text(c)); return t === n || t === short || (short === 'paymentcode' && /mpesacode|transactioncode/.test(t)); });
    });
    // Description and Unit price are enough to read; the rest may be missing.
    if (cols[3]! >= 0 && cols[5]! >= 0) return { at, cols };
  }
  return null;
}

/**
 * Reads the template's rows (header first, as Excel or a PDF gives them) into requisitions. Problems are listed
 * on each requisition, not thrown, so the preview can show them and the person can correct them.
 */
export function readUploadRows(rows: Cell[][], categories: readonly string[]): { requisitions: UploadRequisition[]; problems: string[] } {
  const header = findHeader(rows);
  if (!header) return { requisitions: [], problems: [`The headings were not found. Use the template: ${UPLOAD_COLUMNS.join(', ')}.`] };
  const [cDate, cBy, cCat, cDesc, cQty, cPrice, cPaid, cCode] = header.cols as [number, number, number, number, number, number, number, number];
  const at = (row: Cell[], i: number) => (i >= 0 ? row[i] : undefined);
  const out: UploadRequisition[] = [];
  const problems: string[] = [];
  for (let r = header.at + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const description = text(at(row, cDesc)).slice(0, 200);
    const priceCell = at(row, cPrice);
    if (!description && !text(priceCell)) continue;
    // The template's example line is left out.
    if (/^example\b/i.test(description) || /^e\.?g\.?\b/i.test(description)) continue;
    const line = r + 1;
    const date = dayOf(at(row, cDate));
    const requestedBy = text(at(row, cBy)).slice(0, 120);
    const catText = text(at(row, cCat));
    const category = matchCategory(catText, categories);
    const payee = text(at(row, cPaid)).slice(0, 120) || null;
    const code = cleanMpesaCode(text(at(row, cCode)));
    const quantity = quantityOf(at(row, cQty));
    const unitPriceCents = centsOf(priceCell);
    const rowProblems: string[] = [];
    if (text(at(row, cDate)) && !date) rowProblems.push(`Line ${line}: the date "${text(at(row, cDate))}" was not understood (use 4/12/2026).`);
    if (!category) rowProblems.push(catText ? `Line ${line}: "${catText}" is not a category here (${categories.join(', ')}).` : `Line ${line}: choose a category.`);
    if (!description) rowProblems.push(`Line ${line}: the description is empty.`);
    if (quantity == null) rowProblems.push(`Line ${line}: check the quantity.`);
    if (unitPriceCents == null) rowProblems.push(`Line ${line}: check the unit price.`);
    if (code && !MPESA_CODE.test(code)) rowProblems.push(`Line ${line}: an M-Pesa code has 10 letters and numbers, such as SJK4H2XQ7P.`);
    const item: PettyCashItem = {
      description: description || '(no description)', quantity: quantity ?? 1, unitPriceCents: unitPriceCents ?? 0,
      amountCents: quantity != null && unitPriceCents != null ? lineAmountCents(quantity, unitPriceCents) : 0,
    };
    const prev = out[out.length - 1];
    const same = prev && prev.date === date && norm(prev.requestedBy) === norm(requestedBy) && prev.category === (category ?? catText)
      && norm(prev.payee ?? '') === norm(payee ?? '') && prev.items.length < MAX_PETTY_CASH_ITEMS && rows[r - 1] && text(rows[r - 1]![cDesc]) !== '';
    if (same) {
      prev.items.push(item);
      if (code && !prev.mpesaCode) prev.mpesaCode = code;
      prev.problems.push(...rowProblems);
    } else {
      out.push({
        line, date, requestedBy, category: category ?? catText, categoryNote: category === 'Other' ? description.slice(0, 120) || null : null,
        items: [item], payee, mpesaCode: code || null, problems: rowProblems,
      });
    }
  }
  if (out.length === 0) problems.push('No lines were found under the headings.');
  if (out.length > MAX_UPLOAD_REQUISITIONS) problems.push(`At most ${MAX_UPLOAD_REQUISITIONS} requisitions in one upload; this file has ${out.length}. Split it into two files.`);
  return { requisitions: out, problems };
}

/** The month a requisition counts in: its date's month, or this month when it has none. */
export function uploadMonth(date: string, today: string): string {
  return (date || today).slice(0, 7);
}
