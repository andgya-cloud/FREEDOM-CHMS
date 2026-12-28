import { crestImage } from './payrollPdf';
import { newPdf } from './givingPdf';
import { EXAM_COMPONENTS, EXAM_COMPONENT_LABELS, gradeFor, unitTotal, type ExamReport, type ExamSettings, type ExamWeights, type ReportRow, type StudentMarks } from '../../functions/src/shared/exams';
import { stampPoweredBy } from '../../functions/src/shared/poweredBy';
import type { CourseLine, FinalResult, SemesterScore } from '../../functions/src/shared/examResults';
import { UNIT_DEPT_NAMES, normCode, unitsWithDefaults } from '../../functions/src/shared/units';
import type { TranscriptNote } from '../../functions/src/shared/transcriptNotes';

const NAVY: [number, number, number] = [11, 17, 44];
const GOLD: [number, number, number] = [210, 167, 75];
const GOLD_SOFT: [number, number, number] = [246, 236, 212];
const INK: [number, number, number] = [31, 41, 55];
const GREY: [number, number, number] = [107, 114, 128];

const fmt = (v: number | string | null | undefined) => (v == null ? '–' : String(v));

/**
 * ADIA result slips on the navy and gold letterhead, one A4 page per student, for a whole report or
 * one student. Built on the device, so it works offline.
 */
