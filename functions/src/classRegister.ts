import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { db, FieldValue, requireCaller } from './common.js';
import { localDateKey, zonedParts, DEFAULT_TIME_ZONE } from './shared/datetime.js';
import { firstName, tidyName } from './shared/people.js';
import { normalizePhone } from './shared/phone.js';
import { attendanceIdFor, attended } from './shared/attendance.js';
import { can, canAccessOrg, canKeepAccounts } from './shared/permissions.js';
import type { Timestamp } from 'firebase-admin/firestore';
import { coverage, enrollmentIdFor, programSessionIdFor, type CompletionRule, type PlanEntry, type SessionLike, type Topic } from './shared/programs.js';
import { meetPercent } from './shared/meetList.js';
import { nameWords } from './shared/classList.js';
import type { ClassRecord } from './shared/classRecord.js';
import {
  CHECK_WORD_INPUT, classMinutes, classWords, END_WORD_INPUT, LATER_WORD_LABEL, LATER_WORDS, MEET_PASS_PERCENT, minutesLabel, wordTimes, type LaterWord,
} from './shared/classRegister.js';
import { codeWordFrom, CODE_WORD_INPUT, HAND_MINUTES, progressPath, isWindowOpen, nextPlanned, ONLINE_LINK_INPUT, sameWord, percentOf, plannedOn, QR_SLOTS_GOOD, scanWindow, slotNow } from './shared/classRegister.js';

/**
 * The class register's QR check-in (Freedom 252, Andy 2026-11-09, 1A-7A). One callable, several actions:
 *   public (no sign-in):
 *     { action: 'info', orgId, eventId, k }                 → what the class is, and whether scanning is open
 *     { action: 'checkin', orgId, eventId, k, phone, name? } → marks the student present (adds them if new, 3A)
 *     { action: 'progress', orgId, token }                   → a student's own progress page (5A)
 *   staff:
 *     { action: 'key', orgId, eventId }        → the class's secret, so the leader's screen can show a code that changes every minute (1A)
 *     { action: 'links', orgId, programId }    → each student's progress link, for the WhatsApp reminders (6A)
 *     { action: 'import', orgId, programId, rows } → adds and enrols a list of students
 *     { action: 'markList', orgId, programId, date, rows: [{ personId } | { name }] } → marks a class from a list of names
 *     { action: 'meetNames', orgId }                          → Meet names already matched to students
 *     { action: 'meet', orgId, eventId, rows }                → the Google Meet list: time in class for each student
 *     { action: 'okMark', orgId, eventId, personId, ok }      → the leader keeps (or takes out) a check-in not seen in Meet
 *     { action: 'handMark', orgId, eventId, personId, topicId, present } → a hand tick (H for 5 minutes, then a dot); only Andy/Doreen undo a dot
 *   public, after checking in:
 *     { action: 'word', orgId, eventId, k, token, word }      → the check word and the last word said later in class
 */
const SELF = 'class-qr';
const MAX_PER_CLASS = 400;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ID = /^[A-Za-z0-9_-]{1,120}$/;
type Snap = FirebaseFirestore.DocumentSnapshot;

