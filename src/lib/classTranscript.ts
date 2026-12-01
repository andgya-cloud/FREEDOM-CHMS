import { httpsCallable } from 'firebase/functions';
import writeXlsxFile from 'write-excel-file';
import { functions } from '../firebase';
import { formatDateKey } from '../../functions/src/shared/datetime';
import { POWERED_BY, stampPoweredBy } from '../../functions/src/shared/poweredBy';
import { RESULT_LABEL, wordsLabel, type ClassRecord, type StudentTranscript } from '../../functions/src/shared/classRecord';
import { MEET_PASS_PERCENT } from '../../functions/src/shared/classRegister';

/**
 * The class summary and each student's transcript (Andy, 2026-12-01, 4A+B 5B 6A): one PDF for the class with a page
 * per student, an Excel copy, and the WhatsApp message that sends each student their own transcript. No phone
 * numbers are printed; they are only used to send on WhatsApp (5B).
 */
export interface SummaryStudent {
  personId: string;
  phone: string;
  stopped: boolean;
  link: string;
  transcript: StudentTranscript;
}
export interface ClassSummary { eventId: string; date: string; topic: string; classTime: string; students: SummaryStudent[] }

export const loadClassSummary = (orgId: string, eventId: string) =>
  httpsCallable<Record<string, unknown>, ClassSummary>(functions, 'classRegister')({ action: 'classSummary', orgId, eventId }).then((r) => r.data);

/** This student's record at the class. */
export const recordAt = (t: StudentTranscript, eventId: string) => t.classes.find((c) => c.eventId === eventId) ?? null;

const attendedResult = (r: ClassRecord | null) => !!r && (r.result === 'present' || r.result === 'hand');

/** The class's totals for the top of the summary. */
export function classTotals(s: ClassSummary) {
  const recs = s.students.map((x) => recordAt(x.transcript, s.eventId));
  const pcts = recs.map((r) => r?.percent).filter((p): p is number => p != null);
  const froms = recs.map((r) => r?.from).filter(Boolean) as string[];
  return {
    onRegister: s.students.length,
    present: recs.filter(attendedResult).length,
    part: recs.filter((r) => r?.result === 'part').length,
    waiting: recs.filter((r) => r?.result === 'wait').length,
    absent: recs.filter((r) => !r || r.result === 'absent').length,
    average: pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null,
    late: recs.filter((r) => r?.late).length,
    inMeet: froms.length,
  };
}

const wordsCount = (w: ClassRecord['words']) => (w ? `${[w.start, w.check, w.end].filter(Boolean).length} of 3` : '-');
const pctText = (p: number | null) => (p == null ? '-' : `${p}%`);
const safe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

type Pdf = import('jspdf').jsPDF;
const GREEN: [number, number, number] = [31, 122, 77];
const GOLD: [number, number, number] = [176, 137, 52];
const INK: [number, number, number] = [30, 30, 30];
const MUTED: [number, number, number] = [110, 110, 110];

