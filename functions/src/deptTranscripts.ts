import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { rebuildRoster } from './rosters.js';
import { db, FieldValue, requireCaller, requireString } from './common.js';
import { canAccessOrg, TRAINER_ROLE_ID } from './shared/permissions.js';
import { EXAM_COMPONENTS, examSettingsWithDefaults, mergedMarks, type ExamSettings, type StudentMarks } from './shared/exams.js';
import { UNIT_DEPT_NAMES, unitDeptOf, type UnitDept } from './shared/units.js';
import { studentAttendance, type ClassEvent, type ClassRecord } from './shared/school.js';
import { nitaLineFor, transcriptSerial, type ExamRegister } from './shared/examRegister.js';
import { nitaTranscriptLine } from './shared/nita.js';
import { noteId, type TranscriptNote } from './shared/transcriptNotes.js';

/**
 * Heads of Department make their own department's transcripts (Andy, 2026-12-28, 8A). A Head reads nothing
 * else in Exam Records, so this gives them, for one cohort, exactly what the transcripts need about the
 * students of their department: names, marks (common units too, but only their students' marks), past
 * results, attachment, NITA line, attendance, serials already given and the recommendations. It also gives
 * serial numbers for new transcripts and saves the recommendations, both only for their own students.
 *   { orgId, action: 'load', cohort? }
 *   { orgId, action: 'issue', cohort, list: [{ studentId, finalPoints, finalGrade, provisional, fingerprint }] }
 *   { orgId, action: 'note', cohort, studentId, note }
 */
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const live = (d: FirebaseFirestore.QueryDocumentSnapshot) => !d.get('deletedAt');
async function inChunks<T>(ids: string[], run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 30) out.push(...await run(ids.slice(i, i + 30)));
  return out;
}

/** The department this account heads (examSettings.departmentHeadUids), or null. */
export function headedDept(settings: Pick<ExamSettings, 'departmentHeadUids'>, uid: string): UnitDept | null {
  const m = settings.departmentHeadUids ?? {};
  const hit = Object.entries(m).find(([, v]) => v === uid);
  return hit ? (hit[0] as UnitDept) : null;
}

