import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../firebase';
import { formatDateKey } from '../../../functions/src/shared/datetime';
import { clockLabel, MEET_PASS_PERCENT } from '../../../functions/src/shared/classRegister';
import { RESULT_LABEL, wordsLabel, type ClassRecord } from '../../../functions/src/shared/classRecord';
import { downloadFile } from '../../lib/givingPdf';

type Progress = {
  church: string; programme: string; firstName: string; done: number; total: number; percent: number; graduated: boolean;
  classTime: string; next: { date: string; topic: string } | null;
  name?: string;
  classes?: ClassRecord[];
  topics: { name: string; label: string; planned: string | null; done: string | null; byHand: boolean; time?: { percent: number; part: boolean; from: string; to: string } | null }[];
};

/** A student's own progress (Andy, 2026-11-09, 5A): their %, what they have done and what is left. No sign-in. */
export function ClassProgressPage() {
  const { orgId = '', token = '' } = useParams();
  const [p, setP] = useState<Progress | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    httpsCallable<Record<string, unknown>, Progress>(functions, 'classRegister')({ action: 'progress', orgId, token })
      .then((r) => setP(r.data))
      .catch(() => setError('This progress link is not working. Please ask the class leader for a new one.'));
  }, [orgId, token]);

  if (error) return <div className="center-card welcome-card"><h1>My progress</h1><p>{error}</p></div>;
  if (!p) return <div className="splash" aria-busy="true"><span className="splash-mark" />Loading…</div>;
  const left = p.topics.filter((t) => !t.done);
  const data = p;
  async function saveTranscript() {
    const { studentTranscriptPdf } = await import('../../lib/classTranscript');
    downloadFile(await studentTranscriptPdf({
      church: data.church, programme: data.programme, name: data.name || data.firstName, done: data.done, total: data.total, percent: data.percent,
      classes: data.classes ?? [], topics: data.topics.map((t) => ({ name: t.name, done: t.done })),
    }));
  }
  const time = clockLabel(p.classTime);

  return (
    <div className="center-card welcome-card class-progress">
      <img src="/org/freedom-church-logo.png" alt="" width={72} height={72} />
      <h1>{p.firstName}'s {p.programme}</h1>
      <p className="class-pct">{p.percent}%</p>
      <span className="progress" aria-hidden="true"><span style={{ width: `${p.percent}%` }} /></span>
      <p className="muted">{p.done} of {p.total} topics done{p.graduated ? ' · Ready to graduate 🎓' : ''}</p>
      {p.next && !p.graduated && <p className="notice">Next class: <strong>{formatDateKey(p.next.date)}{time ? `, ${time}` : ''}</strong> · {p.next.topic}</p>}
      {left.length > 0 && !p.graduated && <p className="muted small">Missed a topic? Ask the class leader about a make-up class. Every topic is needed to graduate.</p>}
      {(p.classes?.length ?? 0) > 0 && (
        <section className="class-meet" aria-label="My class record">
          <h2>My class record</h2>
          {p.classes!.map((m) => {
            const here = m.result === 'present' || m.result === 'hand';
            return (
              <div key={m.eventId} className={m.late || m.result === 'part' ? 'class-meet-day late' : here ? 'class-meet-day' : 'class-meet-day away'}>
                <p className="class-meet-date"><strong>{formatDateKey(m.date)}</strong><span>{m.percent != null ? `${m.percent}% of the class` : RESULT_LABEL[m.result]}</span></p>
                <p className="muted small class-meet-topic">{m.topic}{m.percent != null ? ` · ${RESULT_LABEL[m.result]}` : ''}</p>
                {m.result !== 'absent' && (
                  <dl className="class-meet-grid">
                    {m.checkIn && <div><dt>Checked in</dt><dd>{m.checkIn}</dd></div>}
                    {m.words && <div><dt>Code words</dt><dd>{wordsLabel(m.words)}</dd></div>}
                    {m.from && <div><dt>First joined</dt><dd>{m.from}</dd></div>}
                    {m.to && <div><dt>Last left</dt><dd>{m.to}</dd></div>}
                    {m.minutes != null && <div><dt>Minutes</dt><dd>{m.minutes}</dd></div>}
                    {m.rejoins != null && <div><dt>Rejoins</dt><dd>{m.rejoins}</dd></div>}
                    <div><dt>Course covered</dt><dd>{m.course}%</dd></div>
                  </dl>
                )}
                {m.result === 'absent' && <p className="class-meet-note muted">We missed you. Ask about a make-up class.</p>}
                {m.late && <p className="class-meet-note">Below {MEET_PASS_PERCENT}%. Please be on time next time and stay to the end.</p>}
              </div>
            );
          })}
        </section>
      )}
      <ol className="class-topics">
        {p.topics.map((t) => (
          <li key={t.name} className={t.done ? 'done' : ''}>
            <span className="class-tick" aria-hidden="true">{t.done ? '✓' : ''}</span>
            <span>
              <strong>{t.name}</strong>
              <small className="muted">{t.done ? `Done ${formatDateKey(t.done)}${t.byHand ? ' (caught up)' : ''}` : t.planned ? `${t.label} · ${formatDateKey(t.planned)}` : 'Still to do'}</small>
            </span>
          </li>
        ))}
      </ol>
      <button type="button" className="btn" onClick={() => void saveTranscript()}>Save my transcript (PDF)</button>
      <p className="muted small">{p.church}</p>
    </div>
  );
}