/** One student's transcript page (portrait), optionally with one class in focus. */
function drawStudent(pdf: Pdf, t: StudentTranscript, focus: string | null) {
  const W = pdf.internal.pageSize.getWidth();
  const x0 = 16;
  pdf.setFillColor(...GOLD); pdf.rect(0, 0, W, 4, 'F');
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9.5); pdf.setTextColor(...MUTED);
  pdf.text(`${t.church} · ${t.programme}`, x0, 15);
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(20); pdf.setTextColor(...INK);
  pdf.text(t.name, x0, 25);
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.setTextColor(...MUTED);
  pdf.text('Progress report and class transcript', x0, 31);

  // Course covered: the big number and a bar.
  let y = 42;
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(26); pdf.setTextColor(...GREEN);
  pdf.text(`${t.percent}%`, x0, y + 4);
  pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.setTextColor(...INK);
  pdf.text(`of the course covered · ${t.done} of ${t.total} topics done`, x0 + 32, y + 3);
  y += 9;
  pdf.setFillColor(232, 236, 233); pdf.roundedRect(x0, y, W - x0 * 2, 3.2, 1.6, 1.6, 'F');
  if (t.percent > 0) { pdf.setFillColor(...GREEN); pdf.roundedRect(x0, y, Math.max(3.2, (W - x0 * 2) * (t.percent / 100)), 3.2, 1.6, 1.6, 'F'); }
  y += 11;

  const rec = focus ? recordAt(t, focus) : t.classes[0] ?? null;
  if (rec) {
    // The class in focus, as a card of labelled boxes.
    const late = rec.late;
    pdf.setDrawColor(...(late ? GOLD : [210, 214, 220] as [number, number, number])); pdf.setLineWidth(0.4);
    const cardH = late ? 58 : 50;
    pdf.roundedRect(x0, y, W - x0 * 2, cardH, 3, 3, 'S');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(12); pdf.setTextColor(...INK);
    pdf.text(`${formatDateKey(rec.date)} · ${rec.topic}`, x0 + 5, y + 8, { maxWidth: W - x0 * 2 - 50 });
    pdf.setTextColor(...(attendedResult(rec) ? GREEN : GOLD));
    pdf.text(RESULT_LABEL[rec.result], W - x0 - 5, y + 8, { align: 'right' });
    const boxes: [string, string][] = [
      ['Checked in', rec.checkIn || '-'], ['Code words', wordsCount(rec.words)], ['First joined', rec.from || '-'],
      ['Last left', rec.to || '-'], ['Minutes', rec.minutes == null ? '-' : String(rec.minutes)], ['Attendance', pctText(rec.percent)],
      ['Rejoins', rec.rejoins == null ? '-' : String(rec.rejoins)], ['Course covered', `${rec.course}%`],
    ];
    const cols = 4, bw = (W - x0 * 2 - 10) / cols;
    boxes.forEach(([label, value], i) => {
      const bx = x0 + 5 + (i % cols) * bw, by = y + 16 + Math.floor(i / cols) * 16;
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...MUTED);
      pdf.text(label, bx, by);
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(13); pdf.setTextColor(...INK);
      pdf.text(value, bx, by + 6.5);
    });
    if (late) {
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(...GOLD);
      pdf.text(`Below ${MEET_PASS_PERCENT}%. Please be on time next time and stay to the end.`, x0 + 5, y + cardH - 6);
    }
    y += cardH + 10;
  }

  // Every class so far.
  pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11); pdf.setTextColor(...INK);
  pdf.text('All classes', x0, y); y += 6;
  const cx = [x0, x0 + 26, x0 + 100, x0 + 140, x0 + 162];
  pdf.setFontSize(8); pdf.setTextColor(...MUTED);
  ['Date', 'Topic', 'Result', 'Meet', 'Course'].forEach((h, i) => pdf.text(h, cx[i]!, y));
  y += 2; pdf.setDrawColor(210, 214, 220); pdf.line(x0, y, W - x0, y); y += 4.5;
  const H = pdf.internal.pageSize.getHeight();
  for (const c of t.classes) {
    if (y > H - 20) break;
    pdf.setFont('helvetica', c.eventId === rec?.eventId ? 'bold' : 'normal'); pdf.setFontSize(8.5); pdf.setTextColor(...INK);
    pdf.text(formatDateKey(c.date), cx[0]!, y);
    pdf.text((pdf.splitTextToSize(c.topic, 72) as string[])[0] ?? '', cx[1]!, y);
    pdf.setTextColor(...(attendedResult(c) ? GREEN : c.result === 'absent' ? MUTED : GOLD));
    pdf.text(c.result === 'hand' ? 'Present' : RESULT_LABEL[c.result], cx[2]!, y);
    pdf.setTextColor(...INK);
    pdf.text(pctText(c.percent), cx[3]!, y);
    pdf.text(`${c.course}%`, cx[4]!, y);
    y += 5.6;
  }
}

