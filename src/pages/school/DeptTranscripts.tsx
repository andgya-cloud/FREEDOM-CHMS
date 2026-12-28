import { useCallback, useEffect, useMemo, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../firebase';
import { useExamSettings } from '../../state/useExams';
import { friendlyError } from '../../lib/errors';
import { buildRows } from './ExamResults';
import { TranscriptsBoard, type IssuedTranscript } from './ExamRegister';
import { classOf, dayMonthYear } from '../../../functions/src/shared/examCohorts';
import { localDateKey } from '../../../functions/src/shared/datetime';
import type { ExamResult } from '../../../functions/src/shared/examResults';
import type { ExamStudent } from '../../../functions/src/shared/exams';
import type { TranscriptNote } from '../../../functions/src/shared/transcriptNotes';
import type { ExamSheetRow } from '../../state/useExams';
import type { Organization } from '../../state/OrgContext';

interface DeptData {
  dept: string; deptName: string; cohort: string;
  cohorts: { name: string; closed: boolean; graduationDate: string | null }[];
  courses: { id: string; name: string }[]; intakes: { courseId: string; startDate: string }[];
  students: ExamStudent[]; sheets: ExamSheetRow[]; results: (ExamResult & { id: string })[];
  attachments: Record<string, { assessed: boolean; mark: number | null }>; nita: Record<string, string>; attendance: Record<string, number | null>;
  issued: IssuedTranscript[]; notes: (TranscriptNote & { studentId: string })[];
}
const call = httpsCallable<Record<string, unknown>, unknown>(functions, 'departmentTranscripts');

/** Whether this account heads a department (Exam Records › Setup › Grading and signatures). */
export function useHeadedDepartment(orgId: string, uid: string): string | null {
  const { settings } = useExamSettings(orgId);
  return Object.entries(settings.departmentHeadUids ?? {}).find(([, v]) => v === uid)?.[0] ?? null;
}

/**
 * A Head of Department's transcripts (Andy, 2026-12-28, 8A): the same transcripts as the principal's, for the
 * students of their own department only, with the recommendation for each. The college gives them only
 * their students' names and marks (departmentTranscripts), never anyone else's.
 */
export function DeptTranscripts({ org }: { org: Organization }) {
  const { settings } = useExamSettings(org.id);
  const [cohort, setCohort] = useState('');
  const [data, setData] = useState<DeptData | null>(null);
  const [problem, setProblem] = useState('');
  const [pick, setPick] = useState('');
  const today = localDateKey(new Date(), org.timeZone);
  const load = useCallback((c: string) => {
    call({ orgId: org.id, action: 'load', cohort: c }).then((r) => { setData(r.data as DeptData); setProblem(''); }, (err) => setProblem(friendlyError(err)));
  }, [org.id]);
  useEffect(() => load(cohort), [load, cohort]);
  const courseName = useCallback((id: string) => data?.courses.find((c) => c.id === id)?.name ?? '', [data]);
  const rows = useMemo(() => (data ? buildRows(data.cohort, data.students, data.results, data.sheets, settings, courseName, data.attachments) : []), [data, settings, courseName]);
  const notes = useMemo(() => Object.fromEntries((data?.notes ?? []).map((n) => [n.studentId, n])), [data]);
  if (problem) return <div className="notice">{problem}</div>;
  if (!data) return <p className="muted">Loading your department's students…</p>;
  if (!data.cohort) return <p className="muted">No {data.deptName} students in any cohort yet.</p>;
  const choice = data.cohorts.find((c) => c.name === data.cohort);
  const label = choice?.graduationDate ? `${data.cohort} · ${classOf(choice.graduationDate)}` : data.cohort;
  const start = data.intakes.map((i) => i.startDate).filter(Boolean).sort()[0];
  const dates = [start ? `Started ${dayMonthYear(start).replace(/^\d+ /, '')}` : '', choice?.graduationDate ? `Graduated ${dayMonthYear(choice.graduationDate)}` : ''].filter(Boolean).join(' · ');
  return (
    <section className="stack">
      {data.cohorts.length > 1 && (
        <label className="field"><span>Cohort</span>
          <select value={data.cohort} onChange={(e) => { setPick(''); setData(null); setCohort(e.target.value); }}>
            {data.cohorts.map((c) => <option key={c.name} value={c.name}>{c.name}{c.closed ? ' (graduated)' : ''}</option>)}
          </select>
        </label>
      )}
      <TranscriptsBoard org={org} cohort={data.cohort} label={label} attendance={data.attendance} today={today} courseName={courseName} dates={dates}
        pick={pick} onPick={setPick} intakeStart={(courseId) => data.intakes.filter((i) => i.startDate && (!courseId || i.courseId === courseId)).map((i) => i.startDate).sort()[0] ?? null}
        graduationDate={choice?.graduationDate ?? null} rows={rows} settings={settings} nitaLine={(id) => data.nita[id] ?? ''} attachments={data.attachments} notes={notes} issued={data.issued}
        heading={`${data.deptName} transcripts`}
        issue={async (list) => {
          const r = await call({ orgId: org.id, action: 'issue', cohort: data.cohort, today, list: list.map((x) => ({ studentId: x.studentId, finalPoints: x.finalPoints, finalGrade: x.finalGrade, provisional: x.provisional, fingerprint: x.fingerprint })) });
          const out = (r.data as { issued: { token: string; serial: string }[] }).issued;
          load(data.cohort);
          return out;
        }}
        saveNote={async (studentId, _exists, note) => {
          await call({ orgId: org.id, action: 'note', cohort: data.cohort, studentId, note });
          load(data.cohort);
        }} />
    </section>
  );
}
