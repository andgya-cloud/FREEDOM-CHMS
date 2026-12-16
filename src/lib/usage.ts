import { useEffect, useRef } from 'react';
import { doc, increment, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { localDateKey } from '../../functions/src/shared/datetime';
import { pageName, safeKey, tapLabel } from '../../functions/src/shared/usage';

/** A new visit after this long away. */
const VISIT_GAP_MS = 30 * 60_000;
/** A minute counts only with a tap, key or scroll in the last two. */
const ACTIVE_WINDOW_MS = 2 * 60_000;
const FLUSH_EVERY_MS = 60_000;

interface Who { uid: string; name: string; email: string; orgName: string }

interface Pending { minutes: number; visits: number; pages: Record<string, number>; taps: Record<string, number> }

function empty(): Pending { return { minutes: 0, visits: 0, pages: {}, taps: {} }; }

/** Counts not yet sent when the app was closed; they go with the next minute's write. */
const SAVED = 'usagePending';
function saveForLater(uid: string, p: Pending) {
  try { localStorage.setItem(SAVED, JSON.stringify({ uid, p })); } catch { /* private mode */ }
}
function takeSaved(uid: string): Pending | null {
  try {
    const raw = localStorage.getItem(SAVED);
    localStorage.removeItem(SAVED);
    const v = raw ? JSON.parse(raw) as { uid: string; p: Pending } : null;
    return v && v.uid === uid ? v.p : null;
  } catch { return null; }
}
function merge(into: Pending, from: Pending) {
  into.minutes += from.minutes || 0;
  into.visits += from.visits || 0;
  for (const [k, v] of Object.entries(from.pages ?? {})) into.pages[k] = (into.pages[k] ?? 0) + v;
  for (const [k, v] of Object.entries(from.taps ?? {})) into.taps[k] = (into.taps[k] ?? 0) + v;
}
function bump(map: Record<string, number>, key: string) { map[key] = (map[key] ?? 0) + 1; }
function asIncrements(map: Record<string, number>) {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, increment(v)]));
}

/**
 * Records who uses the app (Andy, 2026-12-16, 1A 3B): pages opened, buttons pressed and minutes active,
 * added up once a minute into usage/{uid}_{day}. Works offline: Firestore sends the counts when back online.
 */
export function useUsageTracking(who: Who | null, path: string) {
  const pending = useRef<Pending>(empty());
  const whoRef = useRef<Who | null>(who);
  whoRef.current = who;
  const page = pageName(path);
  const pageRef = useRef(page);
  pageRef.current = page;
  const uid = who?.uid ?? null;

  // The page opened.
  useEffect(() => {
    if (uid) bump(pending.current.pages, page);
  }, [uid, page]);

  useEffect(() => {
    if (!uid) return;
    let lastActive = Date.now();
    // Kept on the device, so opening the app again or reloading within 30 minutes is the same visit.
    const LAST_VISIT = `usageLastVisit_${uid}`;
    let lastVisit = Number((() => { try { return localStorage.getItem(LAST_VISIT); } catch { return 0; } })()) || 0;
    const saved = takeSaved(uid);
    if (saved) merge(pending.current, saved);
    const visit = () => {
      if (Date.now() - lastVisit > VISIT_GAP_MS) pending.current.visits += 1;
      lastVisit = Date.now();
    };
    visit();
    try { localStorage.setItem(LAST_VISIT, String(lastVisit)); } catch { /* private mode */ }
    const touch = () => { if (Date.now() - lastActive > VISIT_GAP_MS) visit(); lastActive = Date.now(); lastVisit = lastActive; };
    const keepVisit = () => { try { localStorage.setItem(LAST_VISIT, String(lastVisit)); } catch { /* private mode */ } };
    const tap = (e: Event) => {
      touch();
      const el = (e.target as Element | null)?.closest?.('button, [role="button"], a.btn, summary, input[type="submit"], input[type="checkbox"], select');
      if (!el) return;
      const raw = el.getAttribute('aria-label') || el.getAttribute('title')
        || (el instanceof HTMLInputElement ? (el.type === 'checkbox' ? 'Tick box' : el.value) : '')
        || (el instanceof HTMLSelectElement ? 'Dropdown' : '')
        || (el as HTMLElement).innerText || '';
      const label = tapLabel(raw, !!el.closest('li, tr, td'));
      if (label) bump(pending.current.taps, safeKey(`${pageRef.current} · ${label}`));
    };
    const flush = () => {
      const w = whoRef.current;
      const p = pending.current;
      if (!w || (!p.minutes && !p.visits && !Object.keys(p.pages).length && !Object.keys(p.taps).length)) return;
      pending.current = empty();
      const day = localDateKey();
      void setDoc(doc(db, 'usage', `${w.uid}_${day}`), {
        uid: w.uid, name: w.name, email: w.email, orgName: w.orgName, date: day, lastAt: serverTimestamp(),
        ...(p.minutes ? { minutes: increment(p.minutes) } : {}),
        ...(p.visits ? { visits: increment(p.visits) } : {}),
        ...(Object.keys(p.pages).length ? { pages: asIncrements(p.pages) } : {}),
        ...(Object.keys(p.taps).length ? { taps: asIncrements(p.taps) } : {}),
      }, { merge: true }).catch(() => { /* never get in the way of the work */ });
    };
    const tick = window.setInterval(() => {
      keepVisit();
      if (document.visibilityState === 'visible' && Date.now() - lastActive < ACTIVE_WINDOW_MS) pending.current.minutes += 1;
      flush();
    }, FLUSH_EVERY_MS);
    const hidden = () => { if (document.visibilityState === 'hidden') flush(); };
    // Closing the app: keep what is not yet sent on this device, for next time.
    const leaving = () => {
      keepVisit();
      const p = pending.current;
      if (p.minutes || p.visits || Object.keys(p.pages).length || Object.keys(p.taps).length) saveForLater(uid, p);
      pending.current = empty();
    };
    window.addEventListener('pointerdown', tap, { capture: true, passive: true });
    window.addEventListener('keydown', touch, { passive: true });
    window.addEventListener('scroll', touch, { passive: true, capture: true });
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', leaving);
    return () => {
      flush();
      window.clearInterval(tick);
      window.removeEventListener('pointerdown', tap, { capture: true });
      window.removeEventListener('keydown', touch);
      window.removeEventListener('scroll', touch, { capture: true });
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', leaving);
    };
  }, [uid]);
}