export async function resultSlipsPdf(opts: { cohort: string; reportTitle: string; report: ExamReport; rows: ReportRow[]; settings: ExamSettings }): Promise<File> {
  const { cohort, reportTitle, report, rows, settings } = opts;
  const pdf = await newPdf('a4');
  const w = pdf.internal.pageSize.getWidth();
  const h = pdf.internal.pageSize.getHeight();
  const img = await crestImage();
  const outOf = report.rows.filter((r) => r.average != null).length;

  rows.forEach((row, n) => {
    if (n > 0) pdf.addPage();
    // Letterhead.
    pdf.setFillColor(...NAVY);
    pdf.rect(0, 0, w, 36, 'F');
    pdf.setFillColor(...GOLD);
    pdf.rect(0, 36, w, 1.8, 'F');
    pdf.setFillColor(255, 255, 255);
    pdf.setDrawColor(...GOLD);
    pdf.setLineWidth(0.9);
    pdf.circle(26, 18, 12, 'FD');
    if (img) pdf.addImage(img, 'PNG', 18, 10, 16, 16);
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(17);
    pdf.text('ADIA Training Centre', 44, 16);
    pdf.setTextColor(...GOLD);
    pdf.setFontSize(9);
    pdf.setCharSpace(1.6);
    // Not every course approved yet: the slip says so (Andy, 2026-10-24).
    pdf.text(row.provisional ? 'STUDENT RESULT SLIP · PROVISIONAL' : 'STUDENT RESULT SLIP', 44, 23);
    pdf.setCharSpace(0);
    pdf.setTextColor(220, 224, 235);
    pdf.setFont('helvetica', 'normal');
    pdf.text(`${cohort} · ${reportTitle}`, 44, 29.5);

    // Student panel.
    let y = 46;
    pdf.setFillColor(...GOLD_SOFT);
    pdf.rect(14, y - 5, w - 28, 22, 'F');
    pdf.setFillColor(...GOLD);
    pdf.rect(14, y - 5, 1.2, 22, 'F');
    const who: [string, string][] = [['NAME', row.name], ['ADMISSION NO.', row.admissionNo || '–'], ['PROGRAMME', row.programme || '–'],
      ['POSITION', row.position == null ? '–' : `${row.position} of ${outOf}`], ['ATTENDANCE', row.attendance == null ? '–' : `${row.attendance}%`], ['AVERAGE', row.average == null ? '–' : `${row.average}%`]];
    const cw = (w - 34) / 3;
    who.forEach(([k, v], i) => {
      const x = 18 + (i % 3) * cw;
      const yy = y + Math.floor(i / 3) * 10;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(6.5);
      pdf.setTextColor(138, 109, 44);
      pdf.text(k, x, yy);
      pdf.setFontSize(9.5);
      pdf.setTextColor(...NAVY);
      pdf.text(pdf.splitTextToSize(v, cw - 3)[0] as string, x, yy + 4.2);
    });
    y += 26;

    // Units table.
    const cols = [{ t: 'Course', x: 14 }, { t: 'Trainer', x: 70 }, ...EXAM_COMPONENTS.map((c, i) => ({ t: EXAM_COMPONENT_LABELS[c], x: 110 + i * 15 })), { t: 'Total', x: 170 }, { t: 'Grade', x: 184 }];
    pdf.setFillColor(...NAVY);
    pdf.rect(14, y - 4.5, w - 28, 7, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.setTextColor(255, 255, 255);
    for (const c of cols) pdf.text(c.t, c.x + 1, y);
    y += 7;
    let lastCommon = false;
    for (const u of report.units) {
      if (u.common && !lastCommon) {
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(7.5);
        pdf.setTextColor(138, 109, 44);
        pdf.text('COMMON COURSES', 15, y);
        y += 5;
        lastCommon = true;
      }
      const c = row.cells[u.sheetId];
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8.5);
      pdf.setTextColor(...INK);
      pdf.text(pdf.splitTextToSize(u.courseName, 54)[0] as string, 15, y);
      pdf.text(pdf.splitTextToSize(u.teacherName, 38)[0] as string, 71, y);
      EXAM_COMPONENTS.forEach((k, i) => pdf.text(u.weights[k].wt > 0 ? `${fmt(c?.[k])}/${u.weights[k].max}` : '–', 111 + i * 15, y));
      pdf.setFont('helvetica', 'bold');
      pdf.text(c?.exempt ? 'EX' : c?.total == null ? (c?.partial != null ? `(${c.partial})` : '–') : `${c.total}${c.resitUsed ? ' R' : ''}`, 171, y);
      pdf.text(c?.exempt ? 'Exempt' : c?.grade || '–', 185, y);
      pdf.setDrawColor(229, 231, 235);
      pdf.setLineWidth(0.2);
      pdf.line(14, y + 2, w - 14, y + 2);
      y += 6.5;
      if (y > h - 80) break;
    }

    // Summary bar.
    y += 4;
    pdf.setFillColor(...NAVY);
    pdf.setDrawColor(...GOLD);
    pdf.setLineWidth(0.8);
    pdf.roundedRect(14, y, w - 28, 16, 2.5, 2.5, 'FD');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(...GOLD);
    pdf.setCharSpace(1.1);
    pdf.text('AVERAGE', 20, y + 6.5);
    pdf.text('GRADE', 80, y + 6.5);
    pdf.text('POSITION', 140, y + 6.5);
    pdf.setCharSpace(0);
    pdf.setFontSize(12.5);
    pdf.setTextColor(255, 255, 255);
    pdf.text(row.average == null ? '–' : `${row.average}%`, 20, y + 12.5);
    pdf.text(row.grade || '–', 80, y + 12.5);
    pdf.text(row.position == null ? '–' : `${row.position} of ${outOf}`, 140, y + 12.5);
    y += 24;

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(...NAVY);
    pdf.text('Remarks', 14, y);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(...INK);
    pdf.text(pdf.splitTextToSize(row.remarks || '–', w - 50), 36, y);
    y += 8;
    pdf.setFontSize(7.5);
    pdf.setTextColor(...GREY);
    pdf.text(`Pass mark ${settings.passMark}%. Grades: ${bandsText(settings)}. A total in brackets is not final: some papers are not yet marked. ABS is absent (0); EX is exempt; R is a resit, capped at the pass mark.${row.provisional ? ' Provisional: not every course is approved by the principal yet.' : ''}`, 14, y, { maxWidth: w - 28 });

    // Signatures.
    const sy = h - 34;
    pdf.setDrawColor(...GREY);
    pdf.setLineWidth(0.3);
    pdf.line(14, sy, 84, sy);
    pdf.line(w - 84, sy, w - 14, sy);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.setTextColor(...NAVY);
    pdf.text(settings.principalName, 14, sy + 5);
    pdf.text(settings.directorName, w - 84, sy + 5);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(...GREY);
    pdf.text(settings.principalTitle, 14, sy + 9.5);
    pdf.text(settings.directorTitle, w - 84, sy + 9.5);
    pdf.text('Computer-generated result slip', w / 2, h - 10, { align: 'center' });
    pdf.setFillColor(...GOLD);
    pdf.rect(0, h - 4, w, 4, 'F');
  });

  const safe = (rows.length === 1 ? rows[0]!.name : reportTitle).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  stampPoweredBy(pdf);
  return new File([pdf.output('blob')], `Result-Slip-${cohort.replace(/[^A-Za-z0-9]+/g, '-')}-${safe}.pdf`, { type: 'application/pdf' });
}

