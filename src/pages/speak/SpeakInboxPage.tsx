import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useOrg } from '../../state/OrgContext';
import { useIsAndy } from '../../lib/andy';
import { localDateKey } from '../../../functions/src/shared/datetime';
import { monthLabel, monthSummary, speakMonths, SPEAK_STATUSES, TEXT_MAX, typeLabel, type SpeakStatus, type SpeakSummary } from '../../../functions/src/shared/speakUp';
import {
  deleteReport, loadInbox, loadReport, loadReportFile, replyToReport, setReportStatus, speakError, speakLink, type ReportDetail,
} from '../../lib/speakUp';
import './speak.css';

const when = (iso: string) => new Date(iso).toLocaleString('en-KE', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * Speak up inbox (Andy, 2026-12-16, 3B): only Andy and Doreen read the anonymous reports from ADIA, the church and
 * the Hope Centre. A report about a reader shows to Andy only (4A).
 */
export function SpeakInboxPage() {
  const { id } = useParams();
  if (id) return <ReportPage id={id} />;
  return <Inbox />;
}

function Inbox() {
  const [rows, setRows] = useState<SpeakSummary[] | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'reports' | 'summary' | 'links'>('reports');
  const [show, setShow] = useState<'open' | 'urgent' | 'resolved' | 'all'>('open');
  const [place, setPlace] = useState('');

  useEffect(() => { loadInbox().then(setRows, (err) => setError(speakError(err))); }, []);

  const places = useMemo(() => [...new Set((rows ?? []).map((r) => r.orgName))].sort(), [rows]);
  const shown = (rows ?? []).filter((r) =>
    (!place || r.orgName === place)
    && (show === 'all' || (show === 'resolved' ? r.status === 'resolved' : r.status !== 'resolved' && (show !== 'urgent' || r.urgent))));

  return (
    <div className="page narrow speak-inbox">
      <h1>🛡 Speak up</h1>
      <p className="muted">Anonymous reports from ADIA, Freedom Church and the Hope Centre. Only you and {useIsAndy() ? 'Doreen' : 'Mr Andrew'} read them.</p>
      <div className="chips">
        <button type="button" className={`chip ${tab === 'reports' ? 'chip-on' : ''}`} onClick={() => setTab('reports')}>Reports</button>
        <button type="button" className={`chip ${tab === 'summary' ? 'chip-on' : ''}`} onClick={() => setTab('summary')}>Monthly summary</button>
        <button type="button" className={`chip ${tab === 'links' ? 'chip-on' : ''}`} onClick={() => setTab('links')}>Links and QR codes</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {tab === 'links' && <Links />}
      {tab === 'summary' && rows && <Summary rows={rows} />}
      {tab === 'reports' && (
        <>
          <div className="speak-filters">
            <select value={show} onChange={(e) => setShow(e.target.value as typeof show)} aria-label="Which reports">
              <option value="open">Not yet resolved</option>
              <option value="urgent">Urgent</option>
              <option value="resolved">Resolved</option>
              <option value="all">All reports</option>
            </select>
            {places.length > 1 && (
              <select value={place} onChange={(e) => setPlace(e.target.value)} aria-label="Place">
                <option value="">All places</option>
                {places.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            )}
          </div>
          {!rows && !error && <p className="muted">Loading…</p>}
          {rows && !shown.length && <p className="muted">No reports here.</p>}
          {shown.length > 0 && (
            <ul className="link-list">
              {shown.map((r) => (
                <li key={r.id}>
                  <Link to={`/speak-up/${r.id}`}>
                    <span className="link-title">
                      {r.urgent && <span className="badge badge-warn">URGENT</span>} {r.unread && <span className="badge speak-new">New</span>} {r.ref} · {typeLabel(r.type)}
                    </span>
                    <span className="link-detail">{r.orgName} · {when(r.createdAt)} · <span className={`speak-st-text-${r.status}`}>{SPEAK_STATUSES.find((s) => s.id === r.status)?.label}</span></span>
                    <span className="link-detail speak-preview">{r.preview || 'Photos only'}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** 10A: what came in each month, so the team sees what needs improving. */
function Summary({ rows }: { rows: SpeakSummary[] }) {
  const thisMonth = localDateKey().slice(0, 7);
  const months = speakMonths(rows, thisMonth);
  const [month, setMonth] = useState(thisMonth);
  const s = monthSummary(rows, month);
  const List = ({ title, items }: { title: string; items: { label: string; count: number }[] }) => (
    <div className="card">
      <strong>{title}</strong>
      {items.length ? <table className="speak-table"><tbody>{items.map((i) => <tr key={i.label}><td>{i.label}</td><td>{i.count}</td></tr>)}</tbody></table> : <p className="muted">None</p>}
    </div>
  );
  return (
    <div className="speak-summary">
      <select value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
        {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
      </select>
      <p><strong>{s.total}</strong> {s.total === 1 ? 'report' : 'reports'} in {monthLabel(month)}{s.urgent ? `, ${s.urgent} urgent` : ''}.</p>
      {s.total > 0 && (
        <>
          <List title="By type" items={s.byType} />
          <List title="By place" items={s.byPlace} />
          <List title="Progress" items={s.byStatus} />
        </>
      )}
    </div>
  );
}

/** The link and QR code for each place, to print or share (1A). */
function Links() {
  const { organizations } = useOrg();
  const places = organizations.filter((o) => ['college', 'church_campus', 'ministry'].includes(o.type) && !o.training);
  const [qr, setQr] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState('');
  useEffect(() => {
    let live = true;
    void import('qrcode').then(async ({ default: QRCode }) => {
      const out: Record<string, string> = {};
      for (const o of places) out[o.id] = await QRCode.toDataURL(speakLink(o.id), { margin: 1, width: 360, errorCorrectionLevel: 'M' });
      if (live) setQr(out);
    });
    return () => { live = false; };
  }, [places.map((o) => o.id).join(',')]);
  return (
    <div className="speak-links">
      <p className="muted">Anyone can open these links. No sign-in, and no name is asked. Print the QR code for notice boards, or share the link on WhatsApp.</p>
      {places.map((o) => {
        const link = speakLink(o.id);
        const words = `Speak up at ${o.name}: report misconduct, an incident, a worry or an idea. You do not give your name. ${link}`;
        return (
          <div key={o.id} className="card">
            <strong>{o.name}</strong>
            {qr[o.id] && <img src={qr[o.id]} alt={`QR code for ${o.name}`} className="speak-qr" />}
            <code className="speak-link">{link}</code>
            <div className="chips">
              <button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(link).then(() => setCopied(o.id)); }}>{copied === o.id ? 'Copied' : 'Copy link'}</button>
              <a className="btn" href={`https://wa.me/?text=${encodeURIComponent(words)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a>
              {qr[o.id] && <a className="btn" href={qr[o.id]} download={`Speak-up-QR-${o.name.replace(/[^\w]+/g, '-')}.png`}>Download QR</a>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ReportPage({ id }: { id: string }) {
  const isAndy = useIsAndy();
  const navigate = useNavigate();
  const [r, setR] = useState<ReportDetail | null>(null);
  const [error, setError] = useState('');
  const [reply, setReply] = useState('');
  const [status, setStatus] = useState<SpeakStatus>('received');
  const [outcome, setOutcome] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<Record<string, string>>({});
  const [sureDelete, setSureDelete] = useState(false);

  const load = () => loadReport(id).then((d) => { setR(d); setStatus(d.status); setOutcome(d.outcome); }, (err) => setError(speakError(err)));
  useEffect(() => { void load(); }, [id]);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(''); setNote('');
    try { await fn(); await load(); setNote(done); } catch (err) { setError(speakError(err)); } finally { setBusy(false); }
  };
  const send = (e: FormEvent) => { e.preventDefault(); if (reply.trim()) void run(() => replyToReport(id, reply).then(() => setReply('')), 'Reply sent. The reporter sees it with their code.'); };
  const save = (e: FormEvent) => { e.preventDefault(); void run(() => setReportStatus(id, status, outcome), 'Saved.'); };
  const openFile = async (key: string) => {
    if (files[key]) { window.open(files[key], '_blank'); return; }
    try {
      const f = await loadReportFile(id, key);
      const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: f.contentType }));
      setFiles((m) => ({ ...m, [key]: url }));
      if (f.contentType === 'application/pdf') window.open(url, '_blank');
    } catch (err) { setError(speakError(err)); }
  };
  const remove = async () => {
    if (!sureDelete) { setSureDelete(true); return; }
    setBusy(true);
    try { await deleteReport(id); navigate('/speak-up'); } catch (err) { setError(speakError(err)); setBusy(false); }
  };

  if (!r) return <div className="page narrow"><p><Link to="/speak-up">← Speak up</Link></p>{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;
  const fileOf = new Map(r.files.map((f) => [f.key, f]));
  const FileButtons = ({ keys }: { keys: string[] }) => (
    <span className="speak-file-row">
      {keys.map((k) => fileOf.get(k)).filter(Boolean).map((f) => (
        <span key={f!.key}>
          {files[f!.key] && f!.contentType.startsWith('image/')
            ? <img src={files[f!.key]} alt={f!.name} className="speak-photo" />
            : <button type="button" className="btn speak-remove" onClick={() => void openFile(f!.key)}>Open {f!.name}</button>}
        </span>
      ))}
    </span>
  );

  return (
    <div className="page narrow speak-inbox">
      <p><Link to="/speak-up">← Speak up</Link></p>
      <h1>{r.ref}</h1>
      <p>
        {r.urgent && <span className="badge badge-warn">URGENT</span>} <span className="badge">{r.typeLabel}</span> <span className="badge">{r.orgName}</span>
        {r.aboutReader && <span className="badge badge-warn">About a reader: Mr Andrew only</span>}
      </p>
      <p className="muted small">Sent {when(r.createdAt)}{r.child ? ' · A child is involved' : ''}</p>
      <div className="card">
        <p className="speak-what">{r.what}</p>
        {(r.when || r.where || r.who) && (
          <table className="speak-table"><tbody>
            {r.when && <tr><td>When</td><td>{r.when}</td></tr>}
            {r.where && <tr><td>Where</td><td>{r.where}</td></tr>}
            {r.who && <tr><td>Who was involved</td><td>{r.who}</td></tr>}
          </tbody></table>
        )}
      </div>
      {r.thread.map((l, i) => (
        <div key={i} className={`speak-bubble ${l.by === 'team' ? 'speak-team' : 'speak-you'}`}>
          <span className="speak-by">{l.by === 'team' ? (l.teamName || 'Freedom team') : 'Reporter'} · {when(l.at)}</span>
          {l.text}
          {l.files?.length ? <FileButtons keys={l.files} /> : null}
        </div>
      ))}
      <form className="form card" onSubmit={send}>
        <label className="field"><span>Reply or ask a question</span>
          <textarea rows={3} value={reply} maxLength={TEXT_MAX} onChange={(e) => setReply(e.target.value)} disabled={busy} />
        </label>
        <p className="muted small">The reporter sees replies from “Freedom team” when they open their code. They get no message, so ask them to check back.</p>
        <button type="submit" className="btn btn-primary" disabled={busy || !reply.trim()}>Send reply</button>
      </form>
      <form className="form card" onSubmit={save}>
        <label className="field"><span>Progress</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as SpeakStatus)} disabled={busy}>
            {SPEAK_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        <label className="field"><span>What we did (the reporter sees this)</span>
          <textarea rows={3} value={outcome} maxLength={TEXT_MAX} onChange={(e) => setOutcome(e.target.value)} disabled={busy} />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>Save</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {note && <p className="ok-text" role="status">{note}</p>}
      {isAndy && (
        <details className="more">
          <summary>Delete this report</summary>
          <p className="muted small">For test or nonsense reports only. It cannot be brought back.</p>
          <button type="button" className="btn" onClick={() => void remove()} disabled={busy}>{sureDelete ? 'Tap again to delete for ever' : 'Delete'}</button>
        </details>
      )}
    </div>
  );
}