export const departmentTranscripts = onCall({ invoker: 'public', memory: '512MiB', timeoutSeconds: 60 }, async (request) => {
  const caller = await requireCaller(request);
  const data = (request.data ?? {}) as Record<string, unknown>;
  const orgId = requireString(data.orgId, 'the organization', { max: 80 });
  if (!canAccessOrg(caller.profile, orgId)) throw new HttpsError('permission-denied', 'You do not have access to this college.');
  const settings = examSettingsWithDefaults((await db.doc(`organizations/${orgId}/examSettings/main`).get()).data() as Partial<ExamSettings> | undefined);
  const dept = headedDept(settings, caller.uid);
  if (!dept) throw new HttpsError('permission-denied', 'Only a Head of Department makes transcripts here. Ask Mr Andrew to set you as Head in Exam Records, Setup.');
  const org = `organizations/${orgId}`;

  // The department's programmes, its intakes and the cohorts they make.
  const [courseSnap, intakeSnap] = await Promise.all([db.collection(`${org}/courses`).get(), db.collection(`${org}/intakes`).get()]);
  const courses = courseSnap.docs.filter(live).map((d) => ({ id: d.id, name: String(d.get('name') ?? '') }));
  const mineIds = courses.filter((c) => unitDeptOf(c.id, c.name, settings.unitDepartments) === dept).map((c) => c.id);
  const intakes = intakeSnap.docs.filter(live).map((d) => ({ id: d.id, name: String(d.get('name') ?? ''), courseId: String(d.get('courseId') ?? ''), startDate: String(d.get('startDate') ?? '') }));
  const cohortNames = [...new Set(intakes.filter((i) => mineIds.includes(i.courseId)).map((i) => i.name))];
  const infoSnap = await db.collection(`${org}/examCohorts`).get();
  const info = new Map(infoSnap.docs.map((d) => [String(d.get('cohort') ?? ''), { closed: d.get('closed') === true, graduationDate: (d.get('graduationDate') as string | null) ?? null }]));
  const startOf = (c: string) => intakes.filter((i) => i.name === c && i.startDate).map((i) => i.startDate).sort()[0] ?? '';
  const cohorts = cohortNames.map((name) => ({ name, closed: info.get(name)?.closed ?? false, graduationDate: info.get(name)?.graduationDate ?? null, start: startOf(name) }))
    .sort((a, b) => Number(a.closed) - Number(b.closed) || b.start.localeCompare(a.start) || b.name.localeCompare(a.name));
  const cohort = str(data.cohort, 80) || cohorts[0]?.name || '';
  if (cohort && !cohortNames.includes(cohort)) throw new HttpsError('permission-denied', `${cohort} has no ${UNIT_DEPT_NAMES[dept]} students.`);

  // The department's students in the cohort (enrolled or graduated).
  const cohortIntakes = intakes.filter((i) => i.name === cohort && mineIds.includes(i.courseId)).map((i) => i.id);
  const studentDocs = cohortIntakes.length ? await inChunks(cohortIntakes, async (ids) => (await db.collection(`${org}/students`).where('intakeId', 'in', ids).get()).docs) : [];
  const studs = studentDocs.filter((d) => live(d) && mineIds.includes(String(d.get('courseId'))) && ['enrolled', 'graduated'].includes(String(d.get('status'))));
  const ids = new Set(studs.map((d) => d.id));
  const action = str(data.action, 10) || 'load';

  if (action === 'note') {
    const studentId = requireString(data.studentId, 'the student', { max: 128 });
    if (!ids.has(studentId)) throw new HttpsError('permission-denied', 'That student is not in your department.');
    const n = (data.note ?? {}) as Partial<TranscriptNote>;
    const ref = db.doc(`${org}/examTranscriptNotes/${noteId(cohort, studentId)}`);
    const fields = { performance: str(n.performance, 40), progression: str(n.progression, 80), eligibility: str(n.eligibility, 80), remarks: str(n.remarks, 600), byName: str(caller.profile.displayName || caller.email, 120) };
    const old = await ref.get();
    await ref.set(old.exists ? { ...fields, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid }
      : { orgId, cohort, studentId, ...fields, createdAt: FieldValue.serverTimestamp(), createdBy: caller.uid, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid }, { merge: true });
    return { ok: true };
  }

  const people = studs.length ? await db.getAll(...studs.map((d) => db.doc(`${org}/people/${d.id}`))) : [];
  const nameOf = new Map(people.map((p) => [p.id, p.exists ? String(p.get('fullName') ?? '') : '']));
  const courseName = (id: string) => courses.find((c) => c.id === id)?.name ?? '';
  const students = studs.map((d) => ({ id: d.id, name: nameOf.get(d.id) || 'Unknown student', admissionNo: String(d.get('admissionNo') ?? ''), courseId: String(d.get('courseId')), courseName: courseName(String(d.get('courseId'))) }));

  if (action === 'issue') {
    const list = Array.isArray(data.list) ? (data.list as Record<string, unknown>[]).slice(0, 300) : [];
    if (list.some((x) => !ids.has(str(x.studentId, 128)))) throw new HttpsError('permission-denied', 'A student on the list is not in your department.');
    const year = Number(str(data.today, 10).slice(0, 4)) || new Date().getFullYear();
    const counter = db.doc(`${org}/examCounters/transcripts-${year}`);
    const by = new Map(students.map((s) => [s.id, s]));
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(counter);
      const last = snap.exists ? Number(snap.get('last')) || 0 : 0;
      const out = list.map((x, k) => {
        const s = by.get(str(x.studentId, 128))!;
        const n = last + k + 1;
        const ref = db.collection(`${org}/examTranscripts`).doc();
        const serial = transcriptSerial(year, n);
        tx.set(ref, {
          orgId, serial, year, n, studentId: s.id, cohort, name: s.name.slice(0, 160), admissionNo: s.admissionNo.slice(0, 80), programme: s.courseName.slice(0, 120),
          finalPoints: typeof x.finalPoints === 'number' ? x.finalPoints : null, finalGrade: str(x.finalGrade, 40), provisional: x.provisional === true,
          fingerprint: str(x.fingerprint, 6000), issuedOn: str(data.today, 10), issuedByName: str(caller.profile.displayName || caller.email, 120),
          createdAt: FieldValue.serverTimestamp(), createdBy: caller.uid, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid,
        });
        return { token: ref.id, serial };
      });
      tx.set(counter, { orgId, year, last: last + list.length, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid, ...(snap.exists ? {} : { createdAt: FieldValue.serverTimestamp(), createdBy: caller.uid }) }, { merge: true });
      return { issued: out };
    });
  }

  // 'load': everything the transcript needs, for these students only.
  const only = <T extends Record<string, unknown>>(m: unknown): Record<string, T> => Object.fromEntries(Object.entries((m ?? {}) as Record<string, T>).filter(([k]) => ids.has(k)));
  const idList = [...ids];
  const [sheetSnap, resultDocs, regSnap, trSnap, noteSnap, attDocs, nitaDocs, relSnap, recDocs, eventSnap] = await Promise.all([
    cohort ? db.collection(`${org}/examSheets`).where('cohort', '==', cohort).get() : null,
    inChunks(idList, async (c) => (await db.collection(`${org}/examResults`).where('studentId', 'in', c).get()).docs),
    cohort ? db.collection(`${org}/examRegisters`).where('cohort', '==', cohort).get() : null,
    cohort ? db.collection(`${org}/examTranscripts`).where('cohort', '==', cohort).get() : null,
    cohort ? db.collection(`${org}/examTranscriptNotes`).where('cohort', '==', cohort).get() : null,
    idList.length ? db.getAll(...idList.map((id) => db.doc(`${org}/attachments/${id}`))) : [],
    inChunks(idList, async (c) => (await db.collection(`${org}/nitaResults`).where('studentId', 'in', c).get()).docs),
    db.collection(`${org}/nitaReleases`).get(),
    inChunks(idList, async (c) => (await db.collection(`${org}/attendance`).where('personId', 'in', c).get()).docs),
    db.collection(`${org}/events`).where('type', '==', 'class').get(),
  ]);
  const sheets = (sheetSnap?.docs ?? []).filter((d) => live(d) && (d.get('courseId') == null || mineIds.includes(String(d.get('courseId'))))).map((d) => {
    const raw = d.data();
    const w = raw.weights as Record<string, { max: number; wt: number }> | undefined;
    const weights = w && EXAM_COMPONENTS.every((c) => typeof w[c]?.max === 'number' && typeof w[c]?.wt === 'number') ? w : settings.weights;
    return {
      id: d.id, cohort, courseId: (raw.courseId as string | null) ?? null, courseName: String(raw.courseName ?? ''), teacherName: String(raw.teacherName ?? ''),
      semester: (raw.semester as number | null) ?? null, status: String(raw.status ?? 'draft'), unitCode: (raw.unitCode as string | null) ?? null, weights,
      marks: only<StudentMarks & Record<string, unknown>>(mergedMarks(raw)), ownerUid: '', ownerName: '',
    };
  });
  const results = resultDocs.filter((d) => live(d) && d.get('cohort') === cohort).map((d) => ({
    id: d.id, cohort, studentId: String(d.get('studentId')), admissionNo: String(d.get('admissionNo') ?? ''), studentName: String(d.get('studentName') ?? ''),
    courseId: (d.get('courseId') as string | null) ?? null, semesters: d.get('semesters') ?? {}, printed: d.get('printed') ?? null, notes: (d.get('notes') as string[] | undefined) ?? [],
  }));
  const registers = (regSnap?.docs ?? []).filter(live).map((d) => ({ sitting: String(d.get('sitting') ?? ''), entries: only(d.get('entries')) })) as unknown as Pick<ExamRegister, 'sitting' | 'entries'>[];
  const releases = new Map(relSnap.docs.filter(live).map((d) => [d.id, String(d.get('sitting') ?? '')]));
  const nita: Record<string, string> = {};
  for (const id of idList) {
    const r = nitaDocs.find((d) => live(d) && d.get('studentId') === id);
    nita[id] = (r ? nitaTranscriptLine(r.data() as never, releases.get(String(r.get('releaseId') ?? '')) ?? '') : '') || nitaLineFor(id, registers);
  }
  const attachments: Record<string, { assessed: boolean; mark: number | null }> = {};
  for (const a of attDocs) if (a.exists && !a.get('deletedAt')) attachments[a.id] = { assessed: a.get('assessed') === true, mark: typeof a.get('mark') === 'number' ? a.get('mark') : null };
  const events = eventSnap.docs.map((d) => ({ id: d.id, date: String(d.get('date') ?? ''), name: String(d.get('name') ?? ''), activity: (d.get('activity') as string | null) ?? null, deletedAt: d.get('deletedAt') ?? null })) as ClassEvent[];
  const records = recDocs.map((d) => ({ personId: String(d.get('personId')), eventId: String(d.get('eventId')), status: String(d.get('status') ?? ''), deletedAt: d.get('deletedAt') ?? null })) as ClassRecord[];
  const attendance: Record<string, number | null> = {};
  for (const d of studs) attendance[d.id] = studentAttendance(d.id, courseName(String(d.get('courseId'))), events, records, (d.get('enrolledOn') as string | undefined) ?? null).percent;
  const issued = (trSnap?.docs ?? []).filter((d) => ids.has(String(d.get('studentId')))).map((d) => ({ id: d.id, studentId: String(d.get('studentId')), serial: String(d.get('serial')), n: Number(d.get('n')) || 0, fingerprint: String(d.get('fingerprint') ?? ''), issuedOn: String(d.get('issuedOn') ?? '') }));
  const notes = (noteSnap?.docs ?? []).filter((d) => live(d) && ids.has(String(d.get('studentId')))).map((d) => ({
    studentId: String(d.get('studentId')), performance: String(d.get('performance') ?? ''), progression: String(d.get('progression') ?? ''), eligibility: String(d.get('eligibility') ?? ''), remarks: String(d.get('remarks') ?? ''),
  }));
  return {
    dept, deptName: UNIT_DEPT_NAMES[dept], cohorts: cohorts.map(({ name, closed, graduationDate }) => ({ name, closed, graduationDate })), cohort,
    courses: courses.filter((c) => mineIds.includes(c.id)), intakes: intakes.filter((i) => i.name === cohort && mineIds.includes(i.courseId)).map((i) => ({ courseId: i.courseId, startDate: i.startDate })),
    students, sheets, results, attachments, nita, attendance, issued, notes,
  };
});