/** "Distinction 79 and above, Credit above 59 to below 79, Pass 39 to 59, Fail below 39" from the bands. */
export function bandsText(settings: Pick<ExamSettings, 'bands'>) {
  const b = [...settings.bands].sort((x, y) => y.min - x.min);
  // Whole-number bands read as ranges, as the transcripts print them: "A 79–100, B 69–78, … E 0–38".
  if (b.every((x) => Number.isInteger(x.min))) return b.map((band, i) => `${band.grade} ${band.min}–${i === 0 ? 100 : b[i - 1]!.min - 1}`).join(', ');
  // A minimum of 59.01 means "above 59" (Andy's table, 2026-10-24).
  const above = (n: number) => Math.round(n * 100) % 100 === 1 && n % 1 !== 0;
  const show = (n: number) => String(Math.round(n * 100) / 100);
  return b.map((band, i) => {
    if (i === 0) return `${band.grade} ${show(band.min)} and above`;
    const prev = b[i - 1]!.min;
    const upper = above(prev) ? show(Math.floor(prev)) : `below ${show(prev)}`;
    if (band.min <= 0) return `${band.grade} below ${show(above(prev) ? Math.floor(prev) : prev)}`;
    return `${band.grade} ${above(band.min) ? `above ${show(Math.floor(band.min))}` : show(band.min)} to ${upper}`;
  }).join(', ');
}

export interface TranscriptSemester { label: string; points: number | null; partial: number | null; grade: string; source: string; courses: CourseLine[] }
export interface Transcript {
  name: string; admissionNo: string; programme: string; cohort: string; semesters: TranscriptSemester[]; final: FinalResult; printed: SemesterScore | null; notes: string[];
  /** Added for the Students transcripts section (Andy, 2026-11-19, 6A-8A). */
  serial?: string; verify?: string; attendance?: number | null; nita?: string; dates?: string; provisional?: boolean; issuedOn?: string;
  /** Industrial attachment mark and grade, e.g. "78 · B" (Andy, 2026-11-19, 7A). */
  attachment?: string;
  /** ADIA's layout (Andy, 2026-11-20, Stage 2): "ATC-2508", "HOSPITALITY", "AUGUST 2025", "DECEMBER 2026", "11-12-2026". */
  atc?: string; department?: string; admittedOn?: string; completedOn?: string; graduatedOn?: string;
  /** Hours covered in Semester I and II, and the attachment's hours when it is on the Semester II page. */
  hours?: [number | null, number | null]; attachmentHours?: number | null;
  /** Printed beside the signatures: the date the transcript is printed, "20-11-2026". */
  printedOn?: string;
  /** The Individual Student Academic Transcript (Andy, 2026-12-28): course, level, academic year, admission date, who prepares it and section 5. */
  course?: string; level?: string; academicYear?: string; admissionDate?: string; preparedBy?: string; note?: TranscriptNote;
}

/** The figure a semester shows: its points, or a running figure while marks are still coming in. */
export const semesterPointsText = (sem: Pick<TranscriptSemester, 'points' | 'partial'>) => (sem.points != null ? sem.points.toFixed(2) : sem.partial != null ? `(${sem.partial.toFixed(2)}) so far` : '–');
/** A unit's grade on the transcript: the letter once its total is in. */
export const unitGradeText = (c: Pick<CourseLine, 'total'>, settings: Pick<ExamSettings, 'bands'>) => (c.total == null ? '–' : gradeFor(c.total, settings).grade);
/** What the transcript prints for a semester whose results came from the past-results upload (Stage 2, 4A). */
export const PAST_ONLY_NOTE = 'Unit grades held on the college file.';
export const SEAL_NOTE = ['This Transcript is issued without any alterations whatsoever and is only valid with the College Seal', 'Any queries relating to this document should be addressed to the Academic Registrar'];

/** One line of a units table on the transcript. */
export interface TranscriptUnitRow { no: number; code: string; unit: string; semester: string; applicability: string; marks: string; grade: string }
/** The transcript laid out once, for the PDF and the screen (Andy, 2026-12-28, 5A-7A). */
export interface TranscriptView {
  particulars: [string, string][];
  common: TranscriptUnitRow[];
  mainTitle: string; mainNote: string; main: TranscriptUnitRow[];
  summary: { period: string; units: string; average: string; grade: string }[];
  recommendation: [string, string][];
  prepared: { name: string; title: string }; approved: { name: string; title: string };
  grading: string;
}