const hmac = (key: string, value: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(value).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function loadOrg(orgId: string) {
  if (!ID.test(orgId)) throw new HttpsError('not-found', 'This class link is not right.');
  const snap = await db.doc(`organizations/${orgId}`).get();
  const org = snap.data();
  if (!snap.exists || org?.deletedAt) throw new HttpsError('not-found', 'This class link is not right.');
  return { name: String(org!.name ?? ''), tz: String(org!.timeZone || DEFAULT_TIME_ZONE) };
}

async function loadClass(orgId: string, eventId: string) {
  if (!ID.test(eventId)) throw new HttpsError('not-found', 'This class was not found. Please scan the code on the screen again.');
  const ev = await db.doc(`organizations/${orgId}/events/${eventId}`).get();
  if (!ev.exists || ev.get('deletedAt') != null || !ev.get('programId')) throw new HttpsError('not-found', 'This class was not found. Please scan the code on the screen again.');
  const program = await db.doc(`organizations/${orgId}/programs/${ev.get('programId')}`).get();
  if (!program.exists || program.get('deletedAt') != null) throw new HttpsError('not-found', 'This class was not found.');
  return { ev, program };
}

/** Each class has its own secret, kept where only the server can read it. */
async function classKey(orgId: string, eventId: string, create: boolean): Promise<string | null> {
  const ref = db.doc(`classKeys/${orgId}_${eventId}`);
  const snap = await ref.get();
  if (snap.exists) return String(snap.get('key'));
  if (!create) return null;
  const key = randomBytes(24).toString('hex');
  await ref.create({ key, orgId, eventId, createdAt: FieldValue.serverTimestamp() }).catch(() => undefined);
  return String((await ref.get()).get('key'));
}

/** One secret for the progress links. */
async function linkKey(): Promise<string> {
  const ref = db.doc('classKeys/_progress');
  const snap = await ref.get();
  if (snap.exists) return String(snap.get('key'));
  await ref.create({ key: randomBytes(24).toString('hex'), createdAt: FieldValue.serverTimestamp() }).catch(() => undefined);
  return String((await ref.get()).get('key'));
}
const tokenFor = (key: string, enrollmentId: string) => `${enrollmentId}.${hmac(key, `progress|${enrollmentId}`).slice(0, 20)}`;

/** The Meet chat link's code: one for the whole class (it still only works in class hours). */
const isOnlineCode = (key: string, code: string) => same(hmac(key, ONLINE_LINK_INPUT).slice(0, 12), code);
const codeWordOf = (key: string) => codeWordFrom(hmac(key, CODE_WORD_INPUT));
const wordsOf = (key: string) => classWords(hmac(key, CODE_WORD_INPUT), hmac(key, CHECK_WORD_INPUT), hmac(key, END_WORD_INPUT));
/** A student's own key to send the later words, given when they check in. */
const markTokenFor = (key: string, eventId: string, personId: string) => `${personId}.${hmac(key, `mark|${eventId}|${personId}`).slice(0, 20)}`;

function codeGood(key: string, code: string): boolean {
  if (isOnlineCode(key, code)) return true;
  const now = slotNow();
  for (let s = now - QR_SLOTS_GOOD; s <= now + 1; s++) if (same(hmac(key, String(s)).slice(0, 12), code)) return true;
  return false;
}

/** Whether a class can be scanned right now: on its own day, and for a planned class in its hours (2A). */
function openNow(ev: Snap, program: Snap, tz: string): { open: boolean; why: string } {
  const today = localDateKey(new Date(), tz);
  if (ev.get('date') !== today) return { open: false, why: 'This code is for a class on another day.' };
  const plan = (program.get('plan') as PlanEntry[] | undefined) ?? [];
  if (!plannedOn(plan, today)) return { open: true, why: '' };
  const p = zonedParts(new Date(), tz);
  const cfg = { id: program.id, classStart: program.get('classStart'), classEnd: program.get('classEnd') };
  return isWindowOpen(cfg, p.hour * 60 + p.minute)
    ? { open: true, why: '' }
    : { open: false, why: `Check-in for this class is open from ${scanWindow(cfg).label}.` };
}

const topicNames = (program: Snap, ids: string[]) => {
  const topics = (program.get('topics') as Topic[] | undefined) ?? [];
  return ids.map((id) => topics.find((t) => t.id === id)?.name).filter(Boolean).join(', ');
};

async function progressOf(orgId: string, programId: string, personId: string, program: Snap) {
  const base = `organizations/${orgId}`;
  const [sessions, marks, enrolment] = await Promise.all([
    db.collection(`${base}/events`).where('programId', '==', programId).get(),
    db.collection(`${base}/attendance`).where('programId', '==', programId).where('personId', '==', personId).get(),
    db.doc(`${base}/enrollments/${enrollmentIdFor(programId, personId)}`).get(),
  ]);
  const topics = (program.get('topics') as Topic[] | undefined) ?? [];
  const rule = (program.get('completionRule') as CompletionRule | undefined) ?? { type: 'all_topics' };
  const manual = (enrolment.get('manualTopics') as Record<string, string> | undefined) ?? null;
  const c = coverage(topics, rule, sessions.docs.map((d) => ({ id: d.id, ...d.data() }) as SessionLike),
    marks.docs.map((d) => ({ eventId: d.get('eventId'), status: d.get('status'), deletedAt: d.get('deletedAt') })), manual);
  return { c, topics, manual: manual ?? {}, enrolment, sessions: sessions.docs, marks: marks.docs };
}

export const classRegister = onCall({ invoker: 'public', memory: '256MiB', timeoutSeconds: 30, maxInstances: 10 }, async (request) => {
  const d = (request.data ?? {}) as Record<string, unknown>;
  const action = text(d.action, 20);
  const orgId = text(d.orgId, 60);
  const org = await loadOrg(orgId);

  if (action === 'info') {
    const { ev, program } = await loadClass(orgId, text(d.eventId, 120));
    const key = await classKey(orgId, ev.id, false);
    const fresh = !!key && codeGood(key, text(d.k, 20));
    const { open, why } = openNow(ev, program, org.tz);
    return {
      church: org.name, programme: String(program.get('name') ?? ''), date: ev.get('date'),
      topic: topicNames(program, (ev.get('topicIds') as string[] | undefined) ?? []),
      open: open && fresh, why: !fresh ? 'This code has changed. Please scan the code on the screen again.' : why,
      needWord: !!key && isOnlineCode(key, text(d.k, 20)),
    };
  }

  if (action === 'checkin') return checkIn(request, orgId, org, d);
  if (action === 'word') return laterWord(request, orgId, org, d);
  if (action === 'progress') return progressPage(orgId, org, text(d.token, 200));

  // ---- staff ---- (a Viewer reads the names and the class summary; Andy, 2026-12-16)
  const caller = await requireCaller(request, undefined, { viewerOk: action === 'meetNames' || action === 'classSummary' });
  if (!canAccessOrg(caller.profile, orgId)) throw new HttpsError('permission-denied', 'You do not have access to that organization.');

  if (action === 'key') {
    if (!can(caller.profile, 'attendance.write')) throw new HttpsError('permission-denied', 'You do not have permission to take a class.');
    const { ev } = await loadClass(orgId, text(d.eventId, 120));
    return { key: await classKey(orgId, ev.id, true) };
  }

  if (action === 'links') {
    if (!can(caller.profile, 'people.read')) throw new HttpsError('permission-denied', 'You do not have permission to see students.');
    const programId = text(d.programId, 60);
    const key = await linkKey();
    const rows = await db.collection(`organizations/${orgId}/enrollments`).where('programId', '==', programId).get();
    return { links: Object.fromEntries(rows.docs.map((r) => [r.id, tokenFor(key, r.id)])) };
  }

  if (action === 'import') {
    if (!can(caller.profile, 'programs.write')) throw new HttpsError('permission-denied', 'You do not have permission to enrol students.');
    return importStudents(orgId, org.tz, text(d.programId, 60), d.rows, caller.uid);
  }

  if (action === 'markList') {
    if (!can(caller.profile, 'attendance.write') || !can(caller.profile, 'programs.write')) {
      throw new HttpsError('permission-denied', 'You do not have permission to mark this register.');
    }
    return markFromList(orgId, org.tz, text(d.programId, 60), text(d.date, 10), d.rows, caller.uid);
  }

  if (action === 'meetNames') {
    if (!can(caller.profile, 'people.read')) throw new HttpsError('permission-denied', 'You do not have permission to see students.');
    const snap = await db.collection(`organizations/${orgId}/meetNames`).get();
    return { names: Object.fromEntries(snap.docs.map((x) => [String(x.get('name')), String(x.get('personId'))])) };
  }

  if (action === 'meet') {
    if (!can(caller.profile, 'attendance.write') || !can(caller.profile, 'programs.write')) {
      throw new HttpsError('permission-denied', 'You do not have permission to mark this register.');
    }
    return meetList(orgId, org.tz, text(d.eventId, 120), d.rows, caller.uid);
  }

  if (action === 'setTopic') {
    // The topic a class was taught (Andy, 2026-12-01): a class opened under the wrong topic is put right, and every
    // mark at that class moves with it.
    if (!can(caller.profile, 'attendance.write') || !can(caller.profile, 'programs.write')) {
      throw new HttpsError('permission-denied', 'You do not have permission to change this class.');
    }
    const eventId = text(d.eventId, 120), topicId = text(d.topicId, 60);
    if (!ID.test(eventId) || !topicId) throw new HttpsError('invalid-argument', 'That class was not found.');
    const ref = db.doc(`organizations/${orgId}/events/${eventId}`);
    const ev = await ref.get();
    if (!ev.exists || ev.get('deletedAt') != null || !ev.get('programId')) throw new HttpsError('not-found', 'That class was not found.');
    const program = await db.doc(`organizations/${orgId}/programs/${String(ev.get('programId'))}`).get();
    const topics = (program.get('topics') as Topic[] | undefined) ?? [];
    const topic = topics.find((t) => t.id === topicId);
    if (!topic) throw new HttpsError('invalid-argument', 'That topic is not in this programme.');
    const plan = ((program.get('plan') as PlanEntry[] | undefined) ?? []).find((p) => p.date === ev.get('date') && p.topicId === topicId);
    const name = `${String(program.get('name') ?? '')} · ${plan ? `${plan.label.replace(/^Semester (\d) · /, 'Sem $1 ')}: ` : 'Make-up: '}${topic.name}`.slice(0, 120);
    await ref.update({ topicIds: [topicId], name, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid });
    return { ok: true };
  }

  if (action === 'classSummary') {
    // The class summary and each student's transcript (Andy, 2026-12-01, 4A+B 5B 6A): everyone on the register.
    if (!can(caller.profile, 'attendance.write') || !can(caller.profile, 'people.read')) {
      throw new HttpsError('permission-denied', 'You do not have permission to see this register.');
    }
    return classSummary(orgId, org, text(d.eventId, 120));
  }

  if (action === 'handMark') {
    // Correcting the register by hand (Andy, 2026-12-01, 2A 3A): a tick marks that one student present at that one class
    // and shows H for 5 minutes (anyone who marks can take it back), then a green dot. Only Mr Andrew or Doreen turn a
    // green dot back to absent.
    if (!can(caller.profile, 'attendance.write') || !can(caller.profile, 'programs.write')) {
      throw new HttpsError('permission-denied', 'You do not have permission to mark this register.');
    }
    const eventId = text(d.eventId, 120), personId = text(d.personId, 60), topicId = text(d.topicId, 60);
    if (!ID.test(eventId) || !ID.test(personId)) throw new HttpsError('invalid-argument', 'That class was not found.');
    const base = `organizations/${orgId}`;
    const ev = await db.doc(`${base}/events/${eventId}`).get();
    if (!ev.exists || ev.get('deletedAt') != null || !ev.get('programId')) throw new HttpsError('not-found', 'That class was not found.');
    const programId = String(ev.get('programId'));
    const enrolRef = db.doc(`${base}/enrollments/${enrollmentIdFor(programId, personId)}`);
    if (!(await enrolRef.get()).exists) throw new HttpsError('not-found', 'That student is not on this register.');
    const ref = db.doc(`${base}/attendance/${attendanceIdFor(eventId, personId)}`);
    const had = await ref.get();
    const stamp = { updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid };
    if (d.present === true) {
      const fields = { status: 'present', part: false, needsOk: false, deletedAt: null, deletedBy: null, handAt: FieldValue.serverTimestamp(), handBy: caller.uid, ...stamp };
      if (had.exists) await ref.update({ ...fields, checkedInAt: had.get('checkedInAt') ?? FieldValue.serverTimestamp() });
      else await ref.set({ ...registerMark(orgId, ev, programId, personId, 'present', caller.uid), ...fields });
      return { ok: true };
    }
    const handAt = had.exists ? (had.get('handAt') as Timestamp | undefined) : undefined;
    const fresh = !!handAt && Date.now() - handAt.toMillis() < HAND_MINUTES * 60_000;
    if (!fresh && !canKeepAccounts(caller.profile)) throw new HttpsError('permission-denied', 'Only Mr Andrew or Doreen can change a green dot.');
    if (had.exists) await ref.update({ status: 'absent', part: false, needsOk: false, handAt: null, okBy: null, ...stamp });
    if (topicId && canKeepAccounts(caller.profile)) await enrolRef.update({ [`manualTopics.${topicId}`]: FieldValue.delete(), ...stamp });
    return { ok: true };
  }

  if (action === 'okMark') {
    if (!can(caller.profile, 'attendance.write')) throw new HttpsError('permission-denied', 'You do not have permission to mark this register.');
    const eventId = text(d.eventId, 120), personId = text(d.personId, 60);
    if (!ID.test(eventId) || !ID.test(personId)) throw new HttpsError('invalid-argument', 'That mark was not found.');
    const ref = db.doc(`organizations/${orgId}/attendance/${attendanceIdFor(eventId, personId)}`);
    if (!(await ref.get()).exists) throw new HttpsError('not-found', 'That mark was not found.');
    const ok = d.ok === true;
    await ref.update({ status: ok ? 'present' : 'absent', needsOk: false, okBy: ok ? caller.uid : null, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid });
    return { ok: true };
  }
  throw new HttpsError('invalid-argument', 'Unknown action.');
});

async function findByPhone(orgId: string, phone: string): Promise<Snap | null> {
  const people = db.collection(`organizations/${orgId}/people`);
  const [a, b] = await Promise.all([people.where('phone', '==', phone).limit(5).get(), people.where('whatsapp', '==', phone).limit(5).get()]);
  return [...a.docs, ...b.docs].find((x) => x.get('deletedAt') == null) ?? null;
}

function newPerson(orgId: string, fullName: string, phone: string | null, email: string | null, onWhatsApp: boolean, today: string, by: string) {
  const now = FieldValue.serverTimestamp();
  return {
    orgId, fullName, firstName: firstName(fullName), phone, whatsapp: onWhatsApp ? phone : null,
    whatsappConsent: { given: onWhatsApp && !!phone, date: today, recordedBy: by, stoppedAt: null },
    // A class student is not a first-time visitor, so no visitor follow-ups start.
    email, status: 'regular', firstVisitDate: null, gender: null, householdId: null, guardianId: null,
    howHeard: null, invitedBy: null, invitedById: null, serviceAttended: null, customFields: {}, possibleDuplicateIds: [],
    deletedAt: null, deletedBy: null, createdAt: now, createdBy: by, updatedAt: now, updatedBy: by,
  };
}

function newEnrolment(orgId: string, programId: string, personId: string, today: string, by: string, selfAdded: boolean, notes = '') {
  const now = FieldValue.serverTimestamp();
  return {
    orgId, programId, personId, cohortId: null, status: 'active', enrolledDate: today, completedDate: null, completedAuto: false,
    topicsCovered: [], notes, selfAdded, deletedAt: null, deletedBy: null, createdAt: now, createdBy: by, updatedAt: now, updatedBy: by,
  };
}

async function checkIn(request: CallableRequest, orgId: string, org: { tz: string }, d: Record<string, unknown>) {
  if (text(d.website, 200)) return { ok: true, firstName: '' };
  const { ev, program } = await loadClass(orgId, text(d.eventId, 120));
  const key = await classKey(orgId, ev.id, false);
  if (!key || !codeGood(key, text(d.k, 20))) throw new HttpsError('failed-precondition', 'This code has changed. Please scan the code on the screen again.');
  const { open, why } = openNow(ev, program, org.tz);
  if (!open) throw new HttpsError('failed-precondition', why);
  const phone = normalizePhone(text(d.phone, 30));
  if (!phone) throw new HttpsError('invalid-argument', 'Please type your phone number, for example 0712 345 678.');
  const needWord = isOnlineCode(key, text(d.k, 20));

  const today = localDateKey(new Date(), org.tz);
  const programId = String(ev.get('programId'));
  // A spam guard per class and per phone or network.
  const sender = createHash('sha256').update(`${ev.id}|${request.rawRequest?.ip ?? ''}`).digest('hex').slice(0, 24);
  const countRef = db.doc(`organizations/${orgId}/welcomeDays/class_${ev.id}`);
  const senderRef = db.doc(`organizations/${orgId}/welcomeDays/class_${ev.id}_${sender}`);
  await db.runTransaction(async (tx) => {
    const [all, from] = await Promise.all([tx.get(countRef), tx.get(senderRef)]);
    if ((all.get('count') ?? 0) >= MAX_PER_CLASS || (from.get('count') ?? 0) >= 12) {
      throw new HttpsError('resource-exhausted', 'Too many check-ins from this phone. Please ask the class leader to mark you.');
    }
    tx.set(countRef, { count: FieldValue.increment(1), date: today }, { merge: true });
    tx.set(senderRef, { count: FieldValue.increment(1), date: today }, { merge: true });
  });
  // Counted above, so guessing the word is limited too.
  if (needWord && !sameWord(text(d.word, 30), codeWordOf(key))) {
    throw new HttpsError('permission-denied', 'That code word is not right. Listen for the code word the leader says in class.');
  }

  const person = await findByPhone(orgId, phone);
  // One phone marks one person per class (Andy, 2026-11-24, 1A), and a few people at most from one internet connection.
  // Claimed only once the check-in goes through, so a mistyped number does not lock the phone.
  const claim = (who: string) => claimPhone(orgId, ev, text(d.device, 80), sender, phone, who);
  const batch = db.batch();
  let added = false;
  if (!person) {
    // Someone new (3A): they type their name and are added and enrolled; the leader sees them on "Check these".
    const fullName = tidyName(text(d.name, 120));
    if (fullName.length < 2 || !/[a-z]/i.test(fullName)) return { needName: true };
    await claim(fullName);
    const ref = db.collection(`organizations/${orgId}/people`).doc();
    batch.set(ref, newPerson(orgId, fullName, phone, null, true, today, SELF));
    batch.set(db.doc(`organizations/${orgId}/enrollments/${enrollmentIdFor(programId, ref.id)}`), newEnrolment(orgId, programId, ref.id, today, SELF, true));
    batch.set(db.doc(`organizations/${orgId}/attendance/${attendanceIdFor(ev.id, ref.id)}`), mark(orgId, ev, ref.id, needWord));
    await batch.commit();
    return finish(orgId, programId, ref.id, fullName, program, ev, false, true, needWord ? key : null, org.tz);
  }

  const personId = person.id;
  await claim(String(person.get('fullName') ?? ''));
  const enrolRef = db.doc(`organizations/${orgId}/enrollments/${enrollmentIdFor(programId, personId)}`);
  const enrolment = await enrolRef.get();
  if (!enrolment.exists) {
    batch.set(enrolRef, newEnrolment(orgId, programId, personId, today, SELF, true));
    added = true;
  } else if (enrolment.get('deletedAt') != null || enrolment.get('status') === 'dropped') {
    batch.update(enrolRef, { status: 'active', deletedAt: null, deletedBy: null, selfAdded: true, updatedAt: FieldValue.serverTimestamp(), updatedBy: SELF });
    added = true;
  }
  const markRef = db.doc(`organizations/${orgId}/attendance/${attendanceIdFor(ev.id, personId)}`);
  const had = await markRef.get();
  const already = had.exists && had.get('deletedAt') == null && attended(had.get('status'));
  if (!already) {
    if (had.exists) batch.update(markRef, { status: 'present', method: 'self', online: needWord, deletedAt: null, deletedBy: null, updatedAt: FieldValue.serverTimestamp(), updatedBy: SELF });
    else batch.set(markRef, mark(orgId, ev, personId, needWord));
  }
  await batch.commit();
  return finish(orgId, programId, personId, String(person.get('fullName') ?? ''), program, ev, already, added, needWord ? key : null, org.tz);
}

const MAX_PEOPLE_PER_NETWORK = 3;

/** Refuses a phone (or a network) that has already marked someone else in this class, and notes the try for the leader. */
async function claimPhone(orgId: string, ev: Snap, device: string, sender: string, phone: string, who: string) {
  const base = `organizations/${orgId}/welcomeDays/class_${ev.id}`;
  const deviceRef = device ? db.doc(`${base}_d_${createHash('sha256').update(device).digest('hex').slice(0, 24)}`) : null;
  const netRef = db.doc(`${base}_${sender}_people`);
  const refused = await db.runTransaction(async (tx) => {
    const [dev, net] = await Promise.all([deviceRef ? tx.get(deviceRef) : Promise.resolve(null), tx.get(netRef)]);
    const owner = dev?.exists ? String(dev.get('phone')) : '';
    if (owner && owner !== phone) return { by: String(dev!.get('who') || 'someone else'), kind: 'phone' as const };
    const phones = (net.get('phones') as string[] | undefined) ?? [];
    if (!phones.includes(phone) && phones.length >= MAX_PEOPLE_PER_NETWORK) return { by: '', kind: 'network' as const };
    if (deviceRef && !owner) tx.set(deviceRef, { phone, who: who.slice(0, 80), at: FieldValue.serverTimestamp() });
    if (!phones.includes(phone)) tx.set(netRef, { phones: FieldValue.arrayUnion(phone) }, { merge: true });
    return null;
  });
  if (!refused) return;
  const name = who || phone;
  await ev.ref.update({
    checkFlags: FieldValue.arrayUnion({
      at: new Date().toISOString(),
      text: refused.kind === 'phone' ? `The phone that marked ${refused.by} tried to mark ${name} too.` : `${name}: refused, more than ${MAX_PEOPLE_PER_NETWORK} people tried from one internet connection.`,
    }),
  }).catch(() => undefined);
  throw new HttpsError('permission-denied', refused.kind === 'phone'
    ? `This phone has already marked ${firstName(refused.by) || 'someone'} for this class. Each person checks in on their own phone.`
    : 'Too many people have checked in from this internet connection. Each person checks in on their own phone and data, or the class leader marks you.');
}

/** The check word and the last word, typed on the student's page after checking in (2A). */
async function laterWord(request: CallableRequest, orgId: string, org: { tz: string }, d: Record<string, unknown>) {
  const { ev, program } = await loadClass(orgId, text(d.eventId, 120));
  const key = await classKey(orgId, ev.id, false);
  if (!key || !isOnlineCode(key, text(d.k, 20))) throw new HttpsError('failed-precondition', 'Please open the check-in link from the Meet chat again.');
  const [personId, sig] = text(d.token, 80).split('.');
  if (!personId || !sig || !ID.test(personId) || !same(markTokenFor(key, ev.id, personId), `${personId}.${sig}`)) {
    throw new HttpsError('permission-denied', 'Please check in first.');
  }
  // Guessing is limited like check-ins.
  const sender = createHash('sha256').update(`${ev.id}|${request.rawRequest?.ip ?? ''}`).digest('hex').slice(0, 24);
  const triesRef = db.doc(`organizations/${orgId}/welcomeDays/class_${ev.id}_${sender}_words`);
  const tries = await triesRef.get();
  if ((tries.get('count') ?? 0) >= 20) throw new HttpsError('resource-exhausted', 'Too many tries. Please ask the class leader.');
  await triesRef.set({ count: FieldValue.increment(1) }, { merge: true });

  const today = localDateKey(new Date(), org.tz);
  if (ev.get('date') !== today) throw new HttpsError('failed-precondition', 'This class is over.');
  // The leader says the later words whenever they like (Andy, 2026-12-01): any time on the class day.
  const words = wordsOf(key);
  const typed = text(d.word, 30);
  const kind = LATER_WORDS.find((w) => sameWord(typed, words[w]));
  if (!kind) {
    if (sameWord(typed, words.start)) throw new HttpsError('invalid-argument', 'That is the first word. Wait for the next word the leader says.');
    throw new HttpsError('invalid-argument', 'That word is not right. Listen for the word the leader says.');
  }
  const markRef = db.doc(`organizations/${orgId}/attendance/${attendanceIdFor(ev.id, personId)}`);
  if (!(await markRef.get()).exists) throw new HttpsError('permission-denied', 'Please check in first.');
  await markRef.update({ [`words.${kind}`]: FieldValue.serverTimestamp() });
  const got = ((await markRef.get()).get('words') as Record<string, unknown> | undefined) ?? {};
  return { ok: true, kind, got: LATER_WORDS.filter((w) => got[w]) };
}

/** Each Meet name to its student, remembered for the next class (4A). */
const meetKey = (name: string) => nameWords(name).join('_').slice(0, 120) || createHash('sha256').update(name).digest('hex').slice(0, 24);

interface MeetRow { name: string; personId: string; newName: boolean; skip: boolean; minutes: number; join: number | null; leave: number | null; percent: number | null; rejoins: number | null }

/**
 * The Google Meet list after class (Andy, 2026-11-24, 3A 4A 5A): the leader has matched each Meet name to a student
 * on the screen. A student's time in class is their Meet time; on two devices (phone and laptop) the longer one
 * counts. 75% of the class or more marks them present; less is "Part" and the topic stays open for a make-up.
 * Someone who checked in but is not on the Meet list is not counted until the leader says OK.
 */
async function meetList(orgId: string, tz: string, eventId: string, raw: unknown, uid: string) {
  if (!ID.test(eventId)) throw new HttpsError('invalid-argument', 'Please choose the class.');
  const base = `organizations/${orgId}`;
  const ev = await db.doc(`${base}/events/${eventId}`).get();
  if (!ev.exists || ev.get('deletedAt') != null || !ev.get('programId')) throw new HttpsError('not-found', 'That class was not found.');
  const programId = String(ev.get('programId'));
  const program = await db.doc(`${base}/programs/${programId}`).get();
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpsError('invalid-argument', 'The list is empty.');
  if (raw.length > 400) throw new HttpsError('invalid-argument', 'The list is too long.');
  const { start, end } = classMinutes({ id: program.id, classStart: program.get('classStart'), classEnd: program.get('classEnd') });
  const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : null);
  const rows: MeetRow[] = raw.map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    return {
      name: tidyName(text(o.name, 120)), personId: text(o.personId, 60), newName: o.newName === true, skip: o.skip === true,
      minutes: num(o.minutes, 0, end - start) ?? 0, join: num(o.join, 0, 1440), leave: num(o.leave, 0, 1440),
      percent: num(o.percent, 0, 100), rejoins: num(o.rejoins, 0, 99),
    };
  }).filter((r) => r.name.length >= 2);

  const today = localDateKey(new Date(), tz);
  const people = db.collection(`${base}/people`);
  const earlier = (await db.collection(`${base}/events`).where('programId', '==', programId).get()).docs
    .filter((e) => e.get('deletedAt') == null && String(e.get('date')) < String(ev.get('date')));
  // One student can be on the list under two names (phone and laptop): their best one counts.
  const best = new Map<string, { minutes: number; join: number | null; leave: number | null; names: string[]; percent: number | null; rejoins: number | null }>();
  const result = { present: 0, part: 0, added: 0, waiting: 0, names: 0 };

  for (const r of rows) {
    let personId = r.personId;
    if (personId && !ID.test(personId)) continue;
    if (r.skip) {
      // Not a student (the leader, a guest): remembered so it is not asked again.
      await db.doc(`${base}/meetNames/${meetKey(r.name)}`).set({ name: r.name, personId: 'skip', updatedAt: FieldValue.serverTimestamp(), updatedBy: uid });
      continue;
    }
    if (!personId && r.newName) {
      const fullName = r.name;
      const same = (await people.where('fullName', '==', fullName).limit(3).get()).docs.find((x) => x.get('deletedAt') == null);
      if (same) personId = same.id;
      else {
        const ref = people.doc();
        await ref.set(newPerson(orgId, fullName, null, null, false, today, uid));
        personId = ref.id;
      }
    }
    if (!personId) continue;
    // Remember the Meet name (4A).
    await db.doc(`${base}/meetNames/${meetKey(r.name)}`).set({ name: r.name, personId, updatedAt: FieldValue.serverTimestamp(), updatedBy: uid });
    result.names++;
    const b = best.get(personId);
    if (!b) best.set(personId, { minutes: r.minutes, join: r.join, leave: r.leave, names: [r.name], percent: r.percent, rejoins: r.rejoins });
    else {
      b.percent = b.percent == null ? r.percent : r.percent == null ? b.percent : Math.max(b.percent, r.percent);
      b.rejoins = b.rejoins == null ? r.rejoins : r.rejoins == null ? b.rejoins : b.rejoins + r.rejoins;
      b.minutes = Math.min(end - start, Math.max(b.minutes, r.minutes));
      b.join = b.join == null ? r.join : r.join == null ? b.join : Math.min(b.join, r.join);
      b.leave = b.leave == null ? r.leave : r.leave == null ? b.leave : Math.max(b.leave, r.leave);
      b.names.push(r.name);
    }
  }

  const stamp = { updatedAt: FieldValue.serverTimestamp(), updatedBy: uid };
  for (const [personId, b] of best) {
    const batch = db.batch();
    // The list's own percent when it has one (Andy, 2026-12-01, 1A: out of how long the Meet ran).
    const percent = b.percent ?? meetPercent(b.minutes, start, end);
    const pass = percent >= MEET_PASS_PERCENT;
    const meet = { minutes: b.minutes, percent, join: b.join, leave: b.leave, rejoins: b.rejoins, names: b.names.slice(0, 5) };
    const enrolRef = db.doc(`${base}/enrollments/${enrollmentIdFor(programId, personId)}`);
    const enrolment = await enrolRef.get();
    if (!enrolment.exists) {
      batch.set(enrolRef, newEnrolment(orgId, programId, personId, today, uid, false, 'Added from the Google Meet list'));
      for (const e of earlier) {
        const ref = db.doc(`${base}/attendance/${attendanceIdFor(e.id, personId)}`);
        if (!(await ref.get()).exists) batch.set(ref, registerMark(orgId, e, programId, personId, 'absent', uid));
      }
      result.added++;
    } else if (enrolment.get('deletedAt') != null || enrolment.get('status') === 'dropped') {
      batch.update(enrolRef, { status: 'active', deletedAt: null, deletedBy: null, ...stamp });
    }
    const markRef = db.doc(`${base}/attendance/${attendanceIdFor(ev.id, personId)}`);
    const had = await markRef.get();
    const fields = { status: pass ? 'present' : 'absent', part: !pass, meet, needsOk: false, deletedAt: null, deletedBy: null, ...stamp };
    if (had.exists) batch.update(markRef, fields);
    else batch.set(markRef, { ...registerMark(orgId, ev, programId, personId, pass ? 'present' : 'absent', uid), ...fields });
    if (pass) result.present++; else result.part++;
    await batch.commit();
  }

  // Checked in but never seen in Meet (5A): not counted until the leader says OK.
  const marks = await db.collection(`${base}/attendance`).where('eventId', '==', ev.id).get();
  for (const m of marks.docs) {
    if (best.has(String(m.get('personId'))) || m.get('deletedAt') != null || !attended(m.get('status')) || m.get('okBy')) continue;
    await m.ref.update({ status: 'absent', needsOk: true, meet: null, ...stamp });
    result.waiting++;
  }
  await ev.ref.update({ meetList: { at: FieldValue.serverTimestamp(), by: uid, names: rows.length, classMinutes: end - start } });
  return result;
}

