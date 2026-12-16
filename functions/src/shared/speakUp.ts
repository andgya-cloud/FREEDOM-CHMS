/**
 * Speak up: anonymous reports (Andy, 2026-12-16, 1A 2A 3B 4A 5A 6A 7A 8A 9A 10A).
 * Anyone may report through a link or QR code, with no sign-in. The reporter's name, account, phone and internet
 * address are never kept. Only Andy and Doreen read reports; a report about one of the readers goes to Andy only.
 * The reporter keeps a secret code to come back, read replies and add more.
 */

export const SPEAK_TYPES = [
  { id: 'misconduct', label: 'Misconduct' },
  { id: 'safety', label: 'Safety or incident' },
  { id: 'abuse', label: 'Harassment or abuse' },
  { id: 'quality', label: 'Teaching or service quality' },
  { id: 'money', label: 'Money concern' },
  { id: 'suggestion', label: 'Suggestion' },
  { id: 'other', label: 'Other' },
] as const;
export type SpeakType = (typeof SPEAK_TYPES)[number]['id'];

export const SPEAK_STATUSES = [
  { id: 'received', label: 'Received' },
  { id: 'looking', label: 'Looking into it' },
  { id: 'resolved', label: 'Resolved' },
] as const;
export type SpeakStatus = (typeof SPEAK_STATUSES)[number]['id'];

export const typeLabel = (id: string) => SPEAK_TYPES.find((t) => t.id === id)?.label ?? 'Other';
export const statusLabel = (id: string) => SPEAK_STATUSES.find((s) => s.id === id)?.label ?? 'Received';
export const isSpeakType = (v: unknown): v is SpeakType => SPEAK_TYPES.some((t) => t.id === v);
export const isSpeakStatus = (v: unknown): v is SpeakStatus => SPEAK_STATUSES.some((s) => s.id === v);

/** 7A: a child, or harassment or abuse, makes a report URGENT. */
export const isUrgent = (type: string, child: boolean) => child || type === 'abuse';

export const TEXT_MAX = 5000;
export const SHORT_MAX = 200;
export const MAX_FILES = 3;
/** A cleaned photo or PDF, as base64. */
export const FILE_MAX_BYTES = 4 * 1024 * 1024;
export const THREAD_MAX = 200;

/** Letters that cannot be mixed up (no 0/O, 1/I/L). */
const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** FR-7K2M-Q9XA: 40 random bits, enough with the server's limit on wrong tries. */
export function makeCode(random: (n: number) => Uint8Array): string {
  const bytes = random(8);
  const s = Array.from(bytes, (b) => CODE_LETTERS[b % CODE_LETTERS.length]).join('');
  return `FR-${s.slice(0, 4)}-${s.slice(4)}`;
}
/** What the reporter typed, tidied: spaces, dashes and lower case do not matter. */
export function cleanCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.startsWith('FR')) s = s.slice(2);
  if (s.length !== 8) return null;
  return `FR-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Plain text, trimmed, with at most `max` letters. */
export function cleanText(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '';
}

export interface SpeakFile { key: string; name: string; contentType: string; size: number; by: 'reporter' | 'team' }
export interface SpeakLine { by: 'reporter' | 'team'; text: string; at: string; files?: string[] }

/** What a reader sees in the inbox. */
export interface SpeakSummary {
  id: string; ref: string; orgId: string; orgName: string; type: SpeakType; status: SpeakStatus;
  urgent: boolean; child: boolean; aboutReader: boolean; unread: boolean; createdAt: string; month: string;
  lastAt: string; preview: string; fileCount: number;
}

/** 10A: the month's report by type, by place and by status. */
export function monthSummary(rows: Pick<SpeakSummary, 'type' | 'status' | 'orgName' | 'month' | 'urgent'>[], month: string) {
  const inMonth = rows.filter((r) => r.month === month);
  const byType = SPEAK_TYPES.map((t) => ({ label: t.label, count: inMonth.filter((r) => r.type === t.id).length })).filter((x) => x.count);
  const places = [...new Set(inMonth.map((r) => r.orgName))].sort();
  const byPlace = places.map((p) => ({ label: p, count: inMonth.filter((r) => r.orgName === p).length }));
  const byStatus = SPEAK_STATUSES.map((s) => ({ label: s.label, count: inMonth.filter((r) => r.status === s.id).length }));
  return { total: inMonth.length, urgent: inMonth.filter((r) => r.urgent).length, byType, byPlace, byStatus };
}

/** Which months have reports, newest first, always including this month. */
export function speakMonths(rows: { month: string }[], thisMonth: string): string[] {
  return [...new Set([thisMonth, ...rows.map((r) => r.month)])].sort().reverse();
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return MONTH_NAMES[(m || 1) - 1] ? `${MONTH_NAMES[(m || 1) - 1]} ${y}` : month;
}
