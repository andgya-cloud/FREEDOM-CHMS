import { randomBytes } from 'node:crypto';
import { logger } from 'firebase-functions';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { db, FieldValue, requireCaller, writeAudit } from './common.js';
import { CHURCH_EMAIL_APP_PASSWORD, circleMailer, keepTestMail, appUrl, EMAIL } from './circleKit.js';
import { contactEmail } from './pettyContacts.js';
import { can, canAccessOrg } from './shared/permissions.js';
import { cleanCount, eventIdFor, isOtherServiceName, isSundayService, type Headcounts } from './shared/attendance.js';
import { addDays, occurrences, type CalendarEvent } from './shared/calendar.js';
import { localDateKey, DEFAULT_TIME_ZONE } from './shared/datetime.js';
import { poweredByHtml } from './shared/poweredBy.js';
import { circleReader, ssEditor, SS_TEACHER_ROLE_ID } from './shared/circles.js';
import { SS_DRIVE_FOLDER } from './shared/ssTimetable.js';
import { classesTotal, classHeadcounts, cleanClasses, DEFAULT_SS_CLASSES, isTeensClass, type ClassCounts, type SsClass } from './shared/sundaySchool.js';
import {
  allFinished, blockMessage, cleanPerson, clockTime, COUNTER_INFO, COUNTER_JOBS, counterServices, countLines, isCounterJob,
  keyInBlock, keyInDay, keyInJobsAt, LINK_OWNER, LOCK_MS,
  type CountEntry, type CounterJob, type CounterJobDoc, type ServiceCountDoc,
} from './shared/counters.js';

/**
 * Phone counters (Andy, 2026-11-23, 1A-10A). One person per Sunday number, each with their own link and no
 * password (1A). Everything goes through here: the leaders set who counts what, and the counters' + taps and typed
 * numbers land in the day's service record, so the Sunday page shows them live. A counter can only change today's
 * numbers (8A); after the day only a leader can, on the Sunday page. When every counter has pressed Finished,
 * Andy gets one email with the totals (10A).
 */
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const ORG = /^[A-Za-z0-9_-]{1,60}$/;
const by = (job: CounterJob) => `counter:${job}`;

const jobsCol = (orgId: string) => db.collection(`organizations/${orgId}/counterJobs`);
const countRef = (orgId: string, eventId: string) => db.doc(`organizations/${orgId}/serviceCounts/${eventId}`);
const eventRef = (orgId: string, eventId: string) => db.doc(`organizations/${orgId}/events/${eventId}`);
const ssSettingsRef = (orgId: string) => db.doc(`organizations/${orgId}/sundaySchool/settings`);
export async function loadSsClasses(orgId: string): Promise<SsClass[]> {
  // Andy's five classes until Dorothy saves her own list (Andy, 2026-11-23).
  const snap = await ssSettingsRef(orgId).get();
  return snap.exists && Array.isArray(snap.get('classes')) ? cleanClasses(snap.get('classes')) : DEFAULT_SS_CLASSES;
}

export interface Church { id: string; name: string; tz: string; otherServices: string[] }
export async function loadChurch(orgId: string): Promise<Church> {
  if (!ORG.test(orgId)) throw new HttpsError('not-found', 'This link is not right.');
  const o = await db.doc(`organizations/${orgId}`).get();
  if (!o.exists || o.get('deletedAt') != null || o.get('type') !== 'church_campus') throw new HttpsError('not-found', 'This link is not right.');
  return { id: orgId, name: String(o.get('name') ?? 'Freedom Church'), tz: String(o.get('timeZone') || DEFAULT_TIME_ZONE), otherServices: (o.get('otherServices') as string[] | undefined) ?? [] };
}

async function loadJobs(orgId: string): Promise<CounterJobDoc[]> {
  const snap = await jobsCol(orgId).get();
  return snap.docs.map((d) => d.data() as CounterJobDoc).filter((j) => isCounterJob(j.job));
}

const newToken = () => randomBytes(18).toString('base64url');
const linkOf = (orgId: string, token: string) => `${appUrl()}/count/${encodeURIComponent(orgId)}/${token}`;