function registerMark(orgId: string, e: Snap, programId: string, personId: string, status: 'present' | 'absent', uid: string) {
  const now = FieldValue.serverTimestamp();
  return {
    orgId, eventId: e.id, personId, date: e.get('date'), programId, status, method: 'register',
    checkedInAt: status === 'present' ? now : null, deletedAt: null, deletedBy: null, createdAt: now, createdBy: uid, updatedAt: now, updatedBy: uid,
  };
}

function mark(orgId: string, ev: Snap, personId: string, online = false) {
  const now = FieldValue.serverTimestamp();
  return {
    orgId, eventId: ev.id, personId, date: ev.get('date'), programId: ev.get('programId'), status: 'present', method: 'self', online,
    checkedInAt: now, deletedAt: null, deletedBy: null, createdAt: now, createdBy: SELF, updatedAt: now, updatedBy: SELF,
  };
}

async function finish(orgId: string, programId: string, personId: string, fullName: string, program: Snap, ev: Snap, already: boolean, added: boolean, classSecret: string | null = null, tz = DEFAULT_TIME_ZONE) {
  const { c } = await progressOf(orgId, programId, personId, program);
  const key = await linkKey();
  // Only the first code word now (Andy, 2026-12-01, 4A): the Google Meet list shows who stayed.
  void classSecret; void tz;
  const later = null;
  return {
    later,
    ok: true, already, added, firstName: firstName(fullName), topic: topicNames(program, (ev.get('topicIds') as string[] | undefined) ?? []),
    done: c.count, total: c.total, percent: percentOf(c.count, c.total), token: tokenFor(key, enrollmentIdFor(programId, personId)),
  };
}

