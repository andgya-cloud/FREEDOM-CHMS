/**
 * "Who uses the app" (Andy, 2026-12-16, 1A 2B 3B 4B 5A): each signed-in person's day is one document,
 * usage/{uid}_{YYYY-MM-DD}, with counts of the pages they opened, the buttons they pressed and the minutes
 * they spent. Only Andrew and Doreen read it; it is kept for good. Never what was typed, and never which
 * person or child was opened: pages are named from the address with its record ids taken out.
 */

/** A record id in an address: Firestore ids, long tokens, numbers. */
function isIdSegment(seg: string): boolean {
  if (/^\d+$/.test(seg)) return true;
  if (/^HC-\d+$/i.test(seg)) return true;
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(seg)) return true;
  // Mixed letters and digits of 12+ characters (Firestore ids are 20).
  return seg.length >= 12 && /\d/.test(seg) && /[a-z]/i.test(seg) && !seg.includes('-');
}

/** "/petty-cash/receipts" -> "Petty cash › Receipts"; "/" -> "Today"; ids dropped. */
export function pageName(path: string): string {
  const segs = path.split(/[?#]/)[0].split('/').filter(Boolean).map((s) => decodeURIComponentSafe(s)).filter((s) => !isIdSegment(s));
  if (!segs.length) return 'Today';
  return safeKey(segs.slice(0, 3).map((s) => {
    const words = s.replace(/[-_]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }).join(' › '));
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Looks like a person's name: two to four capitalised words, no digits ("Mary Wanjiku", "Amos K. Muya"). */
export function looksLikeName(label: string): boolean {
  const words = label.trim().split(/\s+/);
  if (words.length < 2 || words.length > 4 || /\d/.test(label)) return false;
  return words.every((w) => /^[A-Z][a-zA-Z'’.-]*$/.test(w));
}

/**
 * The name kept for a button. Buttons inside a list or table that carry a person's name count as
 * "A name in a list", so no child or member is recorded (Andy's privacy rule for 3B).
 */
export function tapLabel(text: string, inList: boolean): string | null {
  const first = (text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const clean = first.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (looksLikeName(clean) && inList) return 'A name in a list';
  if (/@|\+?\d[\d\s]{7,}/.test(clean)) return null; // emails or phone numbers
  return safeKey(clean.length > 40 ? `${clean.slice(0, 39)}…` : clean);
}

/** A map key Firestore accepts and the page can show. */
export function safeKey(s: string): string {
  return s.replace(/[.`*~[\]/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '—';
}

export interface UsageDay {
  uid: string;
  name: string;
  email?: string;
  orgName?: string;
  date: string;
  minutes?: number;
  visits?: number;
  pages?: Record<string, number>;
  taps?: Record<string, number>;
}

export interface UsagePerson {
  uid: string;
  name: string;
  orgName: string;
  days: number;
  minutes: number;
  visits: number;
  taps: number;
  lastDate: string;
  pages: Record<string, number>;
  tapCounts: Record<string, number>;
}

function addCounts(into: Record<string, number>, from: Record<string, number> | undefined) {
  for (const [k, v] of Object.entries(from ?? {})) into[k] = (into[k] ?? 0) + (Number(v) || 0);
}

/** Adds up the day documents, one line per person, most time first. */
export function summarisePeople(days: UsageDay[]): UsagePerson[] {
  const by = new Map<string, UsagePerson>();
  for (const d of days) {
    const p = by.get(d.uid) ?? { uid: d.uid, name: d.name, orgName: d.orgName ?? '', days: 0, minutes: 0, visits: 0, taps: 0, lastDate: '', pages: {}, tapCounts: {} };
    p.days += 1;
    p.minutes += Number(d.minutes) || 0;
    p.visits += Number(d.visits) || 0;
    p.taps += Object.values(d.taps ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);
    if (d.date >= p.lastDate) { p.lastDate = d.date; p.name = d.name || p.name; p.orgName = d.orgName || p.orgName; }
    addCounts(p.pages, d.pages);
    addCounts(p.tapCounts, d.taps);
    by.set(d.uid, p);
  }
  return [...by.values()].sort((a, b) => b.minutes - a.minutes || b.visits - a.visits || a.name.localeCompare(b.name));
}

/** The biggest counts first. */
export function topCounts(counts: Record<string, number>, n = 10): { label: string; value: number }[] {
  return Object.entries(counts).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label)).slice(0, n);
}

/** "1 h 25 min", "40 min". */
export function formatMinutes(m: number): string {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}