/** Today's services a counter can pick (6A), with today's numbers. */
export async function todaysServices(church: Church, today: string) {
  const sunday = new Date(`${today}T12:00:00Z`).getUTCDay() === 0;
  const recent = await db.collection(`organizations/${church.id}/events`).where('date', '>=', addDays(today, -42)).get();
  const services = recent.docs.map((d) => ({ id: d.id, ...(d.data() as { date: string; type: string; name: string; serviceKind?: string | null; programId?: string | null; groupId?: string | null; deletedAt?: unknown; headcounts?: Headcounts }) }))
    .filter((e) => e.type === 'service' && !e.programId && !e.groupId && e.deletedAt == null);
  const started = services.filter((e) => e.date === today).map((e) => e.name);
  const lastSunday = services.filter((e) => e.date < today && isSundayService(e)).sort((a, b) => b.date.localeCompare(a.date))[0]?.name ?? null;
  const cal = await db.collection(`organizations/${church.id}/calendar`).where('type', '==', 'service').get();
  const calendar = cal.docs.map((d) => d.data() as CalendarEvent)
    .filter((e) => e.deletedAt == null && occurrences(e, today, today).length > 0)
    .sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))
    .map((e) => ({ title: e.title, start: e.allDay ? null : e.start }));
  const names = counterServices({ today, isSunday: sunday, started, calendar, lastSunday });
  const byId = new Map(services.filter((e) => e.date === today).map((e) => [e.id, e]));
  return names.map((name) => ({ name, id: eventIdFor(today, name), counts: byId.get(eventIdFor(today, name))?.headcounts ?? {} }));
}

async function counterFor(orgId: string, token: unknown): Promise<CounterJobDoc> {
  if (typeof token !== 'string' || !TOKEN.test(token)) throw new HttpsError('not-found', 'This link is not right.');
  const snap = await jobsCol(orgId).where('token', '==', token).limit(1).get();
  const job = snap.docs[0]?.data() as CounterJobDoc | undefined;
  if (!job || !isCounterJob(job.job)) throw new HttpsError('not-found', 'This link is not right.');
  if (!job.active || !job.person) throw new HttpsError('failed-precondition', 'This link has been switched off. Please ask the church office for a new one.');
  return job;
}

/**
 * A Sunday school teacher's count for their class (Andy, 2026-11-23, 1A): kept per class on the service, and the
 * classes added up are the service's Children. Today's first service (the Sunday service on a Sunday).
 */
export async function setClassCount(church: Church, cls: { id: string; name: string }, teacher: string, change: { add: number } | { set: number }): Promise<{ count: number; service: string }> {
  const today = localDateKey(new Date(), church.tz);
  const s = (await todaysServices(church, today))[0];
  if (!s) throw new HttpsError('failed-precondition', 'There is no service today. On Sunday, or on the day of a special service in the calendar, you can count here.');
  const ref = eventRef(church.id, s.id);
  const cref = countRef(church.id, s.id);
  const count = await db.runTransaction(async (tx) => {
    const [ev, c] = await Promise.all([tx.get(ref), tx.get(cref)]);
    if (ev.exists && ev.get('deletedAt') != null) throw new HttpsError('failed-precondition', 'This service was removed. Please ask the church office.');
    const classes: ClassCounts = { ...((c.get('classes') ?? {}) as ClassCounts) };
    const now = Number(classes[cls.id]?.count) || 0;
    const next = 'set' in change ? cleanCount(change.set) : Math.max(0, now + change.add);
    classes[cls.id] = { name: cls.name, count: next, teacher };
    // Children from the children's classes; the Teens class into Teens (Andy, 2026-11-23, 4A).
    const hc = classHeadcounts(classes);
    const fromClasses: Record<string, number> = { children: hc.children, ...(hc.teens !== null ? { teens: hc.teens } : {}) };
    const stamps = { updatedAt: FieldValue.serverTimestamp(), updatedBy: `sundayschool:${cls.id}` };
    if (!ev.exists) {
      tx.set(ref, {
        orgId: church.id, date: today, type: 'service', name: s.name.slice(0, 120), activity: null, headcounts: fromClasses, notes: '',
        serviceKind: isOtherServiceName(church.otherServices, s.name) ? 'other' : null,
        deletedAt: null, deletedBy: null, createdAt: FieldValue.serverTimestamp(), createdBy: `sundayschool:${cls.id}`, ...stamps,
      });
    } else tx.update(ref, { ...Object.fromEntries(Object.entries(fromClasses).map(([k, v]) => [`headcounts.${k}`, v])), ...stamps });
    tx.set(cref, { eventId: s.id, date: today, name: s.name, classes: { [cls.id]: classes[cls.id] } }, { merge: true });
    return next;
  });
  return { count, service: s.name };
}

