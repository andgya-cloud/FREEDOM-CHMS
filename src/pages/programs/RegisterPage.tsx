import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../../state/AuthContext';
import { useOrg, type Organization } from '../../state/OrgContext';
import { usePeople, type Person } from '../../state/PeopleContext';
import { useToast } from '../../state/ToastContext';
import { useEnrollments, useProgramMarks, usePrograms, useProgramSessions, type Enrollment, type Program } from '../../state/usePrograms';
import {
  APP_URL, blankStudentsExcel, handMark, importStudents, keepStudent, markFromList, meetNames, okMark, readTableFile, saveMeetList, progressLinks, readStudentsFile, registerExcel, registerPdf, removeStudent, tickTopic,
  type GridRow, type ListPick, type StudentImportRow,
} from '../../lib/classRegister';
import { downloadFile } from '../../lib/givingPdf';
import { classSummaryExcel, classSummaryPdf, classTotals, loadClassSummary, recordAt, transcriptMessage, type ClassSummary } from '../../lib/classTranscript';
import { RESULT_LABEL } from '../../../functions/src/shared/classRecord';
import { friendlyError } from '../../lib/errors';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { attended } from '../../../functions/src/shared/attendance';
import { canKeepAccounts } from '../../../functions/src/shared/permissions';
import { formatDateKey, localDateKey } from '../../../functions/src/shared/datetime';
import { formatPhone, normalizePhone } from '../../../functions/src/shared/phone';
import { whatsappLink } from '../../../functions/src/shared/followups';
import { coverage, type Coverage } from '../../../functions/src/shared/programs';
import { matchList, type ListMatch } from '../../../functions/src/shared/classList';
import { meetPercent, readMeetList, type MeetPerson } from '../../../functions/src/shared/meetList';
import type { AttendanceMark, ChurchEvent } from '../../state/useAttendance';
import {
  classMinutes, clockLabel, F252_GRADUATION, F252_ID, HAND_MINUTES, MEET_PASS_PERCENT, minutesLabel, groupReminderText, missedText, nextPlanned, percentOf, progressPath, reminderText,
} from '../../../functions/src/shared/classRegister';

/** class = green dot; fresh = ticked by hand in the last 5 minutes (H); hand = topic ticked done with no class (H). */
type Cell = 'class' | 'fresh' | 'hand' | 'part' | 'wait' | null;
interface Row { enrollment: Enrollment; person: Person; progress: Coverage; cells: Cell[]; notes: string[]; parts: (number | null)[] }

/**
 * The class register (Andy, 2026-11-09, 3A-7A): a row per student, a tick per topic, their %, who still needs
 * which topics, the "check these" list of people who joined by scanning, the WhatsApp reminders and the downloads.
 */
export function RegisterPage() {
  const { orgId = '', programId = '' } = useParams();
  const { organizations } = useOrg();
  const org = organizations.find((o) => o.id === orgId);
  const { programs, loading } = usePrograms(orgId);
  const program = programs.find((p) => p.id === programId);
  if (!org || !program) return <div className="page narrow"><p><Link to="/programs">← Programmes</Link></p><p>{loading ? 'Loading…' : 'This programme was not found.'}</p></div>;
  return <Register org={org} program={program} />;
}