async function progressPage(orgId: string, org: { name: string; tz: string }, token: string) {
  const [enrollmentId, sig] = token.split('.');
  if (!enrollmentId || !sig || !ID.test(enrollmentId)) throw new HttpsError('not-found', 'This progress link is not right.');
  const key = await linkKey();
  if (!same(tokenFor(key, enrollmentId), token)) throw new HttpsError('not-found', 'This progress link is not right.');
  const e = await db.doc(`organizations/${orgId}/enrollments/${enrollmentId}`).get();
  if (!e.exists || e.get('deletedAt') != null) throw new HttpsError('not-found', 'This progress link is no longer in use.');
  const programId = String(e.get('programId')), personId = String(e.get('personId'));
  const [program, person] = await Promise.all([
    db.doc(`organizations/${orgId}/programs/${programId}`).get(),
    db.doc(`organizations/${orgId}/people/${personId}`).get(),
  ]);
  if (!program.exists || !person.exists) throw new HttpsError('not-found', 'This progress link is no longer in use.');
  const { c, topics, manual, sessions, marks } = await progressOf(orgId, programId, personId, program);
  // Time in class from the Google Meet list (6A): "8:04pm to 8:58pm · 90%", or "Part" under 75%.
  const timeFor = (topicId: string) => {
    const ids = new Set(sessions.filter((e) => ((e.get('topicIds') as string[] | undefined) ?? []).includes(topicId)).map((e) => e.id));
    const m = marks.filter((x) => ids.has(String(x.get('eventId'))) && x.get('meet') && x.get('deletedAt') == null)
      .sort((a, b) => Number(b.get('meet.percent') ?? 0) - Number(a.get('meet.percent') ?? 0))[0];
    if (!m) return null;
    const meet = m.get('meet') as { percent: number; join: number | null; leave: number | null };
    return { percent: meet.percent, part: !!m.get('part'), from: meet.join != null ? minutesLabel(meet.join) : '', to: meet.leave != null ? minutesLabel(meet.leave) : '' };
  };
  // Every class so far, newest first, with the Google Meet details (Andy, 2026-12-01, 1A 2A 3A).
  const classes = classRecords(org.tz, topics, sessions, marks, c);
  const plan = (program.get('plan') as PlanEntry[] | undefined) ?? [];
  const today = localDateKey(new Date(), org.tz);
  const next = nextPlanned(plan, today);
  return {
    classes,
    church: org.name, programme: String(program.get('name') ?? ''), firstName: firstName(String(person.get('fullName') ?? '')), name: String(person.get('fullName') ?? ''),
    done: c.count, total: c.total, percent: percentOf(c.count, c.total), graduated: e.get('status') === 'completed' || c.complete,
    classTime: String(program.get('classStart') ?? ''),
    next: next ? { date: next.date, topic: topics.find((t) => t.id === next.topicId)?.name ?? '' } : null,
    topics: topics.map((t) => {
      const p = plan.find((x) => x.topicId === t.id);
      return { name: t.name, label: p?.label ?? '', planned: p?.date ?? null, done: c.covered.get(t.id) ?? null, byHand: !!manual[t.id], time: timeFor(t.id) };
    }),
  };
}