/** The class summary page(s), landscape: totals, then one row per student A to Z. */
function drawSummary(pdf: Pdf, s: ClassSummary, church: string, programme: string) {
  const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
  const x0 = 10;
  const tot = classTotals(s);
  const head = () => {
    pdf.setFillColor(...GOLD); pdf.rect(0, 0, W, 3.5, 'F');
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15); pdf.setTextColor(...INK);
    pdf.text(`${programme} · class summary`, x0, 14);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9.5); pdf.setTextColor(...MUTED);
    pdf.text(`${church} · ${formatDateKey(s.date)} · ${s.topic} · ${s.classTime}`, x0, 20);
  };
  head();
  // Totals.
  const boxes: [string, string][] = [
    ['On the register', String(tot.onRegister)], ['Present', String(tot.present)], ['Part of the class', String(tot.part)],
    ['Absent', String(tot.absent)], ['Waiting', String(tot.waiting)], ['Average in Meet', tot.average == null ? '-' : `${tot.average}%`],
  ];
  const bw = (W - x0 * 2) / boxes.length;
  boxes.forEach(([label, value], i) => {
    const bx = x0 + i * bw;
    pdf.setFillColor(246, 244, 238); pdf.roundedRect(bx + 1, 25, bw - 2, 16, 2, 2, 'F');
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...MUTED); pdf.text(label, bx + 4, 30.5);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(14); pdf.setTextColor(...INK); pdf.text(value, bx + 4, 38);
  });
  const cols: [string, number][] = [['#', 8], ['Student', 60], ['Result', 44], ['Checked in', 20], ['Code words', 20], ['First joined', 20], ['Last left', 18], ['Minutes', 16], ['Attendance', 20], ['Rejoins', 15], ['Course', 16]];
  const header = (y: number) => {
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8); pdf.setTextColor(...INK);
    let x = x0; for (const [h, w] of cols) { pdf.text(h, x + 1, y); x += w; }
    pdf.setDrawColor(200, 200, 200); pdf.line(x0, y + 2, W - x0, y + 2);
    return y + 6.5;
  };
  let y = header(49);
  s.students.forEach((st, n) => {
    if (y > H - 16) { pdf.addPage('a4', 'landscape'); head(); y = header(28); }
    const r = recordAt(st.transcript, s.eventId);
    if (n % 2 === 0) { pdf.setFillColor(246, 244, 238); pdf.rect(x0, y - 3.8, W - x0 * 2, 5.6, 'F'); }
    const cells = [String(n + 1), st.transcript.name, r ? RESULT_LABEL[r.result] : 'Absent', r?.checkIn || '-', wordsCount(r?.words ?? null), r?.from || '-', r?.to || '-',
      r?.minutes == null ? '-' : String(r.minutes), pctText(r?.percent ?? null), r?.rejoins == null ? '-' : String(r.rejoins), `${st.transcript.percent}%`];
    let x = x0;
    cells.forEach((c, i) => {
      const [, w] = cols[i]!;
      pdf.setFont('helvetica', i === 1 ? 'bold' : 'normal'); pdf.setFontSize(8.3);
      pdf.setTextColor(...(i === 2 ? (attendedResult(r) ? GREEN : r?.result === 'absent' || !r ? MUTED : GOLD) : i === 8 && r?.late ? GOLD : INK));
      pdf.text((pdf.splitTextToSize(c, w - 2) as string[])[0] ?? '', x + 1, y);
      x += w;
    });
    y += 5.6;
  });
  if (tot.late) {
    if (y > H - 20) { pdf.addPage('a4', 'landscape'); head(); y = 30; }
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.5); pdf.setTextColor(...GOLD);
    pdf.text(`${tot.late} below ${MEET_PASS_PERCENT}% in the Meet: asked to be on time next time.`, x0, y + 4);
  }
}

/** The class summary, then a page for each student (4A and B). */
export async function classSummaryPdf(s: ClassSummary, church: string, programme: string): Promise<File> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  drawSummary(pdf, s, church, programme);
  for (const st of s.students) { pdf.addPage('a4', 'portrait'); drawStudent(pdf, st.transcript, s.eventId); }
  stampPoweredBy(pdf);
  return new File([pdf.output('blob')], `${safe(programme)}-class-summary-${s.date}.pdf`, { type: 'application/pdf' });
}