function Register({ org, program }: { org: Organization; program: Program }) {
  const { can, profile } = useAuth();
  const keeper = canKeepAccounts(profile);
  const toast = useToast();
  // The clock, so an H turns into a green dot after 5 minutes on its own (Andy, 2026-12-01, 2A).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNowMs(Date.now()), 15_000); return () => window.clearInterval(t); }, []);
  const { byId } = usePeople();
  const { enrollments } = useEnrollments(org.id, { programId: program.id });
  const { sessions } = useProgramSessions(org.id, program.id);
  const marks = useProgramMarks(org.id, program.id);
  const [tick, setTick] = useState<{ row: Row; topicIndex: number } | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const today = localDateKey(new Date(), org.timeZone);
  const topics = program.topics;
  const canWrite = can('programs.write');
  const graduation = program.id === F252_ID ? F252_GRADUATION : null;

  useEffect(() => { progressLinks(org.id, program.id).then(setLinks).catch(() => undefined); }, [org.id, program.id, enrollments.length]);

  const topicEvents = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const s of sessions) for (const t of s.topicIds ?? []) map.set(t, (map.get(t) ?? new Set()).add(s.id));
    return map;
  }, [sessions]);

  const rows: Row[] = useMemo(() => enrollments
    .filter((e) => e.status !== 'dropped')
    .map((e) => {
      const person = byId(e.personId);
      if (!person) return null;
      const progress = coverage(topics, program.completionRule, sessions, marks.filter((m) => m.personId === e.personId), e.manualTopics);
      const viaClass = coverage(topics, program.completionRule, sessions, marks.filter((m) => m.personId === e.personId));
      const mine = marks.filter((m) => m.personId === e.personId && !m.deletedAt);
      // Time in the Google Meet (2026-11-24): "Part" under 75%, "?" checked in but not seen in Meet.
      const markFor = (topicId: string) => mine.find((m) => topicEvents.get(topicId)?.has(m.eventId) && (m.meet || m.needsOk));
      const fresh = (topicId: string) => mine.some((m) => topicEvents.get(topicId)?.has(m.eventId) && attended(m.status) && m.handAt
        && nowMs - m.handAt.toMillis() < HAND_MINUTES * 60_000);
      const cells: Cell[] = topics.map((t) => {
        if (viaClass.covered.has(t.id)) return fresh(t.id) ? 'fresh' : 'class';
        if (progress.covered.has(t.id)) return 'hand';
        const m = markFor(t.id);
        return m?.needsOk ? 'wait' : m?.part ? 'part' : null;
      });
      const notes = topics.map((t) => {
        const m = markFor(t.id);
        if (m?.needsOk) return 'checked in, but not seen in the Meet list';
        return m?.meet ? `in class ${m.meet.join != null && m.meet.leave != null ? `${minutesLabel(m.meet.join)} to ${minutesLabel(m.meet.leave)}, ` : ''}${m.meet.percent}%` : '';
      });
      const parts = topics.map((t) => markFor(t.id)?.meet?.percent ?? null);
      return { enrollment: e, person, progress, cells, notes, parts };
    })
    .filter((r): r is Row => r !== null)
    // A to Z, so ticking one student never moves anyone else (Andy, 2026-12-01, 1A).
    .sort((a, b) => a.person.fullName.localeCompare(b.person.fullName)), [enrollments, byId, topics, program.completionRule, sessions, marks, topicEvents, nowMs]);

  const grid: GridRow[] = rows.map((r) => ({ name: r.person.fullName, phone: formatPhone(r.person.phone), cells: r.cells.map((c) => (c === 'class' || c === 'fresh' ? 'class' : c === 'hand' ? c : null)), done: r.progress.count }));
  const toCheck = rows.filter((r) => r.enrollment.selfAdded);
  const notDone = rows.filter((r) => r.progress.count < topics.length);
  const graduated = rows.length - notDone.length;

  async function download(kind: 'pdf' | 'xlsx') {
    try {
      downloadFile(kind === 'pdf' ? await registerPdf(org, program, grid, today, graduation) : await registerExcel(org, program, grid, today));
    } catch (err) {
      toast.show(friendlyError(err));
    }
  }

  // The class a topic was taught at: the latest one up to today.
  const classFor = (topicId: string) => sessions.filter((e) => !e.deletedAt && e.date <= today && (e.topicIds ?? []).includes(topicId))
    .sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
  const tickCell = tick ? tick.row.cells[tick.topicIndex] ?? null : null;
  const tickTopicName = tick ? topics[tick.topicIndex]?.name ?? '' : '';
  // For a dot or a fresh H: the class they were marked at (it may be a make-up class).
  const attendedAt = (personId: string, topicId: string) => sessions.find((e) => (e.topicIds ?? []).includes(topicId)
    && marks.some((m) => m.personId === personId && m.eventId === e.id && !m.deletedAt && attended(m.status))) ?? null;
  const tickClass = tick ? ((tickCell === 'class' || tickCell === 'fresh') ? attendedAt(tick.row.person.id, topics[tick.topicIndex]!.id) : classFor(topics[tick.topicIndex]!.id)) : null;
  const tickKind: 'present' | 'undoFresh' | 'absent' | 'undoHand' | 'done' =
    tickCell === 'class' ? 'absent' : tickCell === 'fresh' ? 'undoFresh' : tickCell === 'hand' ? 'undoHand' : tickClass ? 'present' : 'done';

  function doTick() {
    if (!tick) return;
    const t = topics[tick.topicIndex]!;
    const name = tick.row.person.fullName;
    const fail = (err: unknown) => toast.show(friendlyError(err));
    if (tickKind === 'undoHand' || tickKind === 'done') {
      tickTopic(org.id, tick.row.enrollment.id, t.id, tickKind === 'undoHand' ? null : today).catch(fail);
      toast.show(tickKind === 'undoHand' ? `Tick taken back for ${name}` : `${t.name} ticked for ${name}`);
    } else if (tickClass) {
      const present = tickKind === 'present';
      handMark(org.id, tickClass.id, tick.row.person.id, t.id, present).catch(fail);
      toast.show(present ? `${name} marked present. It turns green in ${HAND_MINUTES} minutes.` : `${name} marked absent for ${formatDateKey(tickClass.date)}`);
    }
    setTick(null);
  }

  return (
    <div className="page fin-wide">
      <p><Link to={`/programs/${org.id}/${program.id}`}>← {program.name}</Link></p>
      <div className="person-head">
        <div>
          <h1>{program.name} register</h1>
          <p className="muted">{rows.length} students · {graduated} at 100%{graduation ? ` · Graduation ${formatDateKey(graduation)}` : ''}</p>
        </div>
        <div className="cleanup-head-actions">
          {can('attendance.write') && <Link className="btn btn-primary" to={`/class-qr/${org.id}/${program.id}`}>Class check-in</Link>}
          <button type="button" className="btn" onClick={() => void download('pdf')}>PDF</button>
          <button type="button" className="btn" onClick={() => void download('xlsx')}>Excel</button>
        </div>
      </div>

      {can('attendance.write') && <ClassChecks org={org} rows={rows} sessions={sessions} marks={marks} today={today} />}

      {toCheck.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Check these</h2><span className="muted small">Joined by scanning the QR code</span></div>
          <ul className="row-list">
            {toCheck.map((r) => (
              <li key={r.enrollment.id} className="row">
                <span className="row-main">
                  <Link className="row-title" to={`/people/${r.person.id}`}>{r.person.fullName}</Link>
                  <span className="row-detail">{formatPhone(r.person.phone)} · joined {formatDateKey(r.enrollment.enrolledDate)}</span>
                </span>
                {canWrite && (
                  <span className="cleanup-head-actions">
                    <button type="button" className="btn btn-quiet" onClick={() => void removeStudent(org.id, r.enrollment.id).catch((err) => toast.show(friendlyError(err)))}>Remove</button>
                    <button type="button" className="btn" onClick={() => void keepStudent(org.id, r.enrollment.id).catch((err) => toast.show(friendlyError(err)))}>OK</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>Register</h2>
          <span className="muted small"><span className="reg-dot" /> at class · <span className="reg-hand">H</span> ticked by hand (turns green after {HAND_MINUTES} minutes) · <span className="reg-hand">40</span> part of the class (%) · <span className="reg-hand">?</span> waiting for your OK{canWrite ? ' · tap a box to tick' : ''}</span>
        </div>
        {rows.length === 0 ? <p className="muted">No students yet.</p> : (
          <div className="reg-scroll">
            <table className="reg-grid">
              <thead>
                <tr>
                  <th className="reg-name">Student</th>
                  {topics.map((t, i) => <th key={t.id} title={t.name}>{i + 1}</th>)}
                  <th>%</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.enrollment.id}>
                    <th className="reg-name" scope="row">{r.person.fullName}</th>
                    {r.cells.map((c, i) => (
                      <td key={topics[i]!.id}>
                        <button type="button" className={`reg-cell ${c === 'fresh' ? 'hand' : c ?? ''}`} disabled={!canWrite || (c === 'class' && !keeper)}
                          title={`${topics[i]!.name}${c === 'class' ? ': at class' : c === 'fresh' ? ': ticked by hand, turns green in a few minutes' : c === 'hand' ? ': ticked by hand' : c === 'part' ? ': part of the class' : ''}${r.notes[i] ? ` (${r.notes[i]})` : ''}`}
                          aria-label={`${r.person.fullName}, ${topics[i]!.name}: ${c === 'class' ? 'done at class' : c === 'fresh' || c === 'hand' ? 'ticked by hand' : c === 'part' ? `part of the class, ${r.parts[i]}%` : c === 'wait' ? 'waiting for your OK' : 'not yet'}`}
                          onClick={() => setTick({ row: r, topicIndex: i })}>
                          {c === 'class' ? <span className="reg-dot" /> : c === 'hand' || c === 'fresh' ? 'H' : c === 'part' ? `${r.parts[i] ?? ''}` : c === 'wait' ? '?' : ''}
                        </button>
                      </td>
                    ))}
                    <td className="reg-pct">{percentOf(r.progress.count, topics.length)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <details className="fold">
          <summary>Topics 1 to {topics.length}</summary>
          <ol className="plain small">
            {topics.map((t) => {
              const p = program.plan?.find((x) => x.topicId === t.id);
              return <li key={t.id}>{t.name}{p ? <span className="muted"> · {formatDateKey(p.date)}</span> : null}</li>;
            })}
          </ol>
        </details>
      </section>

      {notDone.length > 0 && (
        <section className="card">
          <details className="fold">
            <summary><strong>Still to do before graduation</strong> <span className="muted">({notDone.length} students)</span></summary>
            <ul className="plain">
              {notDone.map((r) => (
                <li key={r.enrollment.id}>
                  <strong>{r.person.fullName}</strong> <span className="muted small">· {topics.length - r.progress.count} left: {topics.filter((_, i) => !r.cells[i]).map((t) => t.name).join(', ')}</span>
                </li>
              ))}
            </ul>
          </details>
        </section>
      )}

      {can('attendance.write') && <ClassSummaryCard org={org} program={program} sessions={sessions} today={today} />}

      <Reminders org={org} program={program} rows={rows} links={links} today={today} marks={marks} />

      {canWrite && can('attendance.write') && <MeetUpload org={org} program={program} rows={rows} sessions={sessions} today={today} />}

      {canWrite && can('attendance.write') && <MarkFromList org={org} program={program} rows={rows} sessions={sessions} today={today} />}

      {canWrite && <AddStudents org={org} program={program} />}

      <ConfirmDialog
        open={!!tick}
        title={{ present: 'Mark present?', undoFresh: 'Take the tick back?', absent: 'Mark absent?', undoHand: 'Take the tick back?', done: 'Tick this topic as done?' }[tickKind]}
        body={tick ? {
          present: `${tick.row.person.fullName} will be marked present at the class on ${tickClass ? formatDateKey(tickClass.date) : ''} (${tickTopicName}). Only this student changes. It shows H for ${HAND_MINUTES} minutes, then a green dot.`,
          undoFresh: `${tick.row.person.fullName} goes back to not marked for "${tickTopicName}".`,
          absent: `${tick.row.person.fullName} will be marked absent for "${tickTopicName}"${tickClass ? ` on ${formatDateKey(tickClass.date)}` : ''}. Only this student changes.`,
          undoHand: `${tick.row.person.fullName} will no longer have "${tickTopicName}" done.`,
          done: `Mark "${tickTopicName}" as done for ${tick.row.person.fullName}, for a special case such as catching up another way. This topic has no class yet.`,
        }[tickKind] : ''}
        confirmLabel={{ present: 'Mark present', undoFresh: 'Take back', absent: 'Mark absent', undoHand: 'Take back', done: 'Tick as done' }[tickKind]}
        danger={tickKind === 'absent' || tickKind === 'undoFresh' || tickKind === 'undoHand'}
        onConfirm={doTick}
        onCancel={() => setTick(null)}
      />
    </div>
  );
}

/**
 * The class summary (Andy, 2026-12-01, 4A+B 5B 6A): pick a class, download one PDF (the summary, then a page per
 * student) or Excel, and send each student their own transcript on WhatsApp.
 */
function ClassSummaryCard({ org, program, sessions, today }: { org: Organization; program: Program; sessions: ChurchEvent[]; today: string }) {
  const toast = useToast();
  const classes = useMemo(() => sessions.filter((s) => !s.deletedAt && s.date <= today).sort((a, b) => b.date.localeCompare(a.date)), [sessions, today]);
  const [eventId, setEventId] = useState('');
  const ev = classes.find((s) => s.id === eventId) ?? classes[0];
  const [summary, setSummary] = useState<ClassSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open || !ev) return;
    let stop = false;
    setSummary(null);
    setBusy(true);
    loadClassSummary(org.id, ev.id).then((s) => { if (!stop) setSummary(s); }).catch((err) => toast.show(friendlyError(err))).finally(() => { if (!stop) setBusy(false); });
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ev?.id, org.id]);

  async function download(kind: 'pdf' | 'xlsx') {
    if (!summary) return;
    try { downloadFile(kind === 'pdf' ? await classSummaryPdf(summary, org.name, program.name) : await classSummaryExcel(summary, org.name, program.name)); }
    catch (err) { toast.show(friendlyError(err)); }
  }
  const send = (st: ClassSummary['students'][number]) => {
    if (!summary) return;
    window.open(whatsappLink(st.phone, transcriptMessage(st, summary.eventId, program.name, `${APP_URL}${st.link}`)), '_blank', 'noopener');
    setSent((x) => new Set(x).add(`${summary.eventId}_${st.personId}`));
  };

  if (!classes.length) return null;
  const tot = summary ? classTotals(summary) : null;
  return (
    <section className="card">
      <details className="fold" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary><strong>Class summary and transcripts</strong> <span className="muted">· PDF, Excel and WhatsApp</span></summary>
        <div className="stack">
          <label className="field">
            <span>Which class</span>
            <select value={ev?.id ?? ''} onChange={(e) => setEventId(e.target.value)}>
              {classes.map((s) => <option key={s.id} value={s.id}>{formatDateKey(s.date)} · {s.name}</option>)}
            </select>
          </label>
          {busy && <p className="muted">Getting the class ready…</p>}
          {summary && tot && (
            <>
              <p><strong>{tot.present} present</strong> · {tot.part} part · {tot.absent} absent{tot.waiting ? ` · ${tot.waiting} waiting` : ''}{tot.average != null ? ` · average in Meet ${tot.average}%` : ''}</p>
              <div className="cleanup-head-actions class-actions">
                <button type="button" className="btn btn-primary" onClick={() => void download('pdf')}>Download PDF</button>
                <button type="button" className="btn" onClick={() => void download('xlsx')}>Excel</button>
              </div>
              <p className="muted small">The PDF has the class summary, then one page for each student. Send each student their own transcript on WhatsApp: the link opens their progress page, where they can save it as a PDF.</p>
              <ul className="row-list">
                {summary.students.map((st) => {
                  const r = recordAt(st.transcript, summary.eventId);
                  const key = `${summary.eventId}_${st.personId}`;
                  return (
                    <li key={st.personId} className="row">
                      <span className="row-main">
                        <span className="row-title">{st.transcript.name}</span>
                        <span className={`row-detail${r?.late ? ' reg-hand' : ''}`}>
                          {r ? RESULT_LABEL[r.result] : 'Absent'}{r?.percent != null ? ` · ${r.percent}%` : ''}{r?.from && r.to ? ` · ${r.from} to ${r.to}` : ''} · course {st.transcript.percent}%
                        </span>
                      </span>
                      {!st.phone ? <span className="muted small">No phone</span> : st.stopped ? <span className="muted small">Stopped WhatsApp</span> : (
                        <button type="button" className={`btn ${sent.has(key) ? 'btn-quiet' : ''}`} onClick={() => send(st)}>{sent.has(key) ? 'Sent ✓' : 'Send'}</button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </details>
    </section>
  );
}

/** Monday and Wednesday WhatsApp messages (6A): tap Send for each person, or copy one message to the class group. */
function Reminders({ org, program, rows, links, today, marks }: { org: Organization; program: Program; rows: Row[]; links: Record<string, string>; today: string; marks: { eventId: string; personId: string; status: string; deletedAt: unknown }[] }) {
  const toast = useToast();
  const [sent, setSent] = useState<Set<string>>(new Set());
  const plan = program.plan ?? [];
  if (!plan.length) return null;
  const time = clockLabel(program.classStart);
  const next = nextPlanned(plan, today);
  const last = [...plan].sort((a, b) => b.date.localeCompare(a.date)).find((p) => p.date < today || (p.date === today && marks.some((m) => m.eventId.startsWith(`${today}_${program.id}_`))));
  const topicName = (id: string) => program.topics.find((t) => t.id === id)?.name ?? '';
  const linkFor = (r: Row) => (links[r.enrollment.id] ? `${APP_URL}${progressPath(org.id, links[r.enrollment.id]!)}` : '');
  const reachable = rows.filter((r) => (r.person.whatsapp || r.person.phone) && !r.person.whatsappConsent?.stoppedAt && r.progress.count < program.topics.length);
  const first = (r: Row) => r.person.fullName.split(' ')[0] ?? r.person.fullName;
  const when = (date: string) => (date === today ? 'today' : `on ${formatDateKey(date)}`);
  const missed = last ? reachable.filter((r) => !marks.some((m) => m.personId === r.person.id && !m.deletedAt && attended(m.status) && m.eventId.startsWith(`${last.date}_${program.id}_`))) : [];

  const send = (r: Row, text: string, key: string) => {
    window.open(whatsappLink(r.person.whatsapp || r.person.phone || '', text), '_blank', 'noopener');
    setSent((s) => new Set(s).add(key));
  };
  const copyGroup = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast.show('Copied. Paste it in the class WhatsApp group.'); }
    catch { window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener'); }
  };

  return (
    <section className="card">
      <h2>WhatsApp reminders</h2>
      {next && (
        <details className="fold">
          <summary><strong>Before the class</strong> <span className="muted">· {formatDateKey(next.date)}: {topicName(next.topicId)}</span></summary>
          <button type="button" className="btn" onClick={() => void copyGroup(groupReminderText(program.name, when(next.date), topicName(next.topicId), time))}>Copy one message for the class group</button>
          <ul className="row-list">
            {reachable.map((r) => {
              const key = `next_${r.enrollment.id}`;
              return (
                <li key={key} className="row">
                  <span className="row-main"><span className="row-title">{r.person.fullName}</span><span className="row-detail">{percentOf(r.progress.count, program.topics.length)}%</span></span>
                  <button type="button" className={`btn ${sent.has(key) ? 'btn-quiet' : ''}`} onClick={() => send(r, reminderText(first(r), program.name, when(next.date), topicName(next.topicId), time, r.progress.count, program.topics.length, linkFor(r)), key)}>
                    {sent.has(key) ? 'Sent ✓' : 'Send'}
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {last && (
        <details className="fold">
          <summary><strong>We missed you</strong> <span className="muted">· {formatDateKey(last.date)}: {missed.length} missed</span></summary>
          {missed.length === 0 ? <p className="muted">Everyone was there.</p> : (
            <ul className="row-list">
              {missed.map((r) => {
                const key = `missed_${r.enrollment.id}`;
                return (
                  <li key={key} className="row">
                    <span className="row-main"><span className="row-title">{r.person.fullName}</span><span className="row-detail">{percentOf(r.progress.count, program.topics.length)}%</span></span>
                    <button type="button" className={`btn ${sent.has(key) ? 'btn-quiet' : ''}`} onClick={() => send(r, missedText(first(r), program.name, formatDateKey(last.date), topicName(last.topicId), r.progress.count, program.topics.length, linkFor(r)), key)}>
                      {sent.has(key) ? 'Sent ✓' : 'Send'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      )}
    </section>
  );
}

/**
 * Add students from a list (Andy, 2026-11-09, 1A-5A): Excel, CSV or PDF. The list shows first so names and numbers
 * can be fixed and anyone unticked (2A); a number that is not right is flagged, and the person is still added (5A).
 */
function AddStudents({ org, program }: { org: Organization; program: Program }) {
  const toast = useToast();
  const [rows, setRows] = useState<(StudentImportRow & { on: boolean })[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ added: number; enrolled: number; already: number; problems: string[] } | null>(null);
  const chosen = rows?.filter((r) => r.on && r.name.trim()) ?? [];
  const badPhone = (p: string) => !!p.trim() && !normalizePhone(p);

  async function pick(file: File | undefined) {
    if (!file) return;
    setResult(null);
    setBusy(true);
    try {
      const found = await readStudentsFile(file);
      if (!found.length) throw new Error('No students found in this file.');
      setRows(found.map((r) => ({ ...r, on: true })));
    } catch (err) { toast.show(friendlyError(err)); }
    finally { setBusy(false); }
  }
  const edit = (i: number, change: Partial<StudentImportRow & { on: boolean }>) => setRows((rs) => rs?.map((r, j) => (j === i ? { ...r, ...change } : r)) ?? null);
  async function add() {
    if (!chosen.length) return;
    setBusy(true);
    try { setResult(await importStudents(org.id, program.id, chosen.map(({ on: _on, ...r }) => r))); setRows(null); }
    catch (err) { toast.show(friendlyError(err)); }
    finally { setBusy(false); }
  }
  async function blank() {
    try { downloadFile(await blankStudentsExcel(program.name)); } catch (err) { toast.show(friendlyError(err)); }
  }

  return (
    <section className="card">
      <details className="fold" open={rows || result ? true : undefined}>
        <summary><strong>Add students from a list</strong> <span className="muted">· Excel or PDF</span></summary>
        <p className="muted small">The list needs a Name column; Phone, Email, Preferred contact and Message are used if there. Anyone already in People is matched by phone or email, not added twice.</p>
        <div className="cleanup-head-actions class-actions">
          <label className="btn btn-primary">
            {busy && !rows ? 'Reading…' : 'Choose Excel or PDF file'}
            <input type="file" className="visually-hidden" accept=".xlsx,.csv,.pdf,application/pdf" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          <button type="button" className="btn btn-quiet" onClick={() => void blank()}>Download blank Excel</button>
        </div>
        {rows && (
          <div className="stack">
            <p><strong>{rows.length} found.</strong> Check them, fix anything wrong, untick anyone to leave out.</p>
            <div className="reg-scroll">
              <table className="reg-grid import-check">
                <thead><tr><th /><th className="reg-name">Name</th><th>Phone</th><th>Email</th></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className={r.on ? '' : 'muted'}>
                      <td><input type="checkbox" checked={r.on} aria-label={`Add ${r.name}`} onChange={(e) => edit(i, { on: e.target.checked })} /></td>
                      <td><input value={r.name} maxLength={120} onChange={(e) => edit(i, { name: e.target.value })} aria-label="Name" /></td>
                      <td>
                        <input type="tel" value={r.phone} maxLength={30} className={badPhone(r.phone) ? 'input-bad' : ''} onChange={(e) => edit(i, { phone: e.target.value })} aria-label="Phone" />
                        {badPhone(r.phone) && <small className="error">Number not right</small>}
                      </td>
                      <td className="small">{r.email}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="cleanup-head-actions">
              <button type="button" className="btn btn-quiet" onClick={() => setRows(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy || !chosen.length} onClick={() => void add()}>{busy ? 'Adding…' : `Add and enrol ${chosen.length} students`}</button>
            </div>
          </div>
        )}
        {result && (
          <div className="notice">
            <p><strong>{result.enrolled} enrolled</strong> ({result.added} new in People){result.already ? `, ${result.already} were already enrolled` : ''}.</p>
            {result.problems.map((p) => <p key={p} className="small">{p}</p>)}
          </div>
        )}
      </details>
    </section>
  );
}

type Choice = '' | 'new' | 'skip' | string;

/**
 * Mark a class from a list of names (Andy, 2026-11-23, 5A): upload the attendance list (PDF, Excel or CSV), check
 * how each name was matched, and save once. Sure names are matched on their own; a guess waits for the leader to
 * pick; a new name is added to People and the programme, present at this class and absent for the ones before.
 */
function MarkFromList({ org, program, rows, sessions, today }: {
  org: Organization; program: Program; rows: Row[]; sessions: { date: string; deletedAt?: unknown }[]; today: string;
}) {
  const toast = useToast();
  const dates = useMemo(() => [...new Set([...(program.plan ?? []).map((p) => p.date), ...sessions.filter((s) => !s.deletedAt).map((s) => s.date)])]
    .filter((d) => d <= today).sort().reverse(), [program.plan, sessions, today]);
  const [date, setDate] = useState('');
  const [list, setList] = useState<(ListMatch & { pick: Choice })[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ present: number; already: number; added: number; absent: number; problems: string[] } | null>(null);
  const day = date || dates[0] || '';
  const students = useMemo(() => rows.map((r) => ({ id: r.person.id, name: r.person.fullName })).sort((a, b) => a.name.localeCompare(b.name)), [rows]);
  const nameOf = (id: string) => students.find((s) => s.id === id)?.name ?? '';
  const topicOn = (d: string) => {
    const p = program.plan?.find((x) => x.date === d);
    return p ? program.topics.find((t) => t.id === p.topicId)?.name ?? '' : '';
  };

  async function pick(file: File | undefined) {
    if (!file) return;
    setResult(null);
    setBusy(true);
    try {
      const found = (await readStudentsFile(file)).map((r) => r.name).filter(Boolean);
      if (!found.length) throw new Error('No names found in this file.');
      setList(matchList(found, students).map((m) => ({ ...m, pick: m.repeat ? 'skip' : m.status === 'found' ? m.personId! : m.status === 'new' ? 'new' : '' })));
    } catch (err) { toast.show(friendlyError(err)); }
    finally { setBusy(false); }
  }
  const choose = (i: number, pick: Choice) => setList((l) => l?.map((m, j) => (j === i ? { ...m, pick } : m)) ?? null);

  const waiting = list?.filter((m) => m.pick === '').length ?? 0;
  const picked = list?.filter((m) => m.pick && m.pick !== 'skip' && m.pick !== 'new').map((m) => m.pick) ?? [];
  const present = new Set(picked).size;
  const newOnes = list?.filter((m) => m.pick === 'new').length ?? 0;
  const firstAt = (i: number) => list!.findIndex((m) => m.pick === list![i]!.pick) < i;

  async function save() {
    if (!list || waiting) return;
    setBusy(true);
    try {
      const picks: ListPick[] = list.filter((m) => m.pick && m.pick !== 'skip').map((m) => (m.pick === 'new' ? { name: m.name } : { personId: m.pick }));
      setResult(await markFromList(org.id, program.id, day, picks));
      setList(null);
    } catch (err) { toast.show(friendlyError(err)); }
    finally { setBusy(false); }
  }

  return (
    <section className="card">
      <details className="fold" open={list || result ? true : undefined}>
        <summary><strong>Mark a class from a list</strong> <span className="muted">· PDF or Excel of names</span></summary>
        <p className="muted small">For a class marked on paper or from the Meet attendance. Names are matched to the register; you check them and save once. Someone new is added to the programme, present at this class and absent for the classes before it.</p>
        {dates.length === 0 ? <p className="muted">No classes yet.</p> : (
          <div className="stack">
            <label className="field">
              <span>Which class</span>
              <select value={day} onChange={(e) => { setDate(e.target.value); setResult(null); }}>
                {dates.map((d) => <option key={d} value={d}>{formatDateKey(d)}{topicOn(d) ? ` · ${topicOn(d)}` : ''}</option>)}
              </select>
            </label>
            <div className="cleanup-head-actions class-actions">
              <label className="btn btn-primary">
                {busy && !list ? 'Reading…' : 'Choose the list'}
                <input type="file" className="visually-hidden" accept=".xlsx,.csv,.pdf,application/pdf" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
            </div>
          </div>
        )}
        {list && (
          <div className="stack">
            <p><strong>{list.length} names.</strong> {waiting ? `Please choose who ${waiting === 1 ? 'this one is' : `these ${waiting} are`} (marked “Please check”).` : 'All checked.'}</p>
            <div className="reg-scroll">
              <table className="reg-grid import-check">
                <thead><tr><th className="reg-name">On the list</th><th>Who it is</th><th /></tr></thead>
                <tbody>
                  {list.map((m, i) => (
                    <tr key={i} className={m.pick === 'skip' ? 'muted' : ''}>
                      <td className="reg-name">{m.name}</td>
                      <td>
                        <select value={m.pick} aria-label={`Who ${m.name} is`} className={m.pick === '' ? 'input-bad' : ''} onChange={(e) => choose(i, e.target.value)}>
                          <option value="" disabled>Choose…</option>
                          {m.maybe.length > 0 && (
                            <optgroup label="Likely">
                              {m.maybe.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}
                            </optgroup>
                          )}
                          <optgroup label="Not on the register">
                            <option value="new">Add as a new student: {m.name}</option>
                            <option value="skip">Leave out</option>
                          </optgroup>
                          <optgroup label="Everyone on the register">
                            {students.filter((s) => !m.maybe.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                          </optgroup>
                        </select>
                      </td>
                      <td className="small">
                        {m.pick === '' ? <span className="error">Please check</span>
                          : m.repeat && m.pick === 'skip' ? <span className="muted">Same name as above</span>
                            : m.pick !== 'new' && m.pick !== 'skip' && firstAt(i) ? <span className="muted">Same person as above, counted once</span>
                              : m.pick === 'new' ? <span>New</span>
                                : m.status === 'found' && m.pick === m.personId ? <span className="muted">✓ Found</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="cleanup-head-actions">
              <button type="button" className="btn btn-quiet" onClick={() => setList(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy || waiting > 0 || present + newOnes === 0} onClick={() => void save()}>
                {busy ? 'Saving…' : `Save: ${present + newOnes} present on ${formatDateKey(day)}${newOnes ? ` (${newOnes} new)` : ''}`}
              </button>
            </div>
          </div>
        )}
        {result && (
          <div className="notice">
            <p><strong>{result.present} marked present</strong> on {formatDateKey(day)}{result.already ? `, ${result.already} were already marked` : ''}.</p>
            {result.added > 0 && <p className="small">{result.added} added to the programme{result.absent ? `, and marked absent for ${result.absent === result.added ? 'the class' : 'the classes'} before` : ''}.</p>}
            {result.problems.map((p) => <p key={p} className="small">{p}</p>)}
          </div>
        )}
      </details>
    </section>
  );
}

/**
 * Checks after an online class (Andy, 2026-11-24, 5A): check-ins not seen on the Google Meet list wait for the
 * leader's OK, students who missed a later code word, and phones the check-in turned away.
 */
function ClassChecks({ org, rows, sessions, marks, today }: {
  org: Organization; rows: Row[]; sessions: ChurchEvent[]; marks: (AttendanceMark & { id: string })[]; today: string;
}) {
  const toast = useToast();
  const nameOf = (personId: string) => rows.find((r) => r.person.id === personId)?.person.fullName ?? 'Someone';
  // The latest class with something to look at.
  const recent = sessions.filter((s) => s.date <= today).slice(0, 3);
  const items = recent.map((s) => {
    const mine = marks.filter((m) => m.eventId === s.id && !m.deletedAt);
    const waiting = mine.filter((m) => m.needsOk);
    // Words are only asked on the online link, so only self check-ins are looked at.
    const missed = mine.filter((m) => m.method === 'self' && m.online && attended(m.status) && (!m.words?.check || !m.words?.end) && !m.meet)
      .map((m) => ({ m, what: [!m.words?.check && 'check word', !m.words?.end && 'last word'].filter(Boolean).join(' and ') }));
    return { s, waiting, missed: s.date === today ? [] : missed, flags: s.checkFlags ?? [] };
  }).filter((x) => x.waiting.length || x.missed.length || x.flags.length);
  if (!items.length) return null;

  const decide = (eventId: string, personId: string, ok: boolean) =>
    okMark(org.id, eventId, personId, ok).then(() => toast.show(ok ? `${nameOf(personId)} counted` : `${nameOf(personId)} not counted`)).catch((err) => toast.show(friendlyError(err)));

  return (
    <section className="card">
      <div className="card-head"><h2>Class checks</h2><span className="muted small">From the code words and the Google Meet list</span></div>
      {items.map(({ s, waiting, missed, flags }) => (
        <div key={s.id} className="stack">
          <h3 className="small">{formatDateKey(s.date)}</h3>
          {waiting.length > 0 && (
            <>
              <p className="small"><strong>Checked in, but not on the Meet list.</strong> Not counted until you say OK.</p>
              <ul className="row-list">
                {waiting.map((m) => (
                  <li key={m.id} className="row">
                    <span className="row-main"><span className="row-title">{nameOf(m.personId)}</span></span>
                    <span className="cleanup-head-actions">
                      <button type="button" className="btn btn-quiet" onClick={() => void decide(s.id, m.personId, false)}>Not counted</button>
                      <button type="button" className="btn" onClick={() => void decide(s.id, m.personId, true)}>OK, count</button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {missed.length > 0 && (
            <p className="small"><strong>Missed a code word:</strong> {missed.map(({ m, what }) => `${nameOf(m.personId)} (${what})`).join(', ')}. Upload the Meet list to see their time in class.</p>
          )}
          {flags.length > 0 && (
            <ul className="plain small">{flags.map((f) => <li key={f.at + f.text}>⚠️ {f.text}</li>)}</ul>
          )}
        </div>
      ))}
    </section>
  );
}

type MeetChoice = '' | 'new' | 'skip' | string;

/**
 * The Google Meet list after class (Andy, 2026-11-24, 3A 4A 5A 6A): the Meet Attendance extension's Excel or CSV.
 * Each Meet name is matched to a student (names matched before are remembered, so "Samsung A12" is Jidraph every
 * week), the time in class is worked out, and Save marks the class: 75% or more counts the topic.
 */
function MeetUpload({ org, program, rows, sessions, today }: { org: Organization; program: Program; rows: Row[]; sessions: ChurchEvent[]; today: string }) {
  const toast = useToast();
  const classes = sessions.filter((s) => s.date <= today);
  const [eventId, setEventId] = useState('');
  const ev = classes.find((s) => s.id === eventId) ?? classes[0];
  const [list, setList] = useState<(MeetPerson & { pick: MeetChoice; how: string; maybe: string[] })[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ present: number; part: number; added: number; waiting: number } | null>(null);
  const { start, end } = classMinutes(program);
  const students = useMemo(() => rows.map((r) => ({ id: r.person.id, name: r.person.fullName })).sort((a, b) => a.name.localeCompare(b.name)), [rows]);
  const nameOf = (id: string) => students.find((s) => s.id === id)?.name ?? '';

  async function pick(file: File | undefined) {
    if (!file || !ev) return;
    setResult(null);
    setBusy(true);
    try {
      const people = readMeetList(await readTableFile(file), start, end);
      if (!people.length) throw new Error('No names found in this file.');
      const known = await meetNames(org.id).catch(() => ({} as Record<string, string>));
      const knownByLower = new Map(Object.entries(known).map(([n, id]) => [n.toLowerCase(), id]));
      const matched = matchList(people.map((p) => p.name), students);
      setList(people.map((p, i) => {
        const remembered = knownByLower.get(p.name.toLowerCase());
        const m = matched[i]!;
        if (remembered === 'skip') return { ...p, pick: 'skip', how: 'Not a student before', maybe: m.maybe };
        if (remembered && students.some((s) => s.id === remembered)) return { ...p, pick: remembered, how: 'Remembered', maybe: m.maybe };
        if (m.status === 'found') return { ...p, pick: m.personId!, how: 'Found', maybe: m.maybe };
        return { ...p, pick: '', how: '', maybe: m.maybe };
      }));
    } catch (err) { toast.show(friendlyError(err)); }
    finally { setBusy(false); }
  }
  const choose = (i: number, pick: MeetChoice) => setList((l) => l?.map((m, j) => (j === i ? { ...m, pick, how: '' } : m)) ?? null);
  const waiting = list?.filter((m) => m.pick === '').length ?? 0;

  async function save() {
    if (!list || waiting || !ev) return;
    setBusy(true);
    try {
      const r = await saveMeetList(org.id, ev.id, list.map((m) => ({
        name: m.name, personId: m.pick === 'new' || m.pick === 'skip' ? '' : m.pick, newName: m.pick === 'new', skip: m.pick === 'skip',
        minutes: m.minutes, join: m.join, leave: m.leave, percent: m.percent ?? null, rejoins: m.rejoins ?? null,
      })));
      setResult(r);
      setList(null);
    } catch (err) { toast.show(friendlyError(err)); }
    finally { setBusy(false); }
  }

  if (!classes.length) return null;
  return (
    <section className="card">
      <details className="fold" open={list || result ? true : undefined}>
        <summary><strong>Google Meet list</strong> <span className="muted">· PDF, Excel or CSV from Meet Attendance</span></summary>
        <p className="muted small">After class, save the list from the Meet Attendance extension (PDF, Excel or CSV) and upload it here. The PDF's own minutes and percent are used; {MEET_PASS_PERCENT}% or more counts the topic. Names you match are remembered for next time.</p>
        <div className="stack">
          <label className="field">
            <span>Which class</span>
            <select value={ev?.id ?? ''} onChange={(e) => { setEventId(e.target.value); setResult(null); setList(null); }}>
              {classes.map((s) => <option key={s.id} value={s.id}>{formatDateKey(s.date)} · {s.name}{s.meetList ? ' · list uploaded' : ''}</option>)}
            </select>
          </label>
          <div className="cleanup-head-actions class-actions">
            <label className="btn btn-primary">
              {busy && !list ? 'Reading…' : 'Choose the Meet file'}
              <input type="file" className="visually-hidden" accept=".xlsx,.csv,text/csv,.pdf,application/pdf" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </div>
        </div>
        {list && (
          <div className="stack">
            <p><strong>{list.length} names on the Meet list.</strong> {waiting ? `Please choose who ${waiting === 1 ? 'this one is' : `these ${waiting} are`}: a student, a new student, or not a student (you, a guest).` : 'All matched.'}</p>
            <div className="reg-scroll">
              <table className="reg-grid import-check">
                <thead><tr><th className="reg-name">In the Meet as</th><th>Time</th><th>Who it is</th><th /></tr></thead>
                <tbody>
                  {list.map((m, i) => {
                    const pct = m.percent ?? meetPercent(m.minutes, start, end);
                    return (
                      <tr key={i} className={m.pick === 'skip' ? 'muted' : ''}>
                        <td className="reg-name">{m.name}</td>
                        <td className={pct >= MEET_PASS_PERCENT ? 'small' : 'small reg-hand'}>
                          {m.join != null && m.leave != null ? `${minutesLabel(m.join)} to ${minutesLabel(m.leave)} · ` : ''}{m.minutes} min · {pct}%{m.rejoins ? ` · rejoined ${m.rejoins}` : ''}
                        </td>
                        <td>
                          <select value={m.pick} aria-label={`Who ${m.name} is`} className={m.pick === '' ? 'input-bad' : ''} onChange={(e) => choose(i, e.target.value)}>
                            <option value="" disabled>Choose…</option>
                            {m.maybe.length > 0 && <optgroup label="Likely">{m.maybe.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}</optgroup>}
                            <optgroup label="Not on the register">
                              <option value="new">Add as a new student: {m.name}</option>
                              <option value="skip">Not a student (me, a guest)</option>
                            </optgroup>
                            <optgroup label="Everyone on the register">
                              {students.filter((s) => !m.maybe.includes(s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </optgroup>
                          </select>
                        </td>
                        <td className="small">{m.pick === '' ? <span className="error">Please choose</span> : <span className="muted">{m.how}</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="cleanup-head-actions">
              <button type="button" className="btn btn-quiet" onClick={() => setList(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={busy || waiting > 0} onClick={() => void save()}>{busy ? 'Saving…' : `Save the ${ev ? formatDateKey(ev.date) : ''} class`}</button>
            </div>
          </div>
        )}
        {result && (
          <div className="notice">
            <p><strong>{result.present} counted</strong> ({MEET_PASS_PERCENT}% or more of the class){result.part ? `, ${result.part} part of the class (topic still open)` : ''}.</p>
            {result.added > 0 && <p className="small">{result.added} added to the programme.</p>}
            {result.waiting > 0 && <p className="small">{result.waiting} checked in but are not on the Meet list: see Class checks at the top to OK them.</p>}
          </div>
        )}
      </details>
    </section>
  );
}
