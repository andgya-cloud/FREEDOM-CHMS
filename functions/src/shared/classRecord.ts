/**
 * A student's record for each class (Andy, 2026-12-01): the class summary, the transcript pages and the student's own
 * progress page all use this one shape, so they always say the same thing.
 */
export type ClassResult = 'present' | 'hand' | 'part' | 'wait' | 'absent';

export interface ClassRecord {
  eventId: string;
  date: string;
  topic: string;
  result: ClassResult;
  /** Clock time they checked in ("8:02pm"), or '' when marked by hand or not at all. */
  checkIn: string;
  /** The three code words, when they checked in on the online link; null otherwise. */
  words: { start: boolean; check: boolean; end: boolean } | null;
  /** From the Google Meet list, when uploaded. */
  from: string;
  to: string;
  minutes: number | null;
  percent: number | null;
  rejoins: number | null;
  /** Under 75% in the Meet list: asked to be on time next time (2A). */
  late: boolean;
  /** Course covered by the end of that day (1A). */
  course: number;
}

export interface StudentTranscript {
  church: string;
  programme: string;
  name: string;
  done: number;
  total: number;
  percent: number;
  classes: ClassRecord[];
  topics: { name: string; done: string | null }[];
}

export const RESULT_LABEL: Record<ClassResult, string> = {
  present: 'Present',
  hand: 'Present (marked by hand)',
  part: 'Part of the class',
  wait: 'Waiting for the leader',
  absent: 'Absent',
};

/** "✓ ✓ ✗" for the three words. */
export const wordsLabel = (w: ClassRecord['words']) => (w ? [w.start, w.check, w.end].map((x) => (x ? '✓' : '✗')).join(' ') : '–');