/** One class: its details, and every student's transcript with that class in it (Andy, 2026-12-01). */
async function classSummary(orgId: string, org: { name: string; tz: string }, eventId: string) {
  if (!ID.test(eventId)) throw new HttpsError('invalid-argument', 'That class was not found.');
  const base = `organizations/${orgId}`;
  const ev = await db.doc(`${base}/events/${eventId}`).get();
  if (!ev.exists || ev.get('deletedAt') != null || !ev.get('programId')) throw new HttpsError('not-found', 'That class was not found.');
  const programId = String(ev.get('programId'));
  const program = await db.doc(`${base}/programs/${programId}`).get();
  if (!program.exists) throw new HttpsError('not-found', 'That programme was not found.');
  const [enrolments, sessions, marks] = await Promise.all([
    db.collection(`${base}/enrollments`).where('programId', '==', programId).get(),
    db.collection(`${base}/events`).where('programId', '==', programId).get(),
    db.collection(`${base}/attendance`).where('programId', '==', programId).get(),
  ]);
  const topics = (program.get('topics') as Topic[] | undefined) ?? [];
  const rule = (program.get('completionRule') as CompletionRule | undefined) ?? { type: 'all_topics' };
  const live = enrolments.docs.filter((e) => e.get('deletedAt') == null && e.get('status') !== 'dropped');
  const people = await Promise.all(live.map((e) => db.doc(`${base}/people/${String(e.get('personId'))}`).get()));
  const sessionDocs = sessions.docs.filter((e) => e.get('deletedAt') == null);
  const sessionLike = sessionDocs.map((d) => ({ id: d.id, ...d.data() }) as SessionLike);
  const key = await linkKey();
  const students = live.map((e, i) => {
    const person = people[i]!;
    if (!person.exists || person.get('deletedAt') != null) return null;
    const personId = String(e.get('personId'));
    const mine = marks.docs.filter((m) => m.get('personId') === personId);
    const manual = (e.get('manualTopics') as Record<string, string> | undefined) ?? null;
    const c = coverage(topics, rule, sessionLike, mine.map((d) => ({ eventId: d.get('eventId'), status: d.get('status'), deletedAt: d.get('deletedAt') })), manual);
    const classes = classRecords(org.tz, topics, sessionDocs, mine, c);
    const name = String(person.get('fullName') ?? '');
    return {
      personId, phone: String(person.get('whatsapp') || person.get('phone') || ''), stopped: !!person.get('whatsappConsent.stoppedAt'),
      link: progressPath(orgId, tokenFor(key, e.id)),
      transcript: {
        church: org.name, programme: String(program.get('name') ?? ''), name, done: c.count, total: c.total, percent: percentOf(c.count, c.total), classes,
        topics: topics.map((t) => ({ name: t.name, done: c.covered.get(t.id) ?? null })),
      },
    };
  }).filter((x): x is NonNullable<typeof x> => x !== null).sort((a, b) => a.transcript.name.localeCompare(b.transcript.name));
  const ids = (ev.get('topicIds') as string[] | undefined) ?? [];
  return {
    eventId, date: String(ev.get('date')), topic: ids.map((id) => topics.find((t) => t.id === id)?.name).filter(Boolean).join(', '),
    classTime: `${minutesLabel(classMinutes({ id: program.id, classStart: program.get('classStart'), classEnd: program.get('classEnd') }).start)} to ${minutesLabel(classMinutes({ id: program.id, classStart: program.get('classStart'), classEnd: program.get('classEnd') }).end)}`,
    students,
  };
}

