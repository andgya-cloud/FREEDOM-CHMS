import { createHash, randomBytes } from 'node:crypto';
import { logger } from 'firebase-functions';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { db, requireCaller, type UserProfile } from './common.js';
import { appUrl, CIRCLE_SECRETS, circleMailer, EMAIL, keepTestMail } from './circleKit.js';
import { contactsFor, plainName } from './pettyContacts.js';
import { DEFAULT_TIME_ZONE, localDateKey } from './shared/datetime.js';
import { poweredByHtml } from './shared/poweredBy.js';
import { canKeepAccounts, isDirectorProfile } from './shared/permissions.js';
import type { CircleType } from './shared/circles.js';
import {
  cleanCode, cleanText, FILE_MAX_BYTES, isSpeakStatus, isSpeakType, isUrgent, makeCode, MAX_FILES, SHORT_MAX, statusLabel,
  TEXT_MAX, THREAD_MAX, typeLabel, type SpeakFile, type SpeakLine, type SpeakStatus, type SpeakSummary, type SpeakType,
} from './shared/speakUp.js';

/** The places that take reports (2A): ADIA, Freedom Church and the Hope Centre, each its own inbox. */
const PLACES = ['college', 'church_campus', 'ministry'];
const NEW_PER_PLACE_PER_DAY = 60;
const ADDS_PER_REPORT_PER_DAY = 30;
/** Wrong codes per internet address per hour. The address is held only in this memory, never saved. */
const WRONG_CODES_PER_HOUR = 20;

const col = () => db.collection('speakUp');
const hashCode = (code: string) => createHash('sha256').update(`speak-up:${code}`).digest('hex');
const filePath = (id: string, key: string) => `speakUp/${id}/${key}`;
const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

interface Report {
  ref: string; codeHash: string; orgId: string; orgName: string; orgType: string;
  type: SpeakType; child: boolean; aboutReader: boolean; urgent: boolean;
  what: string; when: string; where: string; who: string;
  status: SpeakStatus; outcome: string; thread: (SpeakLine & { teamName?: string })[]; files: SpeakFile[];
  createdAt: string; month: string; lastAt: string; seenBy: string[];
  addsOn?: string; addsCount?: number;
}

async function placeOf(orgId: unknown) {
  const id = typeof orgId === 'string' ? orgId : '';
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new HttpsError('not-found', 'This link is not working. Please ask for a new one.');
  const snap = await db.doc(`organizations/${id}`).get();
  const org = snap.data();
  if (!snap.exists || org?.deletedAt || !PLACES.includes(String(org?.type))) throw new HttpsError('not-found', 'This link is not working. Please ask for a new one.');
  return { id, name: String(org!.name || 'Freedom'), type: String(org!.type), timeZone: String(org!.timeZone || DEFAULT_TIME_ZONE) };
}

// ---- Wrong codes: counted per address in memory only, so guessing is slow and nobody's address is kept. ----
const wrong = new Map<string, { n: number; until: number }>();
function addressOf(request: CallableRequest): string {
  const ip = request.rawRequest?.ip || 'unknown';
  return createHash('sha256').update(ip).digest('hex').slice(0, 16);
}
function checkTries(request: CallableRequest) {
  const w = wrong.get(addressOf(request));
  if (w && w.until > Date.now() && w.n >= WRONG_CODES_PER_HOUR) throw new HttpsError('resource-exhausted', 'Too many tries. Please wait an hour and try again.');
}
function countWrong(request: CallableRequest) {
  const k = addressOf(request);
  const w = wrong.get(k);
  if (!w || w.until < Date.now()) wrong.set(k, { n: 1, until: Date.now() + 3_600_000 });
  else w.n += 1;
  if (wrong.size > 5000) wrong.clear();
}