const ROMAN = ['I', 'II'];
const marksText = (c: Pick<CourseLine, 'total' | 'partial' | 'complete'>) => (c.total != null && c.complete ? String(Math.round(c.total)) : c.partial != null ? `(${Math.round(c.partial)})` : '–');

export function transcriptView(t: Transcript, settings: ExamSettings): TranscriptView {
  const units = unitsWithDefaults(settings.units);
  const dept = t.department || t.programme;
  /** "All students", or "Hospitality students only" when the units list keeps a common unit for some. */
  const applies = (code: string) => {
    const u = units.find((x) => x.dept === 'common' && normCode(x.code) === normCode(code));
    return u?.only?.length ? `${u.only.map((d) => UNIT_DEPT_NAMES[d]).join(', ')} students only` : 'All students';
  };
  const lines = t.semesters.flatMap((s, si) => s.courses.map((c) => ({ c, si })));
  const row = ({ c, si }: { c: CourseLine; si: number }, i: number): TranscriptUnitRow => ({
    no: i + 1, code: c.code || '', unit: c.unitName || c.courseName, semester: ROMAN[si] ?? String(si + 1),
    applicability: c.common ? applies(c.code) : '', marks: marksText(c), grade: unitGradeText(c, settings),
  });
  const common = lines.filter((l) => l.c.common).map(row);
  const main = lines.filter((l) => !l.c.common).map(row);
  const done = (s: TranscriptSemester) => s.courses.filter((c) => c.complete).length;
  const summary = t.semesters.map((s, si) => ({
    period: `Semester ${ROMAN[si] ?? si + 1}`,
    units: s.courses.length ? `${done(s)} of ${s.courses.length}` : s.points != null ? PAST_ONLY_NOTE : '–',
    average: semesterPointsText(s), grade: s.points != null ? s.grade : '',
  }));
  const all = t.semesters.reduce((n, s) => n + s.courses.length, 0);
  summary.push({
    period: 'Overall', units: all ? `${t.semesters.reduce((n, s) => n + done(s), 0)} of ${all}` : '–',
    average: t.final.final == null ? '–' : t.final.final.toFixed(2), grade: t.final.complete ? `${t.final.letter} · ${t.final.grade}` : '',
  });
  const note = t.note ?? { performance: '', progression: '', eligibility: '', remarks: '' };
  const bands = [...settings.bands].sort((a, b) => b.min - a.min);
  return {
    particulars: [
      ['Student Name', t.name.toUpperCase()], ['Admission Number', t.admissionNo],
      ['Course', t.course || t.programme], ['Department', dept],
      ['Level', t.level || 'Certificate'], ['Academic Year', t.academicYear ?? ''],
      ['Date of Admission', t.admissionDate ?? ''], ['Transcript Reference', t.serial || t.atc || ''],
    ],
    common, main,
    mainTitle: `${dept.toUpperCase()} MAIN-COURSE UNITS`, mainNote: `For ${dept} students only.`,
    summary,
    recommendation: [['Overall Performance', note.performance], ['Academic Progression', note.progression], ['Examination Eligibility', note.eligibility], ['Departmental Remarks', note.remarks]],
    prepared: { name: t.preparedBy ?? '', title: `Head, ${dept} Department` },
    approved: { name: settings.registrarName?.trim() || settings.principalName, title: 'Principal / Academic Registrar' },
    grading: bands.map((b, i) => `${b.grade} ${Math.round(b.min)}-${i === 0 ? 100 : Math.round(bands[i - 1]!.min) - 1}`).join('   '),
  };
}

/**
 * The Individual Student Academic Transcript (Andy, 2026-12-28, 5A-8A), from his sample, in ADIA's navy and
 * gold with the crest: 1 student particulars, 2 common units, 3 the department's main-course units, each with
 * marks out of 100 and the grade, 4 the performance summary, 5 the Head of Department's recommendation and
 * 6 the authentication lines. One student per page (a second page only when the units run over), with the
 * serial number and QR check code, PROVISIONAL until every result is approved, and Powered by Insight-IQ.
 */