/** A student's record at each class up to today, newest first (Andy, 2026-12-01). */
function classRecords(tz: string, topics: Topic[], sessions: Snap[], marks: Snap[], c: { covered: Map<string, string>; total: number }): ClassRecord[] {
  const today = localDateKey(new Date(), tz);
  const covered = [...c.covered.values()];
  return sessions
    .filter((e) => e.get('deletedAt') == null && String(e.get('date') ?? '') <= today)
    .map((e) => {
      const date = String(e.get('date'));
      const m = marks.find((x) => x.get('eventId') === e.id && x.get('deletedAt') == null);
      const meet = (m?.get('meet') ?? null) as { minutes?: number; percent: number; join: number | null; leave: number | null; rejoins?: number | null } | null;
      const present = !!m && attended(m.get('status'));
      const hand = present && !!m!.get('handAt');
      const result: ClassRecord['result'] = present ? (hand ? 'hand' : 'present') : m?.get('needsOk') ? 'wait' : m?.get('part') ? 'part' : 'absent';
      const at = m?.get('checkedInAt') as Timestamp | null | undefined;
      const words = (m?.get('words') ?? {}) as Record<string, unknown>;
      const ids = (e.get('topicIds') as string[] | undefined) ?? [];
      return {
        eventId: e.id, date, topic: ids.map((id) => topics.find((t) => t.id === id)?.name).filter(Boolean).join(', ') || String(e.get('name') ?? ''),
        result, checkIn: at && m?.get('method') === 'self' ? timeLabelIn(at.toDate(), tz) : '',
        words: m?.get('online') ? { start: true, check: !!words.check, end: !!words.end } : null,
        from: meet?.join != null ? minutesLabel(meet.join) : '', to: meet?.leave != null ? minutesLabel(meet.leave) : '',
        minutes: meet?.minutes ?? null, percent: meet?.percent ?? null, rejoins: meet?.rejoins ?? null,
        late: !!meet && meet.percent < MEET_PASS_PERCENT,
        course: percentOf(covered.filter((d) => d <= date).length, c.total),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

const timeLabelIn = (d: Date, tz: string) => { const p = zonedParts(d, tz); return minutesLabel(p.hour * 60 + p.minute); };

interface ImportRow { name: string; phone: string; email: string; whatsapp: boolean; note: string }

async function importStudents(orgId: string, tz: string, programId: string, raw: unknown, uid: string) {
  const program = await db.doc(`organizations/${orgId}/programs/${programId}`).get();
  if (!program.exists || program.get('deletedAt') != null) throw new HttpsError('not-found', 'That programme was not found.');
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpsError('invalid-argument', 'The list is empty.');
  if (raw.length > 400) throw new HttpsError('invalid-argument', 'Please add at most 400 students at a time.');
  const rows: ImportRow[] = raw.map((r) => {
    const o = (r ?? {}) as Record<string, unknown>;
    return { name: tidyName(text(o.name, 120)), phone: text(o.phone, 30), email: text(o.email, 160).toLowerCase(), whatsapp: o.whatsapp !== false, note: text(o.note, 500) };
  });
  const today = localDateKey(new Date(), tz);
  const by = uid;
  const result = { added: 0, enrolled: 0, already: 0, problems: [] as string[] };
  const people = db.collection(`organizations/${orgId}/people`);
  for (const r of rows) {
    if (r.name.length < 2) { if (r.phone || r.email) result.problems.push(`A row with no name (${r.phone || r.email}) was left out.`); continue; }
    const phone = normalizePhone(r.phone);
    if (r.phone && !phone) result.problems.push(`${r.name}: the phone number "${r.phone}" is not right, so they were added without it. Please fix it on their page.`);
    let person = phone ? await findByPhone(orgId, phone) : null;
    if (!person && r.email) person = (await people.where('email', '==', r.email).limit(3).get()).docs.find((x) => x.get('deletedAt') == null) ?? null;
    if (!person) {
      const sameName = (await people.where('fullName', '==', r.name).limit(3).get()).docs.find((x) => x.get('deletedAt') == null);
      if (sameName && !sameName.get('phone')) person = sameName;
    }
    const batch = db.batch();
    let personId: string;
    if (person) {
      personId = person.id;
      if (!person.get('email') && r.email) batch.update(person.ref, { email: r.email, updatedAt: FieldValue.serverTimestamp(), updatedBy: by });
    } else {
      const ref = people.doc();
      personId = ref.id;
      batch.set(ref, newPerson(orgId, r.name, phone, r.email || null, r.whatsapp, today, by));
      result.added++;
    }
    const enrolRef = db.doc(`organizations/${orgId}/enrollments/${enrollmentIdFor(programId, personId)}`);
    const e = await enrolRef.get();
    if (!e.exists) {
      batch.set(enrolRef, newEnrolment(orgId, programId, personId, today, by, false, r.note));
      result.enrolled++;
    } else if (e.get('deletedAt') != null || e.get('status') === 'dropped') {
      batch.update(enrolRef, { status: 'active', deletedAt: null, deletedBy: null, updatedAt: FieldValue.serverTimestamp(), updatedBy: by });
      result.enrolled++;
    } else {
      result.already++;
    }
    await batch.commit();
  }
  return result;
}

/**
 * Marks a class from a list of names (Andy, 2026-11-23, 5A). The leader has already matched each name on the
 * screen: a student on the register is marked present; a new name is added to People and the programme, marked
 * present, and marked absent for the classes before it. Opens the class if nobody did on the night.
 */
async function markFromList(orgId: string, tz: string, programId: string, date: string, raw: unknown, uid: string) {
  if (!ID.test(programId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpsError('invalid-argument', 'Please choose the class.');
  const base = `organizations/${orgId}`;
  const program = await db.doc(`${base}/programs/${programId}`).get();
  if (!program.exists || program.get('deletedAt') != null) throw new HttpsError('not-found', 'That programme was not found.');
  if (date > localDateKey(new Date(), tz)) throw new HttpsError('invalid-argument', 'That class has not happened yet.');
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpsError('invalid-argument', 'The list is empty.');
  if (raw.length > 300) throw new HttpsError('invalid-argument', 'Please mark at most 300 names at a time.');

  const evRef = db.doc(`${base}/events/${programSessionIdFor(date, programId, null)}`);
  let ev = await evRef.get();
  if (!ev.exists || ev.get('deletedAt') != null) {
    const plan = ((program.get('plan') as PlanEntry[] | undefined) ?? []).find((p) => p.date === date);
    if (!plan) throw new HttpsError('failed-precondition', 'There is no class on that day. Please choose a class date.');
    const topics = (program.get('topics') as Topic[] | undefined) ?? [];
    const label = plan.label.replace(/^Semester (\d) · /, 'Sem $1 ');
    const now = FieldValue.serverTimestamp();
    await evRef.set({
      orgId, date, type: 'class', name: `${program.get('name')} · ${label}: ${topics.find((t) => t.id === plan.topicId)?.name ?? ''}`.slice(0, 120),
      activity: String(program.get('name') ?? ''), programId, cohortId: null, topicIds: [plan.topicId], mentor: null, mentorId: null,
      headcounts: {}, notes: '', deletedAt: null, deletedBy: null, createdAt: now, createdBy: uid, updatedAt: now, updatedBy: uid,
    });
    ev = await evRef.get();
  }
  const earlier = (await db.collection(`${base}/events`).where('programId', '==', programId).get()).docs
    .filter((e) => e.get('deletedAt') == null && String(e.get('date')) < date);

  const today = localDateKey(new Date(), tz);
  const result = { present: 0, already: 0, added: 0, absent: 0, problems: [] as string[] };
  const done = new Set<string>();
  const people = db.collection(`${base}/people`);
  const stamp = () => ({ updatedAt: FieldValue.serverTimestamp(), updatedBy: uid });
  const markOf = (e: Snap, personId: string, status: 'present' | 'absent') => {
    const now = FieldValue.serverTimestamp();
    return {
      orgId, eventId: e.id, personId, date: e.get('date'), programId, status, method: 'register',
      checkedInAt: status === 'present' ? now : null, deletedAt: null, deletedBy: null, createdAt: now, createdBy: uid, updatedAt: now, updatedBy: uid,
    };
  };

  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>;
    const batch = db.batch();
    let personId = text(o.personId, 60);
    let isNew = false;
    if (personId) {
      if (!ID.test(personId)) continue;
      const p = await people.doc(personId).get();
      if (!p.exists || p.get('deletedAt') != null) { result.problems.push('One student on the list is no longer in People, so they were left out.'); continue; }
    } else {
      const fullName = tidyName(text(o.name, 120));
      if (fullName.length < 2 || !/[a-z]/i.test(fullName)) continue;
      const same = (await people.where('fullName', '==', fullName).limit(3).get()).docs.find((x) => x.get('deletedAt') == null);
      if (same) personId = same.id;
      else {
        const ref = people.doc();
        personId = ref.id;
        batch.set(ref, newPerson(orgId, fullName, null, null, false, today, uid));
        isNew = true;
      }
    }
    if (done.has(personId)) continue;
    done.add(personId);

    const enrolRef = db.doc(`${base}/enrollments/${enrollmentIdFor(programId, personId)}`);
    const enrolment = isNew ? null : await enrolRef.get();
    const joining = !enrolment?.exists;
    if (joining) batch.set(enrolRef, newEnrolment(orgId, programId, personId, today, uid, false, 'Added from a class list'));
    else if (enrolment!.get('deletedAt') != null || enrolment!.get('status') === 'dropped') {
      batch.update(enrolRef, { status: 'active', deletedAt: null, deletedBy: null, ...stamp() });
    }

    const markRef = db.doc(`${base}/attendance/${attendanceIdFor(ev.id, personId)}`);
    const had = isNew ? null : await markRef.get();
    if (had?.exists && had.get('deletedAt') == null && attended(had.get('status'))) result.already++;
    else {
      if (had?.exists) batch.update(markRef, { status: 'present', method: 'register', deletedAt: null, deletedBy: null, ...stamp() });
      else batch.set(markRef, markOf(ev, personId, 'present'));
      result.present++;
    }

    // Someone new to the register missed the classes before this one (Andy: absent for the first class).
    if (joining) {
      for (const e of earlier) {
        const ref = db.doc(`${base}/attendance/${attendanceIdFor(e.id, personId)}`);
        if (!isNew && (await ref.get()).exists) continue;
        batch.set(ref, markOf(e, personId, 'absent'));
        result.absent++;
      }
      result.added++;
    }
    await batch.commit();
  }
  return result;
}