async function byCode(request: CallableRequest, raw: unknown) {
  checkTries(request);
  const code = cleanCode(raw);
  const snap = code ? await col().where('codeHash', '==', hashCode(code)).limit(1).get() : null;
  if (!snap || snap.empty) {
    countWrong(request);
    throw new HttpsError('not-found', 'We could not find a report with that code. Please check it and try again.');
  }
  return snap.docs[0]!;
}

// ---- Files (9A): photos arrive already redrawn on the phone; any hidden details left in a JPEG are cut here too. ----
interface InFile { contentType: string; bytes: Buffer }
function stripJpeg(b: Buffer): Buffer {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const out: Buffer[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]!;
    if (marker === 0xda) { out.push(b.subarray(i)); return Buffer.concat(out); }
    const len = b.readUInt16BE(i + 2);
    // APP1..APP15 (camera, place, phone) and comments are dropped; APP0 (JFIF) and the picture itself stay.
    const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!drop) out.push(b.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return b;
}
function readFiles(v: unknown): InFile[] {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > MAX_FILES) throw new HttpsError('invalid-argument', `Please send at most ${MAX_FILES} photos or files.`);
  return v.map((f) => {
    const data = typeof (f as { data?: unknown })?.data === 'string' ? (f as { data: string }).data : '';
    if (!data || data.length > Math.ceil(FILE_MAX_BYTES * 1.37)) throw new HttpsError('invalid-argument', 'One of the files is too big. Please send a smaller one.');
    const bytes = Buffer.from(data, 'base64');
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { contentType: 'image/jpeg', bytes: stripJpeg(bytes) };
    if (bytes.subarray(0, 4).toString() === '%PDF') return { contentType: 'application/pdf', bytes };
    throw new HttpsError('invalid-argument', 'Please send photos or PDF files only.');
  });
}
async function saveFiles(id: string, files: InFile[], start: number, by: 'reporter' | 'team'): Promise<SpeakFile[]> {
  const bucket = getStorage().bucket();
  const out: SpeakFile[] = [];
  for (const [i, f] of files.entries()) {
    const n = start + i + 1;
    const key = `${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
    // Plain names only: the phone's own file name could say who took it.
    const name = f.contentType === 'image/jpeg' ? `Photo ${n}.jpg` : `File ${n}.pdf`;
    await bucket.file(filePath(id, key)).save(f.bytes, { contentType: f.contentType, resumable: false });
    out.push({ key, name, contentType: f.contentType, size: f.bytes.length, by });
  }
  return out;
}

// ---- Emails (8A): only "a new report has arrived", never the words of the report. ----
function readerEmails(aboutReader: boolean): string[] {
  const keep = aboutReader ? ['andrewguya'] : ['andrewguya', 'doreenmayaka'];
  return [...new Set(contactsFor('church_campus').filter((c) => keep.includes(plainName(c.name))).map((c) => c.email).filter((e) => EMAIL.test(e)))];
}
async function tellReaders(place: { type: string; name: string }, r: Pick<Report, 'ref' | 'urgent' | 'aboutReader'>, id: string, kind: 'new' | 'more') {
  const to = readerEmails(r.aboutReader);
  if (!to.length) return;
  try {
    const m = circleMailer(place.type as CircleType);
    if (!m) return;
    const subject = `${r.urgent ? 'URGENT: ' : ''}${kind === 'new' ? 'A new anonymous report' : 'More on an anonymous report'} (${r.ref}, ${place.name})`;
    const lines = [
      kind === 'new' ? `A new anonymous report has arrived for ${place.name}.` : `The reporter has added more to report ${r.ref} (${place.name}).`,
      r.urgent ? 'It is marked URGENT because it is about a child, or about harassment or abuse. Please read it today.' : '',
      r.aboutReader ? 'The reporter said it is about someone who reads reports, so only Andrew Guya can see it.' : '',
      'For the reporter\'s safety, this email does not include what they wrote. Open the app to read it:',
      `${appUrl()}/speak-up/${id}`,
    ].filter(Boolean);
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1f2a24;line-height:1.55">
<h2 style="color:${r.urgent ? '#b3261e' : '#0f3b25'};margin:0 0 12px">${esc(subject)}</h2>
${lines.map((p) => `<p style="margin:0 0 12px">${p.startsWith('http') ? `<a href="${esc(p)}">Open the report</a>` : esc(p)}</p>`).join('\n')}
${poweredByHtml()}</div>`;
    const info = await m.transport.sendMail({ from: `"${m.name}" <${m.from}>`, to: to.join(', '), subject, text: lines.join('\n\n'), html, priority: r.urgent ? 'high' : 'normal' });
    await keepTestMail(m.test, info, `speakup-${kind}`);
  } catch (err) {
    logger.warn('Speak up email failed', (err as Error)?.message);
  }
}

