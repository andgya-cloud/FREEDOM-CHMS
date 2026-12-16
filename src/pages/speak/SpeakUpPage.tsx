import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../state/AuthContext';
import { formatDateKey } from '../../../functions/src/shared/datetime';
import { MAX_FILES, SPEAK_TYPES, TEXT_MAX, SHORT_MAX } from '../../../functions/src/shared/speakUp';
import { addToReport, cleanFile, loadSpeakPage, loadSpeakPlaces, openReport, sendReport, speakError, type CleanFile, type ReporterView } from '../../lib/speakUp';
import './speak.css';

/**
 * Speak up (Andy, 2026-12-16): anyone may report misconduct, an incident, a worry or an idea, with no sign-in and
 * no name. Only Mr Andrew and Doreen read reports. The reporter gets a secret code to come back for replies.
 */
export function SpeakUpPage() {
  const { orgId = '' } = useParams();
  if (!orgId) return <ChoosePlace />;
  return <SpeakUpForPlace orgId={orgId} />;
}

/** From the sign-in page (Andy, 2026-12-16, 2A): choose the place first. */
function ChoosePlace() {
  const navigate = useNavigate();
  const [places, setPlaces] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    document.title = 'Speak up · anonymous report';
    loadSpeakPlaces().then(setPlaces, (err) => setError(speakError(err, 'We could not open the page. Please check your internet and try again.')));
  }, []);
  return (
    <div className="center-card welcome-card speak">
      <button type="button" className="btn speak-close" onClick={() => navigate('/')} aria-label="Close">✕ Close</button>
      <h1>Speak up</h1>
      <p>Report misconduct, an incident, a worry or an idea. <strong>You do not give your name.</strong></p>
      {error && <p className="error" role="alert">{error}</p>}
      {!places && !error && <p className="muted">Loading…</p>}
      {places && (
        <div className="speak-places">
          <p><strong>Which place is it about?</strong></p>
          {places.map((p) => <button key={p.id} type="button" className="btn btn-block" onClick={() => navigate(`/speak/${p.id}`)}>{p.name}</button>)}
        </div>
      )}
    </div>
  );
}

function SpeakUpForPlace({ orgId }: { orgId: string }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  // Someone signed in can close the page and go back to the app (Andy, 2026-12-16).
  const { user } = useAuth();
  const navigate = useNavigate();
  const close = () => { if (window.history.length > 1) navigate(-1); else navigate('/'); };
  const back = user ? <button type="button" className="btn speak-close" onClick={close} aria-label="Close and go back to the app">✕ Close</button> : null;
  const [tab, setTab] = useState<'new' | 'code'>(() => (new URLSearchParams(window.location.search).get('code') ? 'code' : 'new'));

  useEffect(() => {
    document.title = 'Speak up · anonymous report';
    loadSpeakPage(orgId).then((p) => setName(p.name), (err) => setError(speakError(err, 'We could not open the page. Please check your internet and try again.')));
  }, [orgId]);

  if (error) return <div className="center-card welcome-card speak">{back}<h1>Speak up</h1><p>{error}</p></div>;
  if (!name) return <div className="splash" aria-busy="true"><span className="splash-mark" />Loading…</div>;

  return (
    <div className="center-card welcome-card speak">
      {back}
      <h1>Speak up</h1>
      <p className="speak-place">{name}</p>
      <p>Help us serve better. Tell us about misconduct, an incident, a worry or an idea. <strong>You do not give your name.</strong></p>
      <div className="chips speak-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'new'} className={`chip ${tab === 'new' ? 'chip-on' : ''}`} onClick={() => setTab('new')}>Send a report</button>
        <button type="button" role="tab" aria-selected={tab === 'code'} className={`chip ${tab === 'code' ? 'chip-on' : ''}`} onClick={() => setTab('code')}>I have a code</button>
      </div>
      {tab === 'new' ? <NewReport orgId={orgId} /> : <WithCode />}
      <p className="muted small speak-promise">
        We do not keep your name, your phone number or your internet address, and nobody is asked to sign in.
        Only Mr Andrew Guya and Doreen read reports.
      </p>
      {user && <button type="button" className="btn btn-block" onClick={close}>Back to the app</button>}
    </div>
  );
}

