/**
 * The Individual Student Academic Transcript (Andy, 2026-12-28, 5A-8A): the Head of Department's
 * recommendation for each student (section 5) and who signs (section 6). Stored per student and cohort
 * in examTranscriptNotes/{noteId(cohort, studentId)}.
 */
import type { UnitDept } from './units.js';

export const PERFORMANCE_OPTIONS = ['Excellent', 'Very good', 'Good', 'Fair', 'Poor'] as const;
export const PROGRESSION_OPTIONS = ['Proceeds to Semester 2', 'Completed the course', 'Repeats the semester', 'Resits the failed units', 'Not yet decided'] as const;
export const ELIGIBILITY_OPTIONS = ['Eligible for NITA exams', 'Eligible for the internal college exam', 'Not yet eligible'] as const;

export interface TranscriptNote {
  /** Blank: filled in from the overall grade. */
  performance: string;
  progression: string;
  eligibility: string;
  remarks: string;
}
export const EMPTY_NOTE: TranscriptNote = { performance: '', progression: '', eligibility: '', remarks: '' };

/** The overall performance the grade suggests (A Excellent … E Poor), until the Head of Department picks one. */
export function performanceFor(letter: string | null | undefined): string {
  const l = (letter ?? '').trim().toUpperCase().slice(0, 1);
  const i = l ? 'ABCDE'.indexOf(l) : -1;
  return i < 0 ? '' : PERFORMANCE_OPTIONS[i]!;
}

/** What section 5 prints: the saved choices, with the grade's performance where none is picked. */
export function noteForPrint(note: Partial<TranscriptNote> | null | undefined, letter: string | null | undefined): TranscriptNote {
  return {
    performance: note?.performance || performanceFor(letter),
    progression: note?.progression ?? '', eligibility: note?.eligibility ?? '', remarks: note?.remarks ?? '',
  };
}

/** One note per student per cohort; the cohort is kept in the id so each intake keeps its own. */
export const noteId = (cohort: string, studentId: string) => `${cohort.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)}__${studentId}`.slice(0, 150);

/** Heads of Department printed under "Prepared by" (7A); IT is A.O. Nyaoro until the principal sets it. */
export const DEFAULT_DEPARTMENT_HEADS: Partial<Record<UnitDept, string>> = { it: 'A.O. Nyaoro' };
export function departmentHead(saved: Record<string, string> | null | undefined, dept: UnitDept | null): string {
  if (!dept) return '';
  const v = saved?.[dept];
  return typeof v === 'string' ? v.trim() : DEFAULT_DEPARTMENT_HEADS[dept] ?? '';
}

/** "2025/2026": the academic year from the intake month to the year it ends (or the year after). */
export function academicYear(intakeStart: string | null | undefined, graduation: string | null | undefined): string {
  const y = Number((intakeStart ?? '').slice(0, 4));
  if (!y) return '';
  const end = Number((graduation ?? '').slice(0, 4));
  return `${y}/${end > y ? end : y + 1}`;
}