// ---- The readers: Andy and Doreen only (3B); a report about a reader is Andy's only (4A). ----
async function reader(request: CallableRequest) {
  const caller = await requireCaller(request);
  if (!canKeepAccounts(caller.profile)) throw new HttpsError('permission-denied', 'Only Mr Andrew and Doreen read anonymous reports.');
  return { uid: caller.uid, profile: caller.profile, andy: isDirectorProfile(caller.profile) };
}
function mayRead(r: Report, who: { andy: boolean }) { return !r.aboutReader || who.andy; }
async function readable(id: unknown, who: { andy: boolean }) {
  const docId = typeof id === 'string' && /^[A-Za-z0-9]{1,40}$/.test(id) ? id : '';
  const snap = docId ? await col().doc(docId).get() : null;
  if (!snap?.exists || !mayRead(snap.data() as Report, who)) throw new HttpsError('not-found', 'This report is not there.');
  return { ref: snap.ref, r: snap.data() as Report };
}
function summary(id: string, r: Report, uid: string): SpeakSummary {
  return {
    id, ref: r.ref, orgId: r.orgId, orgName: r.orgName, type: r.type, status: r.status, urgent: r.urgent, child: r.child, aboutReader: r.aboutReader,
    unread: !(r.seenBy ?? []).includes(uid), createdAt: r.createdAt, month: r.month, lastAt: r.lastAt, preview: r.what.slice(0, 140), fileCount: (r.files ?? []).length,
  };
}
/** What the reporter sees with their code: the team's replies show as "Freedom team", never a name. */
function reporterView(r: Report) {
  return {
    ref: r.ref, orgName: r.orgName, type: r.type, typeLabel: typeLabel(r.type), status: r.status, statusLabel: statusLabel(r.status), outcome: r.outcome,
    createdOn: r.createdAt.slice(0, 10), what: r.what,
    thread: (r.thread ?? []).map((l) => ({ by: l.by, text: l.text, at: l.at, files: l.files ?? [] })),
  };
}

/**
 * Speak up (Andy, 2026-12-16). Open to anyone, no sign-in; the caller's account is never read or kept:
 *   'places' → { places: [{ id, name }] }, 'page' { orgId } → { name }
 *   'send' { orgId, type, child, aboutReader, what, when, where, who, files, website } → { code, ref }
 *   'open' { code } → the report as the reporter sees it
 *   'add' { code, text, files } → the same
 * Andy and Doreen only:
 *   'inbox' → { reports }, 'count' → { unread, urgent, open }, 'one' { id }, 'reply' { id, text }, 'status' { id, status, outcome },
 *   'file' { id, key } → { data, contentType, name }, 'delete' { id } (Andy only)
 */