function FilePicker({ files, setFiles, busy }: { files: CleanFile[]; setFiles: (f: CleanFile[]) => void; busy: boolean }) {
  const [msg, setMsg] = useState('');
  const [working, setWorking] = useState(false);
  const pick = async (list: FileList | null) => {
    if (!list?.length) return;
    setMsg('');
    const room = MAX_FILES - files.length;
    if (list.length > room) setMsg(`You can add up to ${MAX_FILES} photos or files.`);
    setWorking(true);
    const out = [...files];
    for (const f of [...list].slice(0, Math.max(0, room))) {
      try { out.push(await cleanFile(f)); } catch (err) { setMsg((err as Error).message || 'This file could not be added.'); }
    }
    setWorking(false);
    setFiles(out);
  };
  return (
    <div className="field">
      <span>Photos or files (optional, up to {MAX_FILES})</span>
      {files.length > 0 && (
        <ul className="speak-files">
          {files.map((f, i) => (
            <li key={i}>{f.label} {i + 1}<button type="button" className="btn speak-remove" onClick={() => setFiles(files.filter((_, j) => j !== i))} disabled={busy}>Remove</button></li>
          ))}
        </ul>
      )}
      {files.length < MAX_FILES && (
        <input type="file" accept="image/*,application/pdf" multiple disabled={busy || working} onChange={(e) => { void pick(e.target.files); e.target.value = ''; }} />
      )}
      {working && <p className="muted small">Cleaning the file…</p>}
      <p className="muted small">We remove hidden details, such as where a photo was taken and which phone took it.</p>
      {msg && <p className="error" role="alert">{msg}</p>}
    </div>
  );
}

function NewReport({ orgId }: { orgId: string }) {
  const [type, setType] = useState('');
  const [what, setWhat] = useState('');
  const [when, setWhen] = useState('');
  const [where, setWhere] = useState('');
  const [who, setWho] = useState('');
  const [child, setChild] = useState(false);
  const [aboutReader, setAboutReader] = useState(false);
  const [files, setFiles] = useState<CleanFile[]>([]);
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<{ code: string; ref: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!type) { setError('Please choose what kind of report this is.'); return; }
    if (what.trim().length < 10) { setError('Please tell us what happened, in a few words or more.'); return; }
    setBusy(true);
    try {
      setSent(await sendReport(orgId, { type, what, when, where, who, child, aboutReader, website }, files));
      window.scrollTo(0, 0);
    } catch (err) {
      setError(speakError(err));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    const copy = () => { void navigator.clipboard?.writeText(sent.code).then(() => setCopied(true), () => undefined); };
    return (
      <div className="speak-sent">
        <h2>Thank you. Your report is sent.</h2>
        <p>Your secret code is:</p>
        <p className="speak-code" aria-label={`Your code is ${sent.code.split('').join(' ')}`}>{sent.code}</p>
        <button type="button" className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy the code'}</button>
        <p><strong>Write it down or take a screenshot now.</strong> It is the only way to come back, read our reply and add more. Nobody can find it for you later, because we do not know who you are.</p>
        <p className="muted small">Come back to this page any time and tap “I have a code”.</p>
      </div>
    );
  }

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>What kind of report is it?</span>
        <select value={type} onChange={(e) => setType(e.target.value)} disabled={busy}>
          <option value="">Choose…</option>
          {SPEAK_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </label>
      <label className="field">
        <span>What happened, or what is your idea?</span>
        <textarea rows={6} value={what} maxLength={TEXT_MAX} onChange={(e) => setWhat(e.target.value)} disabled={busy}
          placeholder="Tell us what you saw or heard, and what would make it better. Please do not write your own name." />
      </label>
      <details className="more">
        <summary>More details (optional)</summary>
        <label className="field"><span>When did it happen?</span><input value={when} maxLength={SHORT_MAX} onChange={(e) => setWhen(e.target.value)} placeholder="For example: Monday morning, 14 December" disabled={busy} /></label>
        <label className="field"><span>Where?</span><input value={where} maxLength={SHORT_MAX} onChange={(e) => setWhere(e.target.value)} placeholder="For example: the computer lab" disabled={busy} /></label>
        <label className="field"><span>Who was involved?</span><input value={who} maxLength={SHORT_MAX} onChange={(e) => setWho(e.target.value)} disabled={busy} /></label>
      </details>
      <label className="check"><input type="checkbox" checked={child} onChange={(e) => setChild(e.target.checked)} disabled={busy} /><span>A child is involved (this makes the report URGENT)</span></label>
      <label className="check"><input type="checkbox" checked={aboutReader} onChange={(e) => setAboutReader(e.target.checked)} disabled={busy} /><span>This report is about Doreen, who reads reports. Send it to Mr Andrew only.</span></label>
      <FilePicker files={files} setFiles={setFiles} busy={busy} />
      <label className="welcome-trap" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send my report'}</button>
    </form>
  );
}