async function emailAndy(church: Church, eventId: string, name: string, date: string) {
  const mail = circleMailer('church_campus');
  const to = contactEmail('Andrew Guya');
  if (!mail || !EMAIL.test(to)) return;
  const [ev, count] = await Promise.all([eventRef(church.id, eventId).get(), countRef(church.id, eventId).get()]);
  const counts = (ev.get('headcounts') ?? {}) as Headcounts;
  const lines = countLines(counts, ((count.data() as ServiceCountDoc | undefined)?.by) ?? {});
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f9;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f9;padding:24px 0"><tr><td align="center">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden">
<tr><td style="background:#2e8b57;height:6px"></td></tr>
<tr><td style="padding:22px 28px 6px;color:#6b7280;font-size:13px">${esc(church.name)} · ${esc(day)}</td></tr>
<tr><td style="padding:0 28px 12px;color:#0b112c;font-size:21px;font-weight:bold">${esc(name)}: the counts are in</td></tr>
${lines.map((l) => `<tr><td style="padding:3px 28px;color:#1f2937;font-size:16px">${esc(l)}</td></tr>`).join('')}
<tr><td style="padding:16px 28px 6px"><a href="${appUrl()}/attendance" style="background:#2e8b57;color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-weight:bold;display:inline-block">Open the Sunday page</a></td></tr>
<tr><td style="padding:14px 28px 22px;color:#6b7280;font-size:12px;border-top:1px solid #f1f1f1">Every counter pressed Finished.${poweredByHtml()}</td></tr>
</table></td></tr></table></body></html>`;
  try {
    const info = await mail.transport.sendMail({ from: { name: mail.name, address: mail.from }, to, subject: `${name}: the counts are in`, text: `${name}, ${day}\n\n${lines.join('\n')}`, html });
    await keepTestMail(mail.test, info, 'counts');
  } catch (err) {
    logger.warn('Counts email was not sent', err);
  }
}

export const serviceCounters = onCall({ invoker: 'public', memory: '512MiB', timeoutSeconds: 60, maxInstances: 10, secrets: [CHURCH_EMAIL_APP_PASSWORD] }, async (request) => {
  const data = (request.data ?? {}) as Record<string, unknown>;
  const orgId = typeof data.orgId === 'string' ? data.orgId : '';
  const action = String(data.action ?? '');
  const church = await loadChurch(orgId);
  const today = localDateKey(new Date(), church.tz);

  /* ---------- Sunday school (Andy, 2026-11-23): the classes, and each teacher counting their class ---------- */
  if (['ssInfo', 'ssClasses', 'classCount'].includes(action)) {
    const caller = await requireCaller(request, undefined, { reviewerOk: action === 'ssInfo' });
    const me = caller.profile as typeof caller.profile & { ssClassId?: string; ssClassName?: string; ssOrgId?: string };
    if (!canAccessOrg(me, orgId)) throw new HttpsError('permission-denied', 'You do not have access to this church.');
    const leads = circleReader(me, orgId, 'sunday_school');
    const teacher = me.roleId === SS_TEACHER_ROLE_ID;
    let classes = await loadSsClasses(orgId);
    if (action === 'ssClasses') {
      if (!leads) throw new HttpsError('permission-denied', 'Only Dorothy, Andy and Doreen change the classes.');
      const next = cleanClasses(data.classes);
      classes = next;
      await ssSettingsRef(orgId).set({ classes: next, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid }, { merge: true });
      await writeAudit({ actorUid: caller.uid, actorEmail: caller.email, action: 'update', path: ssSettingsRef(orgId).path, collection: 'sundaySchool', docId: 'settings', orgId, changedFields: ['classes'] });
    }
    const mine = teacher ? classes.find((c) => c.id === me.ssClassId) ?? null : null;
    if (action === 'classCount') {
      const id = leads && typeof data.classId === 'string' ? data.classId : mine?.id;
      const cls = classes.find((c) => c.id === id);
      if (!cls) throw new HttpsError('failed-precondition', teacher ? 'Your class is not on the list any more. Please ask Dorothy.' : 'Please pick the class.');
      const add = Math.floor(Number(data.add));
      const change = data.set !== undefined ? { set: cleanCount(data.set) } : add >= -500 && add <= 500 && add !== 0 ? { add } : null;
      if (!change) throw new HttpsError('invalid-argument', 'Please tap + or type the number.');
      await setClassCount(church, cls, me.displayName || me.email, change);
    }
    if (!leads && !teacher) throw new HttpsError('permission-denied', 'The Sunday school page is for its teachers, Dorothy, Andy and Doreen.');
    const services = await todaysServices(church, today);
    const s = services[0];
    const counts = s ? (((await countRef(orgId, s.id).get()).get('classes') ?? {}) as ClassCounts) : {};
    const driveFolder = String((await ssSettingsRef(orgId).get()).get('driveFolder') || SS_DRIVE_FOLDER);
    return {
      classes, mine, leads, today, service: s?.name ?? '', edits: ssEditor(me, orgId), driveFolder,
      counts: leads ? counts : mine && counts[mine.id] ? { [mine.id]: counts[mine.id] } : {},
      total: leads ? classesTotal(counts) : null,
    };
  }

  /* ---------- Keying in Sunday numbers, signed in (Andy, 2026-11-29): Diana and the others Andy or Doreen tick ---------- */
  if (action === 'keyInfo' || action === 'keyIn') {
    const caller = await requireCaller(request);
    const me = caller.profile as typeof caller.profile & { keyInJobs?: string[] };
    const mine = keyInJobsAt(me, orgId);
    if (!mine.length) throw new HttpsError('permission-denied', 'Only the people Mr Andrew or Doreen choose can key in Sunday numbers.');
    // Any day up to today (Andy, 2026-11-30, 1A 8A).
    const day = keyInDay(data.date, today);
    if (!day) throw new HttpsError('invalid-argument', 'Please pick today or a day before it.');
    const past = day < today;
    const owner = `uid:${caller.uid}`;
    const person = (me.displayName || me.email || 'Someone').slice(0, 80);
    const services = await todaysServices(church, day);
    const ss = await loadSsClasses(orgId);
    // Children and Teens come from the Sunday school classes once there are classes (as on the phone links). On a
    // past day only when the teachers counted that service (7A), so Sundays before the classes can be filled.
    const fromClasses = (j: CounterJob, classes: ClassCounts) => {
      if (j !== 'children' && j !== 'teens') return false;
      if (past) {
        const entries = Object.entries(classes);
        return j === 'teens' ? entries.some(([id, c]) => isTeensClass({ id, name: c?.name ?? '' })) : entries.some(([id, c]) => !isTeensClass({ id, name: c?.name ?? '' }));
      }
      return j === 'children' ? ss.length > 0 : ss.some(isTeensClass);
    };
    if (action === 'keyIn') {
      const name = typeof data.service === 'string' ? data.service.trim().replace(/\s+/g, ' ').slice(0, 100) : '';
      if (!name) throw new HttpsError('invalid-argument', 'Please pick the service.');
      // A listed service, or "Another service" with its name typed (2A).
      const s = services.find((x) => x.name === name) ?? { name, id: eventIdFor(day, name) };
      const sent = (data.values && typeof data.values === 'object' ? data.values : {}) as Record<string, unknown>;
      const typed = mine.filter((j) => sent[j] !== undefined && sent[j] !== null && sent[j] !== '').map((j) => [j, cleanCount(sent[j])] as const);
      if (!typed.length) throw new HttpsError('invalid-argument', 'Please type at least one number.');
      const ref = eventRef(orgId, s.id);
      const cref = countRef(orgId, s.id);
      const mref = db.doc(`countMail/${orgId}_${s.id}_${caller.uid}`);
      await db.runTransaction(async (tx) => {
        const [ev, c, m] = await Promise.all([tx.get(ref), tx.get(cref), tx.get(mref)]);
        if (ev.exists && ev.get('deletedAt') != null) throw new HttpsError('failed-precondition', 'This service was removed. Please ask the church office.');
        if (ev.exists && (ev.get('type') !== 'service' || ev.get('programId') || ev.get('groupId'))) throw new HttpsError('failed-precondition', 'That name belongs to a class or group, not a service. Please pick the service from the list.');
        const now = Date.now();
        const byNow = ((c.data() as ServiceCountDoc | undefined)?.by ?? {}) as ServiceCountDoc['by'];
        const classes = (c.get('classes') ?? {}) as ClassCounts;
        const values = typed.filter(([j]) => !fromClasses(j, classes));
        if (!values.length) throw new HttpsError('failed-precondition', 'Children and Teens for this service come from the Sunday school teachers.');
        const old = (ev.get('headcounts') ?? {}) as Record<string, number>;
        const changed = values.filter(([j, v]) => !(byNow[j]?.owner === owner && Number(old[j]) === v));
        for (const [j] of changed) {
          const b = keyInBlock(byNow[j], owner, now, past ? { value: old[j] } : undefined);
          if (b) throw new HttpsError('failed-precondition', blockMessage(b, COUNTER_INFO[j].label));
        }
        if (!changed.length) return;
        const entries: Partial<Record<CounterJob, CountEntry>> = {};
        for (const [j] of changed) {
          const prev = byNow[j];
          const firstAt = prev?.owner === owner && prev.firstAt ? prev.firstAt : now;
          entries[j] = { person, done: true, owner, firstAt, lockAt: firstAt + LOCK_MS };
        }
        const stamps = { updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid };
        if (!ev.exists) {
          tx.set(ref, {
            orgId, date: day, type: 'service', name: s.name.slice(0, 120), activity: null, headcounts: Object.fromEntries(changed), notes: '',
            serviceKind: isOtherServiceName(church.otherServices, s.name) ? 'other' : null,
            deletedAt: null, deletedBy: null, createdAt: FieldValue.serverTimestamp(), createdBy: caller.uid, ...stamps,
          });
        } else tx.update(ref, { ...Object.fromEntries(changed.map(([j, v]) => [`headcounts.${j}`, v])), ...stamps });
        tx.set(cref, { eventId: s.id, date: day, name: s.name, by: entries }, { merge: true });
        // One email to Andy when this person's last number locks (7A); a past day says so (2026-11-30, 5A).
        const due = Math.max(Number(m.get('dueAt')) || 0, ...Object.values(entries).map((e) => e!.lockAt!));
        const jobs = [...new Set([...((m.get('jobs') as string[] | undefined) ?? []), ...changed.map(([j]) => j)])];
        tx.set(mref, { orgId, eventId: s.id, service: s.name, date: day, past, uid: caller.uid, person, jobs, dueAt: due });
      });
      await writeAudit({ actorUid: caller.uid, actorEmail: caller.email, action: 'update', path: ref.path, collection: 'events', docId: s.id, orgId, changedFields: typed.map(([j]) => `headcounts.${j}`), note: past ? `Keyed in Sunday numbers for ${day} (past record)` : 'Keyed in Sunday numbers' });
      if (!services.some((x) => x.id === s.id)) services.unshift({ name: s.name, id: s.id, counts: {} });
    }
    const now = Date.now();
    const counted = await Promise.all(services.map((s) => countRef(orgId, s.id).get()));
    const fresh = await Promise.all(services.map((s) => eventRef(orgId, s.id).get()));
    return {
      church: church.name, today, date: day, past, now,
      services: services.map((s, i) => {
        const byS = ((counted[i]!.data() as ServiceCountDoc | undefined)?.by ?? {}) as ServiceCountDoc['by'];
        const classes = (counted[i]!.get('classes') ?? {}) as ClassCounts;
        const h = (fresh[i]!.get('headcounts') ?? {}) as Record<string, number>;
        return {
          name: s.name,
          jobs: mine.map((j) => {
            const e = byS[j];
            const fc = fromClasses(j, classes);
            const b = fc ? null : keyInBlock(e, owner, now, past ? { value: h[j] } : undefined);
            return {
              job: j, value: typeof h[j] === 'number' ? h[j] : null, fromClasses: fc,
              mine: e?.owner === owner, lockAt: e?.owner === owner ? e.lockAt ?? null : null,
              block: b ? blockMessage(b, COUNTER_INFO[j].label) : '',
            };
          }),
        };
      }),
    };
  }

  /* ---------- The leaders: who counts what (Andy and those with rota.manage) ---------- */
  if (['jobs', 'saveJob', 'newLink', 'switch'].includes(action)) {
    const caller = await requireCaller(request);
    if (!canAccessOrg(caller.profile, orgId) || !(can(caller.profile, 'users.manage') || can(caller.profile, 'rota.manage'))) {
      throw new HttpsError('permission-denied', 'Only Mr Andrew and the leaders he ticks can set the counters.');
    }
    if (action !== 'jobs') {
      const job = data.job;
      if (!isCounterJob(job)) throw new HttpsError('invalid-argument', 'Please pick a number to count.');
      const ref = jobsCol(orgId).doc(job);
      const old = (await ref.get()).data() as CounterJobDoc | undefined;
      const next: CounterJobDoc = { job, person: old?.person ?? '', phone: old?.phone ?? '', token: old?.token || newToken(), active: old?.active ?? true };
      if (action === 'saveJob') {
        next.person = cleanPerson(data.person);
        next.phone = cleanPerson(data.phone).slice(0, 30);
        if (next.person && !old?.person) next.active = true;
      }
      if (action === 'newLink') next.token = newToken();
      if (action === 'switch') next.active = data.active === true;
      await ref.set({ ...next, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid });
      await writeAudit({ actorUid: caller.uid, actorEmail: caller.email, action: 'update', path: ref.path, collection: 'counterJobs', docId: job, orgId, changedFields: ['person', 'phone', 'token', 'active'], note: `${action} ${COUNTER_INFO[job].label}` });
    }
    const jobs = await loadJobs(orgId);
    return {
      jobs: COUNTER_JOBS.map((k) => {
        const j = jobs.find((x) => x.job === k);
        return { job: k, person: j?.person ?? '', phone: j?.phone ?? '', active: j ? j.active : false, link: j?.token ? linkOf(orgId, j.token) : '' };
      }),
      church: church.name,
      // Once Sunday school has classes, Children comes from the teachers (1A).
      childrenFromClasses: (await loadSsClasses(orgId)).length > 0,
      teensFromClasses: (await loadSsClasses(orgId)).some(isTeensClass),
    };
  }

  /* ---------- A counter's own link ---------- */
  const job = await counterFor(orgId, data.token);
  const services = await todaysServices(church, today);

  const pickService = () => {
    const name = typeof data.service === 'string' ? data.service.trim() : '';
    const s = services.find((x) => x.name === name);
    if (!s) throw new HttpsError('failed-precondition', 'This service is not on today\'s list. Please pick it again.');
    return s;
  };

  if (action === 'count' || action === 'finish') {
    const s = pickService();
    const ref = eventRef(orgId, s.id);
    const stamps = { updatedAt: FieldValue.serverTimestamp(), updatedBy: by(job.job) };
    const add = Math.floor(Number(data.add));
    const set = data.set !== undefined ? cleanCount(data.set) : null;
    if (action === 'count') {
      const ssClasses = await loadSsClasses(orgId);
      if (job.job === 'children' && ssClasses.length) {
        throw new HttpsError('failed-precondition', 'Children are now counted by the Sunday school teachers, class by class. Thank you!');
      }
      if (job.job === 'teens' && ssClasses.some(isTeensClass)) {
        throw new HttpsError('failed-precondition', 'Teens are now counted by the Teens class leader. Thank you!');
      }
      // + and − (Andy, 2026-11-24, 5A): a count never goes below 0; Reset sends set 0 (6A).
      if (set === null && !(add >= -500 && add <= 500 && add !== 0)) throw new HttpsError('invalid-argument', 'Please tap + or − or type the number.');
      await db.runTransaction(async (tx) => {
        const [ev, c] = await Promise.all([tx.get(ref), tx.get(countRef(orgId, s.id))]);
        if (ev.exists && ev.get('deletedAt') != null) throw new HttpsError('failed-precondition', 'This service was removed. Please ask the church office.');
        // Someone keyed it in, or 10 minutes have passed since Finished (Andy, 2026-11-29, 6A 9A).
        const b = keyInBlock((c.data() as ServiceCountDoc | undefined)?.by?.[job.job], LINK_OWNER, Date.now());
        if (b) throw new HttpsError('failed-precondition', blockMessage(b, COUNTER_INFO[job.job].label), { locked: true });
        if (!ev.exists) {
          tx.set(ref, {
            orgId, date: today, type: 'service', name: s.name.slice(0, 120), activity: null, headcounts: { [job.job]: set ?? Math.max(0, add) }, notes: '',
            serviceKind: isOtherServiceName(church.otherServices, s.name) ? 'other' : null,
            deletedAt: null, deletedBy: null, createdAt: FieldValue.serverTimestamp(), createdBy: by(job.job), ...stamps,
          });
        } else {
          const now = Number((ev.get('headcounts') ?? {})[job.job]) || 0;
          tx.update(ref, { [`headcounts.${job.job}`]: set ?? Math.max(0, now + add), ...stamps });
        }
        tx.set(countRef(orgId, s.id), { eventId: s.id, date: today, name: s.name, by: { [job.job]: { person: job.person, done: false, owner: LINK_OWNER } } }, { merge: true });
      });
    } else {
      const ev = await ref.get();
      if (!ev.exists) {
        // Finished with nothing counted: a real 0 (for example no salvations today).
        await ref.set({
          orgId, date: today, type: 'service', name: s.name.slice(0, 120), activity: null, headcounts: { [job.job]: 0 }, notes: '',
          serviceKind: isOtherServiceName(church.otherServices, s.name) ? 'other' : null,
          deletedAt: null, deletedBy: null, createdAt: FieldValue.serverTimestamp(), createdBy: by(job.job), ...stamps,
        }, { merge: true });
      }
      const jobs = await loadJobs(orgId);
      const send = await db.runTransaction(async (tx) => {
        const c = await tx.get(countRef(orgId, s.id));
        const doc = (c.data() as ServiceCountDoc | undefined) ?? { eventId: s.id, date: today, name: s.name, by: {} };
        const prev = doc.by[job.job];
        const b = keyInBlock(prev, LINK_OWNER, Date.now());
        if (b?.kind === 'taken') throw new HttpsError('failed-precondition', blockMessage(b, COUNTER_INFO[job.job].label), { locked: true });
        // The number locks 10 minutes after the first Finished (9A).
        const nextBy = { ...doc.by, [job.job]: { person: job.person, done: true, owner: LINK_OWNER, lockAt: prev?.lockAt ?? Date.now() + LOCK_MS } };
        const ready = !doc.emailed && allFinished(jobs, nextBy);
        tx.set(countRef(orgId, s.id), { eventId: s.id, date: today, name: s.name, by: nextBy, ...(ready ? { emailed: true } : {}) }, { merge: true });
        return ready;
      });
      if (send) await emailAndy(church, s.id, s.name, today);
    }
    const fresh = (await ref.get()).get('headcounts') as Headcounts | undefined;
    return { count: Number(fresh?.[job.job]) || 0 };
  }

  if (action === 'info') {
    const counted = await Promise.all(services.map((s) => countRef(orgId, s.id).get()));
    const now = Date.now();
    return {
      church: church.name, job: job.job, person: job.person.split(' ')[0] || job.person, today, now,
      services: services.map((s, i) => {
        const e = (counted[i]!.data() as ServiceCountDoc | undefined)?.by?.[job.job];
        const b = keyInBlock(e, LINK_OWNER, now);
        return {
          name: s.name, count: Number(s.counts[job.job]) || 0, done: e?.done === true,
          lockAt: e && (e.owner ?? LINK_OWNER) === LINK_OWNER ? e.lockAt ?? null : null,
          block: b ? blockMessage(b, COUNTER_INFO[job.job].label) : '',
        };
      }),
    };
  }
  throw new HttpsError('invalid-argument', 'Unknown action.');
});

/**
 * Andy's email for each person who keyed in numbers (Andy, 2026-11-29, 7A 8A): one email when their last number
 * locks, with the final numbers, so a correction inside the 10 minutes does not send a second one.
 */
export async function sendKeyInMail(now = Date.now()): Promise<number> {
  const due = await db.collection('countMail').where('dueAt', '<=', now).limit(50).get();
  if (due.empty) return 0;
  const mail = circleMailer('church_campus');
  const to = contactEmail('Andrew Guya');
  let sent = 0;
  for (const d of due.docs) {
    const m = d.data() as { orgId: string; eventId: string; service: string; date: string; person: string; jobs: string[]; uid: string; past?: boolean };
    if (!mail || !EMAIL.test(to)) { await d.ref.delete(); continue; }
    const [org, ev, count] = await Promise.all([db.doc(`organizations/${m.orgId}`).get(), eventRef(m.orgId, m.eventId).get(), countRef(m.orgId, m.eventId).get()]);
    const counts = (ev.get('headcounts') ?? {}) as Record<string, number>;
    const byS = ((count.data() as ServiceCountDoc | undefined)?.by ?? {}) as ServiceCountDoc['by'];
    const jobs = COUNTER_JOBS.filter((j) => m.jobs.includes(j));
    const lines = jobs.map((j) => {
      const e = byS[j];
      const at = e?.owner === `uid:${m.uid}` && e.firstAt ? ` (entered ${clockTime(e.firstAt)})` : '';
      return `${COUNTER_INFO[j].label}: ${Number(counts[j]) || 0}${at}`;
    });
    const church = String(org.get('name') ?? 'Freedom Church');
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const day = new Date(`${m.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const short = new Date(`${m.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', ...(m.date.slice(0, 4) !== new Date().toISOString().slice(0, 4) ? { year: 'numeric' } : {}), timeZone: 'UTC' });
    // A past day says so (Andy, 2026-11-30, 5A).
    const subject = m.past ? `${m.person} keyed in numbers for ${short} (past record)` : `${m.person} keyed in ${m.service} numbers`;
    const heading = m.past ? `${m.person} keyed in the ${m.service} numbers for ${short} (past record)` : `${m.person} keyed in the ${m.service} numbers`;
    const html = `<!doctype html><html><body style="margin:0;background:#f4f5f9;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f9;padding:24px 0"><tr><td align="center">
<table role="presentation" width="520" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden">
<tr><td style="background:#2e8b57;height:6px"></td></tr>
<tr><td style="padding:22px 28px 6px;color:#6b7280;font-size:13px">${esc(church)} · ${esc(day)}</td></tr>
<tr><td style="padding:0 28px 12px;color:#0b112c;font-size:21px;font-weight:bold">${esc(heading)}</td></tr>
${lines.map((l) => `<tr><td style="padding:3px 28px;color:#1f2937;font-size:16px">${esc(l)}</td></tr>`).join('')}
<tr><td style="padding:16px 28px 6px"><a href="${appUrl()}/attendance" style="background:#2e8b57;color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-weight:bold;display:inline-block">Open the Sunday page</a></td></tr>
<tr><td style="padding:14px 28px 22px;color:#6b7280;font-size:12px;border-top:1px solid #f1f1f1">These numbers are now locked. Only you or Doreen can change them, on the Sunday page.${poweredByHtml()}</td></tr>
</table></td></tr></table></body></html>`;
    try {
      const info = await mail.transport.sendMail({ from: { name: mail.name, address: mail.from }, to, subject, text: `${heading}, ${day}\n\n${lines.join('\n')}\n\nThese numbers are now locked.`, html });
      await keepTestMail(mail.test, info, 'keyin');
      await d.ref.delete();
      sent += 1;
    } catch (err) {
      logger.warn('Key-in email was not sent', err);
    }
  }
  return sent;
}

export const keyInMail = onSchedule(
  { schedule: 'every 5 minutes', timeZone: 'Africa/Nairobi', region: process.env.SCHEDULER_REGION || 'europe-west1', timeoutSeconds: 120, secrets: [CHURCH_EMAIL_APP_PASSWORD] },
  async () => { await sendKeyInMail(); },
);