export async function transcriptsPdf(opts: { transcripts: Transcript[]; settings: ExamSettings; title: string }): Promise<File> {
  const { transcripts, settings, title } = opts;
  const pdf = await newPdf('a4');
  const QRCode = transcripts.some((t) => t.verify) ? (await import('qrcode')).default : null;
  const qrs = await Promise.all(transcripts.map((t) => (QRCode && t.verify ? QRCode.toDataURL(t.verify, { margin: 0, width: 260, errorCorrectionLevel: 'M' }) : Promise.resolve(''))));
  const w = pdf.internal.pageSize.getWidth();
  const h = pdf.internal.pageSize.getHeight();
  const img = await crestImage();
  const L = 14, R = w - 14;
  const BOTTOM = h - 33;

  transcripts.forEach((t, n) => {
    const v = transcriptView(t, settings);
    if (n > 0) pdf.addPage();
    let y = 0;
    const watermark = () => {
      if (!t.provisional) return;
      const G = (pdf as unknown as { GState: new (o: { opacity: number }) => unknown }).GState;
      const set = (o: number) => (pdf as unknown as { setGState: (g: unknown) => void }).setGState(new G({ opacity: o }));
      set(0.12);
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(78); pdf.setTextColor(179, 38, 30);
      pdf.text('PROVISIONAL', w / 2, h / 2 + 20, { align: 'center', angle: 30 });
      set(1);
    };
    const foot = (page: number) => {
      pdf.setDrawColor(...GOLD); pdf.setLineWidth(0.4); pdf.line(L, h - 30, R, h - 30);
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7); pdf.setTextColor(...GREY);
      const seal = 'Valid only with the College Seal. Any queries about this document go to the Academic Registrar.';
      if (qrs[n]) {
        pdf.addImage(qrs[n]!, 'PNG', L, h - 28, 15, 15);
        const how = `Serial ${t.serial} · Page ${page} · Scan to check this transcript is genuine, or open ${t.verify!.replace(/^https?:\/\//, '').replace(/\/[^/]+$/, '')} and enter ${t.serial} with the admission number. ${seal}`;
        pdf.text(pdf.splitTextToSize(how, R - L - 19) as string[], L + 19, h - 24);
      } else pdf.text(pdf.splitTextToSize(`Page ${page} · Computer-generated transcript. ${seal}`, R - L) as string[], L, h - 24);
      watermark();
    };
    const head = (first: boolean) => {
      pdf.setFillColor(...NAVY); pdf.rect(0, 0, w, first ? 29 : 16, 'F');
      pdf.setFillColor(...GOLD); pdf.rect(0, first ? 29 : 16, w, 1.4, 'F');
      if (first) {
        pdf.setFillColor(255, 255, 255); pdf.setDrawColor(...GOLD); pdf.setLineWidth(0.8);
        pdf.circle(25, 14.5, 10, 'FD');
        if (img) pdf.addImage(img, 'PNG', 18.5, 8, 13, 13);
        pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15);
        pdf.text('ADIA TRAINING CENTRE', 41, 11.5);
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7.8); pdf.setTextColor(220, 224, 235);
        pdf.text('P.O. Box 22870-00100 Nairobi  ·  +254 105 086 218  ·  info@adiaempowerment.org', 41, 16.8);
        pdf.setTextColor(...GOLD); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9); pdf.setCharSpace(1.1);
        pdf.text('INDIVIDUAL STUDENT ACADEMIC TRANSCRIPT', 41, 23.5);
        pdf.setCharSpace(0);
        y = 37;
      } else {
        pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10);
        pdf.text(`ADIA TRAINING CENTRE · ${t.name.toUpperCase()} · ${t.admissionNo} (continued)`, L, 10);
        y = 24;
      }
    };
    let page = 1;
    head(true);
    const room = (need: number) => {
      if (y + need <= BOTTOM) return;
      foot(page); pdf.addPage(); page += 1; head(false);
    };
    const section = (label: string, note?: string) => {
      room(16);
      pdf.setFillColor(...NAVY); pdf.rect(L, y - 4, R - L, 5.8, 'F');
      pdf.setFillColor(...GOLD); pdf.rect(L, y - 4, 1.4, 5.8, 'F');
      pdf.setTextColor(255, 255, 255); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8.6);
      pdf.text(label, L + 4, y);
      if (note) { pdf.setTextColor(...GOLD); pdf.setFont('helvetica', 'italic'); pdf.setFontSize(7.4); pdf.text(note, R - 2, y, { align: 'right' }); }
      y += 5.6;
    };
    /** A table: navy-on-gold header, light rows; columns as [title, x, width, align]. */
    const table = (cols: [string, number, number, 'left' | 'center'][], rows: string[][]) => {
      const head = () => {
        pdf.setFillColor(...GOLD_SOFT); pdf.rect(L, y - 3.3, R - L, 4.8, 'F');
        pdf.setTextColor(138, 109, 44); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(7.2);
        cols.forEach(([c, x, cw, a]) => pdf.text(c, a === 'center' ? x + cw / 2 : x + 1.5, y, { align: a }));
        y += 4.6;
      };
      head();
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.2);
      rows.forEach((r, i) => {
        if (y + 4.3 > BOTTOM) { room(99); head(); pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.2); }
        if (i % 2 === 1) { pdf.setFillColor(248, 249, 252); pdf.rect(L, y - 3.1, R - L, 4.3, 'F'); }
        pdf.setTextColor(...INK);
        cols.forEach(([, x, cw, a], k) => pdf.text(pdf.splitTextToSize(r[k] ?? '', cw - 2)[0] as string ?? '', a === 'center' ? x + cw / 2 : x + 1.5, y, { align: a }));
        y += 4.3;
      });
      pdf.setDrawColor(225, 228, 236); pdf.setLineWidth(0.2); pdf.line(L, y - 2.9, R, y - 2.9);
      y += 3.2;
    };

    // 1. Student particulars, two to a line.
    section('1. STUDENT PARTICULARS');
    const widths = [62, 42, 36, R - L - 140];
    v.particulars.forEach(([k, val], i) => {
      const x = L + widths.slice(0, i % 4).reduce((a, b) => a + b, 0);
      if (i % 4 === 0 && i > 0) y += 8.6;
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.3); pdf.setTextColor(138, 109, 44);
      pdf.text(k.toUpperCase(), x + 1.5, y);
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.8); pdf.setTextColor(...NAVY);
      pdf.text(pdf.splitTextToSize(val || '–', widths[i % 4]! - 3)[0] as string, x + 1.5, y + 4);
    });
    y += 11;

    // 2. Common units.
    section('2. COMMON UNITS', 'As they apply to this student\'s course');
    table([['Code', L, 20, 'left'], ['Unit', L + 20, 74, 'left'], ['Semester', L + 94, 20, 'center'], ['Applicability', L + 114, 36, 'left'], ['Marks /100', L + 150, 18, 'center'], ['Grade', L + 168, R - L - 168, 'center']],
      v.common.length ? v.common.map((r) => [r.code, r.unit, r.semester, r.applicability, r.marks, r.grade]) : [['', 'No common unit results yet.', '', '', '', '']]);

    // 3. The department's own units.
    section(`3. ${v.mainTitle}`, v.mainNote);
    table([['No.', L, 10, 'center'], ['Code', L + 10, 20, 'left'], ['Unit', L + 30, 100, 'left'], ['Semester', L + 130, 20, 'center'], ['Marks /100', L + 150, 18, 'center'], ['Grade', L + 168, R - L - 168, 'center']],
      v.main.length ? v.main.map((r) => [String(r.no), r.code, r.unit, r.semester, r.marks, r.grade]) : [['', '', 'No unit results yet.', '', '', '']]);

    // 4. Performance summary.
    section('4. ACADEMIC PERFORMANCE SUMMARY');
    table([['Period', L, 46, 'left'], ['Units completed', L + 46, 50, 'center'], ['Average mark', L + 96, 44, 'center'], ['Grade', L + 140, R - L - 140, 'center']],
      v.summary.map((r) => [r.period, r.units, r.average, r.grade]));
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7.4); pdf.setTextColor(...GREY);
    const extra = [t.nita ? `NITA: ${t.nita}` : '', t.attendance != null ? `Attendance: ${Math.round(t.attendance)}%` : '', `Grading: ${v.grading} (D and above passes)`].filter(Boolean).join('   ·   ');
    pdf.text(pdf.splitTextToSize(extra, R - L) as string[], L, y - 1.5); y += 4.5;

    // 5. Departmental recommendation: three dropdown answers on one line, the remarks under them.
    section('5. DEPARTMENTAL RECOMMENDATION');
    room(18);
    const third = (R - L) / 3;
    v.recommendation.slice(0, 3).forEach(([k, val], i) => {
      const x = L + i * third + 1.5;
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.3); pdf.setTextColor(138, 109, 44);
      pdf.text(k.toUpperCase(), x, y);
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.6); pdf.setTextColor(...INK);
      if (val) pdf.text(pdf.splitTextToSize(val, third - 4)[0] as string, x, y + 4.2);
      pdf.setDrawColor(200, 204, 214); pdf.setLineWidth(0.2); pdf.setLineDashPattern([0.8, 0.8], 0);
      pdf.line(x, y + 5.4, x + third - 5, y + 5.4);
      pdf.setLineDashPattern([], 0);
    });
    y += 10;
    const [rk, rv] = v.recommendation[3]!;
    const rl = rv ? (pdf.splitTextToSize(rv, R - L - 3) as string[]).slice(0, 3) : [''];
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.3); pdf.setTextColor(138, 109, 44);
    pdf.text(rk.toUpperCase(), L + 1.5, y);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.6); pdf.setTextColor(...INK);
    if (rv) pdf.text(rl, L + 1.5, y + 4.2);
    pdf.setDrawColor(200, 204, 214); pdf.setLineWidth(0.2); pdf.setLineDashPattern([0.8, 0.8], 0);
    pdf.line(L + 1.5, y + 5.4 + (rl.length - 1) * 3.8, R, y + 5.4 + (rl.length - 1) * 3.8);
    pdf.setLineDashPattern([], 0);
    y += 12 + (rl.length - 1) * 3.8;

    // 6. Authentication: prepared by, approved by and the stamp, side by side.
    section('6. AUTHENTICATION');
    room(24);
    const col = (x: number, label: string, who: { name: string; title: string }) => {
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.3); pdf.setTextColor(138, 109, 44);
      pdf.text(label, x, y);
      pdf.setFontSize(9); pdf.setTextColor(...NAVY);
      pdf.text(who.name || 'Name: ______________________', x, y + 4.4);
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7.8); pdf.setTextColor(...INK);
      pdf.text(pdf.splitTextToSize(who.title, third - 4)[0] as string, x, y + 8.4);
      pdf.text('Signature: ____________________', x, y + 14.5);
      pdf.text(`Date: ${t.printedOn ?? '____________'}`, x, y + 19.5);
    };
    col(L + 1.5, 'PREPARED BY', v.prepared);
    col(L + third + 1.5, 'APPROVED BY', v.approved);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(6.3); pdf.setTextColor(138, 109, 44);
    pdf.text('OFFICIAL STAMP', L + 2 * third + 1.5, y);
    pdf.setDrawColor(...GOLD); pdf.setLineWidth(0.3); pdf.setLineDashPattern([1, 1], 0);
    pdf.roundedRect(L + 2 * third + 1.5, y + 1.6, third - 3, 19, 2, 2, 'S');
    pdf.setLineDashPattern([], 0);
    y += 22;
    foot(page);
  });
  stampPoweredBy(pdf);
  const safe = (transcripts.length === 1 ? transcripts[0]!.name : title).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return new File([pdf.output('blob')], `Transcript-${safe}.pdf`, { type: 'application/pdf' });
}