/** One student's own transcript, from their progress page. */
export async function studentTranscriptPdf(t: StudentTranscript): Promise<File> {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  drawStudent(pdf, t, null);
  stampPoweredBy(pdf);
  return new File([pdf.output('blob')], `${safe(t.name)}-${safe(t.programme)}-transcript.pdf`, { type: 'application/pdf' });
}

type Cell = { value: string | number | null; type?: StringConstructor | NumberConstructor; fontWeight?: 'bold' } | null;
const tx = (value: string): Cell => ({ value, type: String });
const bx = (value: string): Cell => ({ value, type: String, fontWeight: 'bold' });
const nx = (value: number | null): Cell => (value == null ? tx('') : { value, type: Number });

/** The same summary as Excel, one row per student. */
export async function classSummaryExcel(s: ClassSummary, church: string, programme: string): Promise<File> {
  const tot = classTotals(s);
  const sheet: Cell[][] = [
    [bx(`${church} · ${programme} class summary · ${formatDateKey(s.date)}`)], [tx(`${s.topic} · ${s.classTime}`)],
    [tx(`On the register ${tot.onRegister} · Present ${tot.present} · Part ${tot.part} · Absent ${tot.absent} · Waiting ${tot.waiting}${tot.average == null ? '' : ` · Average in Meet ${tot.average}%`}`)], [],
    ['Student', 'Result', 'Checked in', 'Code words', 'First joined', 'Last left', 'Minutes', 'Attendance %', 'Rejoins', 'Course covered %', 'Topics done'].map(bx),
    ...s.students.map((st) => {
      const r = recordAt(st.transcript, s.eventId);
      return [tx(st.transcript.name), tx(r ? RESULT_LABEL[r.result] : 'Absent'), tx(r?.checkIn ?? ''), tx(wordsLabel(r?.words ?? null)), tx(r?.from ?? ''), tx(r?.to ?? ''),
        nx(r?.minutes ?? null), nx(r?.percent ?? null), nx(r?.rejoins ?? null), nx(st.transcript.percent), tx(`${st.transcript.done} of ${st.transcript.total}`)];
    }),
    [], [tx(POWERED_BY)],
  ];
  const blob = await writeXlsxFile(sheet as never, { columns: [30, 24, 11, 11, 12, 10, 9, 13, 9, 16, 12].map((width) => ({ width })) } as never) as unknown as Blob;
  return new File([blob], `${safe(programme)}-class-summary-${s.date}.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/** The WhatsApp message with the student's own transcript link (6A). */
export function transcriptMessage(st: SummaryStudent, eventId: string, programme: string, link: string): string {
  const t = st.transcript;
  const first = t.name.split(' ')[0] ?? t.name;
  const r = recordAt(t, eventId);
  const lines = [`Hello ${first}, here is your ${programme} report for ${r ? formatDateKey(r.date) : 'the last class'}${r?.topic ? ` (${r.topic})` : ''}.`, ''];
  if (!r || r.result === 'absent') lines.push('We missed you at this class. Ask us about a make-up class so you can catch up.');
  else {
    lines.push(`• Result: ${RESULT_LABEL[r.result]}`);
    if (r.checkIn) lines.push(`• Checked in: ${r.checkIn}`);
    if (r.words) lines.push(`• Code words: ${wordsLabel(r.words)}`);
    if (r.from && r.to) lines.push(`• In the Meet: ${r.from} to ${r.to}${r.minutes != null ? `, ${r.minutes} min` : ''}`);
    if (r.percent != null) lines.push(`• Attendance: ${r.percent}%`);
    if (r.rejoins != null) lines.push(`• Rejoins: ${r.rejoins}`);
    if (r.late) lines.push('', `You were below ${MEET_PASS_PERCENT}%. Please be on time next time and stay to the end.`);
  }
  lines.push('', `Course covered: ${t.percent}% (${t.done} of ${t.total} topics).`);
  if (link) lines.push('', `Your full transcript (you can save it as a PDF): ${link}`);
  return lines.join('\n');
}