export const speakUp = onCall({ invoker: 'public', memory: '512MiB', timeoutSeconds: 60, maxInstances: 10, secrets: CIRCLE_SECRETS }, async (request) => {
  const data = (request.data ?? {}) as Record<string, unknown>;
  const action = String(data.action ?? '');
  const now = new Date();

  // The sign-in page's link (Andy, 2026-12-16, 2A): the places to choose from, by name only.
  if (action === 'places') {
    const snap = await db.collection('organizations').where('type', 'in', PLACES).get();
    const places = snap.docs.filter((d) => !d.get('deletedAt') && d.get('training') !== true && d.get('active') !== false)
      .map((d) => ({ id: d.id, name: String(d.get('name') || 'Freedom') })).sort((a, b) => a.name.localeCompare(b.name));
    return { places };
  }

  if (action === 'page') {
    const place = await placeOf(data.orgId);
    return { name: place.name };
  }

  if (action === 'send') {
    const place = await placeOf(data.orgId);
    // A box only robots fill in.
    if (cleanText(data.website, 200)) return { code: makeCode((n) => randomBytes(n)), ref: 'SU-0000' };
    if (!isSpeakType(data.type)) throw new HttpsError('invalid-argument', 'Please choose what kind of report this is.');
    const what = cleanText(data.what, TEXT_MAX);
    if (what.length < 10) throw new HttpsError('invalid-argument', 'Please tell us what happened, in a few words or more.');
    const files = readFiles(data.files);
    const today = localDateKey(now, place.timeZone);
    const dayRef = db.doc(`speakUpMeta/day_${place.id}_${today}`);
    const counterRef = db.doc('speakUpMeta/counter');
    const year = today.slice(0, 4);
    const code = makeCode((n) => randomBytes(n));
    const id = col().doc().id;
    const child = data.child === true;
    const aboutReader = data.aboutReader === true;
    const urgent = isUrgent(data.type, child);
    const ref = await db.runTransaction(async (t) => {
      const [day, counter] = await Promise.all([t.get(dayRef), t.get(counterRef)]);
      if (Number(day.get('n') ?? 0) >= NEW_PER_PLACE_PER_DAY) throw new HttpsError('resource-exhausted', 'Many reports came in today. Please try again tomorrow.');
      const n = counter.get('year') === year ? Number(counter.get('n') ?? 0) + 1 : 1;
      t.set(dayRef, { n: FieldValue.increment(1) }, { merge: true });
      t.set(counterRef, { year, n });
      return `SU-${year}-${String(n).padStart(3, '0')}`;
    });
    const saved = await saveFiles(id, files, 0, 'reporter');
    const at = now.toISOString();
    const report: Report = {
      ref, codeHash: hashCode(code), orgId: place.id, orgName: place.name, orgType: place.type,
      type: data.type, child, aboutReader, urgent, what,
      when: cleanText(data.when, SHORT_MAX), where: cleanText(data.where, SHORT_MAX), who: cleanText(data.who, SHORT_MAX),
      status: 'received', outcome: '', thread: saved.length ? [{ by: 'reporter', text: '', at, files: saved.map((f) => f.key) }] : [], files: saved,
      createdAt: at, month: today.slice(0, 7), lastAt: at, seenBy: [],
    };
    await col().doc(id).set(report);
    await tellReaders(place, report, id, 'new');
    return { code, ref };
  }

  if (action === 'open') {
    const snap = await byCode(request, data.code);
    return reporterView(snap.data() as Report);
  }

  if (action === 'add') {
    const snap = await byCode(request, data.code);
    const r = snap.data() as Report;
    const text = cleanText(data.text, TEXT_MAX);
    const files = readFiles(data.files);
    if (!text && !files.length) throw new HttpsError('invalid-argument', 'Please write something or add a photo.');
    if ((r.files ?? []).length + files.length > MAX_FILES * 4) throw new HttpsError('invalid-argument', 'This report already has many files.');
    if ((r.thread ?? []).length >= THREAD_MAX) throw new HttpsError('resource-exhausted', 'This report is full. Please start a new report.');
    const today = localDateKey(now);
    const adds = r.addsOn === today ? Number(r.addsCount ?? 0) : 0;
    if (adds >= ADDS_PER_REPORT_PER_DAY) throw new HttpsError('resource-exhausted', 'Please try again tomorrow.');
    const saved = await saveFiles(snap.id, files, (r.files ?? []).length, 'reporter');
    const at = now.toISOString();
    const line: SpeakLine = { by: 'reporter', text, at, ...(saved.length ? { files: saved.map((f) => f.key) } : {}) };
    await snap.ref.update({ thread: FieldValue.arrayUnion(line), ...(saved.length ? { files: FieldValue.arrayUnion(...saved) } : {}), lastAt: at, seenBy: [], addsOn: today, addsCount: adds + 1 });
    await tellReaders({ type: r.orgType, name: r.orgName }, r, snap.id, 'more');
    const fresh = (await snap.ref.get()).data() as Report;
    return reporterView(fresh);
  }

  // ---- Readers ----
  const who = await reader(request);

  if (action === 'inbox' || action === 'count') {
    const all = (await col().orderBy('createdAt', 'desc').limit(1000).get()).docs
      .filter((d) => mayRead(d.data() as Report, who))
      .map((d) => summary(d.id, d.data() as Report, who.uid));
    if (action === 'count') {
      return {
        unread: all.filter((r) => r.unread).length,
        urgent: all.filter((r) => r.urgent && r.status !== 'resolved').length,
        open: all.filter((r) => r.status !== 'resolved').length,
      };
    }
    return { reports: all };
  }

  if (action === 'one') {
    const { ref, r } = await readable(data.id, who);
    if (!(r.seenBy ?? []).includes(who.uid)) await ref.update({ seenBy: FieldValue.arrayUnion(who.uid) });
    return {
      ...summary(ref.id, r, who.uid), unread: false,
      what: r.what, when: r.when, where: r.where, who: r.who, outcome: r.outcome, typeLabel: typeLabel(r.type), statusLabel: statusLabel(r.status),
      thread: r.thread ?? [], files: r.files ?? [],
    };
  }

  if (action === 'reply') {
    const { ref, r } = await readable(data.id, who);
    const text = cleanText(data.text, TEXT_MAX);
    if (!text) throw new HttpsError('invalid-argument', 'Please write your reply.');
    if ((r.thread ?? []).length >= THREAD_MAX) throw new HttpsError('resource-exhausted', 'This report is full.');
    const at = now.toISOString();
    const line = { by: 'team', text, at, teamName: String((who.profile as UserProfile).displayName ?? '') };
    await ref.update({ thread: FieldValue.arrayUnion(line), lastAt: at, ...(r.status === 'received' ? { status: 'looking' } : {}) });
    return { ok: true };
  }

  if (action === 'status') {
    const { ref } = await readable(data.id, who);
    if (!isSpeakStatus(data.status)) throw new HttpsError('invalid-argument', 'Please choose a status.');
    const outcome = cleanText(data.outcome, TEXT_MAX);
    if (data.status === 'resolved' && !outcome) throw new HttpsError('invalid-argument', 'Please write what was done before marking it resolved.');
    await ref.update({ status: data.status, outcome, lastAt: now.toISOString() });
    return { ok: true };
  }

  if (action === 'file') {
    const { r } = await readable(data.id, who);
    const f = (r.files ?? []).find((x) => x.key === data.key);
    if (!f) throw new HttpsError('not-found', 'This file is not there.');
    const [bytes] = await getStorage().bucket().file(filePath(String(data.id), f.key)).download();
    return { data: bytes.toString('base64'), contentType: f.contentType, name: f.name };
  }

  if (action === 'delete') {
    if (!who.andy) throw new HttpsError('permission-denied', 'Only Mr Andrew deletes a report.');
    const { ref, r } = await readable(data.id, who);
    const bucket = getStorage().bucket();
    await Promise.all((r.files ?? []).map((f) => bucket.file(filePath(ref.id, f.key)).delete().catch(() => undefined)));
    await ref.delete();
    return { ok: true };
  }

  throw new HttpsError('invalid-argument', 'Unknown action.');
});