/**
 * One course's marks sheet for the file (Andy, 2026-10-25, 8A): every student's CAT and Final marks, total
 * and grade, with signature lines for the trainer and the principal.
 */
export async function marksSheetPdf(opts: {
  courseName: string; programme: string; cohort: string; semester: string; teacherName: string; status: string;
  weights: ExamWeights; rows: { admissionNo: string; name: string; marks: StudentMarks | undefined; flag?: string }[]; settings: ExamSettings;
}): Promise<File> {
  const { weights, settings } = opts;
  const pdf = await newPdf('a4');
  const w = pdf.internal.pageSize.getWidth();
  const h = pdf.internal.pageSize.getHeight();
  const img = await crestImage();
  const used = EXAM_COMPONENTS.filter((c) => weights[c].wt > 0 && weights[c].max > 0);
  // Columns: No, Adm no, Name, each paper, Total, Grade.
  const paperX = (i: number) => 100 + i * 15;
  const totalX = paperX(used.length) + 2;
  const gradeX = totalX + 16;
  const head = () => {
    pdf.setFillColor(...NAVY);
    pdf.rect(0, 0, w, 36, 'F');
    pdf.setFillColor(...GOLD);
    pdf.rect(0, 36, w, 1.8, 'F');
    pdf.setFillColor(255, 255, 255);
    pdf.setDrawColor(...GOLD);
    pdf.setLineWidth(0.9);
    pdf.circle(26, 18, 12, 'FD');
    if (img) pdf.addImage(img, 'PNG', 18, 10, 16, 16);
    pdf.setTextColor(255, 255, 255);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(17);
    pdf.text('ADIA Training Centre', 44, 16);
    pdf.setTextColor(...GOLD);
    pdf.setFontSize(9);
    pdf.setCharSpace(1.6);
    pdf.text('MARKS SHEET', 44, 23);
    pdf.setCharSpace(0);
    pdf.setTextColor(220, 224, 235);
    pdf.setFont('helvetica', 'normal');
    pdf.text(`${opts.cohort} · ${opts.semester}`, 44, 29.5);
    let y = 46;
    pdf.setFillColor(...GOLD_SOFT);
    pdf.rect(14, y - 5, w - 28, 12, 'F');
    const who: [string, string][] = [['COURSE', opts.courseName], ['DEPARTMENT', opts.programme], ['TRAINER', opts.teacherName], ['STATUS', opts.status]];
    const cw = (w - 34) / 4;
    who.forEach(([k, v], i) => {
      const x = 18 + i * cw;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(6.5);
      pdf.setTextColor(138, 109, 44);
      pdf.text(k, x, y);
      pdf.setFontSize(9);
      pdf.setTextColor(...NAVY);
      pdf.text(pdf.splitTextToSize(v || '–', cw - 3)[0] as string, x, y + 4.2);
    });
    y += 13;
    pdf.setFillColor(...NAVY);
    pdf.rect(14, y - 4.5, w - 28, 7, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.5);
    pdf.setTextColor(255, 255, 255);
    pdf.text('No', 16, y); pdf.text('Adm no', 23, y); pdf.text('Name', 52, y);
    used.forEach((c, i) => { pdf.text(EXAM_COMPONENT_LABELS[c], paperX(i), y - 1.2); pdf.setFontSize(6); pdf.text(`/${weights[c].max}`, paperX(i), y + 1.6); pdf.setFontSize(7.5); });
    pdf.text('Total', totalX, y); pdf.text('Grade', gradeX, y);
    return y + 6.5;
  };
  let y = head();
  opts.rows.forEach((r, n) => {
    if (y > h - 52) { pdf.addPage(); y = head(); }
    const t = unitTotal(weights, r.marks, settings.passMark);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8.5);
    pdf.setTextColor(...INK);
    pdf.text(String(n + 1), 16, y);
    pdf.text(pdf.splitTextToSize(r.admissionNo || '–', 28)[0] as string, 23, y);
    pdf.text(pdf.splitTextToSize(r.name + (r.flag ? ` (${r.flag})` : ''), 46)[0] as string, 52, y);
    used.forEach((c, i) => pdf.text(fmt(r.marks?.[c] ?? null), paperX(i), y));
    pdf.setFont('helvetica', 'bold');
    pdf.text(t.exempt ? 'EX' : t.total != null ? String(t.total) : t.partial != null ? `(${t.partial})` : '–', totalX, y);
    pdf.setFont('helvetica', 'normal');
    pdf.text(t.exempt ? 'Exempt' : t.total == null ? '–' : gradeFor(t.total, settings).grade, gradeX, y);
    pdf.setDrawColor(229, 231, 235);
    pdf.setLineWidth(0.2);
    pdf.line(14, y + 2, w - 14, y + 2);
    y += 6;
  });
  pdf.setFontSize(7.5);
  pdf.setTextColor(...GREY);
  pdf.text(pdf.splitTextToSize(`ABS = absent (0). EX = exempt. A figure in brackets is a running total. Grades: ${bandsText(settings)}.`, w - 28) as string[], 14, y + 3);
  // Signatures.
  const sy = h - 30;
  pdf.setDrawColor(...GREY);
  pdf.setLineWidth(0.3);
  pdf.line(14, sy, 84, sy);
  pdf.line(w - 84, sy, w - 14, sy);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9);
  pdf.setTextColor(...NAVY);
  pdf.text(opts.teacherName, 14, sy + 5);
  pdf.text(settings.principalName, w - 84, sy + 5);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8);
  pdf.setTextColor(...GREY);
  pdf.text('Trainer · signature and date', 14, sy + 9.5);
  pdf.text(`${settings.principalTitle} · signature and date`, w - 84, sy + 9.5);
  pdf.setFillColor(...GOLD);
  pdf.rect(0, h - 4, w, 4, 'F');
  stampPoweredBy(pdf);
  const safe = `${opts.courseName}-${opts.cohort}`.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return new File([pdf.output('blob')], `Marks-sheet-${safe}.pdf`, { type: 'application/pdf' });
}