function WithCode() {
  const [code, setCode] = useState(() => new URLSearchParams(window.location.search).get('code') ?? '');
  const [view, setView] = useState<ReporterView | null>(null);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<CleanFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const open = async (e?: FormEvent) => {
    e?.preventDefault();
    setError('');
    setBusy(true);
    try { setView(await openReport(code)); } catch (err) { setError(speakError(err)); } finally { setBusy(false); }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNote('');
    if (!text.trim() && !files.length) { setError('Please write something or add a photo.'); return; }
    setBusy(true);
    try {
      setView(await addToReport(code, text, files));
      setText('');
      setFiles([]);
      setNote('Sent. Thank you.');
    } catch (err) { setError(speakError(err)); } finally { setBusy(false); }
  };

  if (!view) {
    return (
      <form className="form" onSubmit={open}>
        <label className="field"><span>Your secret code</span>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="FR-XXXX-XXXX" autoCapitalize="characters" autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !code.trim()}>{busy ? 'Opening…' : 'Open my report'}</button>
      </form>
    );
  }

  return (
    <div className="speak-mine">
      <p className="speak-status">
        <span className={`badge speak-st-${view.status}`}>{view.statusLabel}</span> {view.typeLabel} · sent {formatDateKey(view.createdOn)}
      </p>
      <div className="speak-bubble speak-you"><span className="speak-by">You</span>{view.what}</div>
      {view.thread.map((l, i) => (
        <div key={i} className={`speak-bubble ${l.by === 'team' ? 'speak-team' : 'speak-you'}`}>
          <span className="speak-by">{l.by === 'team' ? 'Freedom team' : 'You'}</span>
          {l.text}
          {l.files.length > 0 && <span className="muted small">{l.files.length === 1 ? '1 photo or file' : `${l.files.length} photos or files`} sent</span>}
        </div>
      ))}
      {view.outcome && (
        <div className="speak-outcome"><strong>What we did</strong><p>{view.outcome}</p></div>
      )}
      <form className="form" onSubmit={add}>
        <label className="field"><span>Add more, or answer our question</span>
          <textarea rows={4} value={text} maxLength={TEXT_MAX} onChange={(e) => setText(e.target.value)} disabled={busy} />
        </label>
        <FilePicker files={files} setFiles={setFiles} busy={busy} />
        {error && <p className="error" role="alert">{error}</p>}
        {note && <p className="ok-text" role="status">{note}</p>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button>
      </form>
    </div>
  );
}