/**
 * A Head of Department who is a Trainer gets their department ticked on their account (Andy, 2026-12-28, 4A):
 * when the principal sets Alphonse as Head of Information Technology, the IT programmes join his departments,
 * so the IT marks sheets and class lists show in his classes. Nothing is ever unticked here.
 */
export const headDepartmentTick = onDocumentWritten('organizations/{orgId}/examSettings/{settingId}', async (event) => {
  const { orgId } = event.params;
  const before = (event.data?.before.data()?.departmentHeadUids ?? {}) as Record<string, string>;
  const after = (event.data?.after.data()?.departmentHeadUids ?? {}) as Record<string, string>;
  const fresh = Object.entries(after).filter(([dept, uid]) => uid && before[dept] !== uid);
  if (!fresh.length) return;
  const settings = examSettingsWithDefaults(event.data?.after.data() as Partial<ExamSettings> | undefined);
  const courses = (await db.collection(`organizations/${orgId}/courses`).get()).docs.filter(live).map((d) => ({ id: d.id, name: String(d.get('name') ?? '') }));
  for (const [dept, uid] of fresh) {
    const ref = db.doc(`users/${uid}`);
    const user = await ref.get();
    if (!user.exists || user.get('roleId') !== TRAINER_ROLE_ID) continue;
    const mine = courses.filter((c) => unitDeptOf(c.id, c.name, settings.unitDepartments) === dept);
    const had = (user.get('trainerCourseIds') as string[] | undefined) ?? [];
    const add = mine.filter((c) => !had.includes(c.id));
    if (!add.length) continue;
    const classes = (user.get('registerClasses') as string[] | undefined) ?? [];
    await ref.update({
      trainerCourseIds: [...had, ...add.map((c) => c.id)].slice(0, 10),
      registerClasses: [...new Set([...classes, ...add.map((c) => c.name).filter(Boolean)])],
      updatedAt: FieldValue.serverTimestamp(),
    });
    for (const c of add) await rebuildRoster(orgId, c.id);
  }
});
