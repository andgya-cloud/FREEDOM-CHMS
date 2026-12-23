import { useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Organization } from '../../state/OrgContext';
import { useToast } from '../../state/ToastContext';
import { friendlyError } from '../../lib/errors';
import { uploadPettyRequests, type UploadRequisitionInput, type UploadResult } from '../../lib/pettyPin';
import { pettyCashBase, pettyCashCategoriesFor, itemsTotalCents, lineAmountCents, REQUEST_SIGNATURES_NEEDED } from '../../../functions/src/shared/pettyCash';
import { centsOf, readUploadRows, UPLOAD_COLUMNS, MAX_UPLOAD_REQUISITIONS } from '../../../functions/src/shared/pettyUpload';
import { money } from './common';

/** The template for this book (Andy, 2026-12-23, 5A): ADIA navy and gold, a category dropdown and a "How to fill" tab. */
export function templateHref(orgType: string | undefined) {
  const key = orgType === 'ministry' ? 'hope' : orgType === 'church_campus' ? 'church' : 'adia';
  return `/templates/petty-cash-requisitions-${key}.xlsx`;
}

type Draft = UploadRequisitionInput & { key: number; problems: string[] };

async function readFileRows(file: File): Promise<(string | number | Date | null)[][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') {
    const { pdfTextRows } = await import('../../lib/bankStatementFile');
    return pdfTextRows(file);
  }
  if (name.endsWith('.xlsx')) {
    const { default: readXlsxFile } = await import('read-excel-file');
    const rows = await readXlsxFile(file);
    return rows.map((r) => r.map((c) => (typeof c === 'boolean' ? String(c) : (c as string | number | Date | null))));
  }
  if (name.endsWith('.xls')) throw new Error('This is an old Excel file (.xls). Open it in Excel and save it as .xlsx, then choose it again.');
  throw new Error('Choose the Excel template (.xlsx) or a PDF of it.');
}

/**
 * Raise many requisitions from a file (Andy, 2026-12-23, 4A 6A): download the template, fill one line per item,
 * upload it (Excel, or a PDF of it), check and correct the preview, then save. Each one waits for signatures.
 */
export function UploadRequisitions({ org }: { org: Organization }) {
  const toast = useToast();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const categories = pettyCashCategoriesFor(org.type) as readonly string[];
  const [fileName, setFileName] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [fileProblems, setFileProblems] = useState<string[]>([]);
  const [server, setServer] = useState<Record<number, UploadResult>>({});
  const [busy, setBusy] = useState(false);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setServer({});
    try {
      const { requisitions, problems } = readUploadRows(await readFileRows(file), categories);
      setFileName(file.name);
      setFileProblems(problems);
      setDrafts(requisitions.map((r, i) => ({ ...r, key: i, items: r.items.map((it) => ({ ...it, quantity: it.quantity ?? 1, unitPriceCents: it.unitPriceCents ?? 0 })) })));
      if (file.name.toLowerCase().endsWith('.pdf') && requisitions.length) toast.show('Read from the PDF. Please check every line before saving.');
    } catch (err) {
      toast.show(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  const change = (key: number, patch: Partial<Draft>) => {
    setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch, problems: [] } : d)));
    setServer((s) => { const n = { ...s }; delete n[drafts.find((d) => d.key === key)?.line ?? -1]; return n; });
  };
  const changeItem = (key: number, n: number, field: 'description' | 'quantity' | 'unitPrice', value: string) => {
    const d = drafts.find((x) => x.key === key);
    if (!d) return;
    const items = d.items.map((it, i) => {
      if (i !== n) return it;
      const next = { ...it };
      if (field === 'description') next.description = value;
      if (field === 'quantity') next.quantity = Number(value.replace(/,/g, '')) || 0;
      if (field === 'unitPrice') next.unitPriceCents = centsOf(value) ?? 0;
      next.amountCents = lineAmountCents(next.quantity, next.unitPriceCents);
      return next;
    });
    change(key, { items });
  };
  const removeDraft = (key: number) => setDrafts((ds) => ds.filter((d) => d.key !== key));

  async function save() {
    setBusy(true);
    try {
      const payload = drafts.map(({ key: _k, problems: _p, ...r }) => ({ ...r, categoryNote: r.category === 'Other' ? (r.categoryNote || r.items[0]?.description || null) : null }));
      const res = await uploadPettyRequests(org.id, payload, true);
      if (res.saved > 0) {
        toast.show(`${res.saved} requisition${res.saved === 1 ? '' : 's'} saved. Each now waits for ${REQUEST_SIGNATURES_NEEDED} signatures.`);
        setDrafts([]);
        setFileName('');
        navigate(pettyCashBase(org.type));
        return;
      }
      setServer(Object.fromEntries(res.results.map((r) => [r.line, r])));
      const bad = res.results.filter((r) => !r.ok).length;
      toast.show(`Nothing was saved yet: ${bad} requisition${bad === 1 ? ' needs' : 's need'} a correction. See the red notes.`);
    } catch (err) {
      toast.show(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  const localBad = drafts.some((d) => d.problems.length > 0);
  const total = drafts.reduce((s, d) => s + itemsTotalCents(d.items), 0);
  return (
    <details className="card petty-upload">
      <summary><strong>Upload from a file</strong> <span className="muted small">Excel template or PDF · many requisitions at once</span></summary>
      <div className="stack">
        <ol className="small petty-upload-steps">
          <li><a href={templateHref(org.type)} download>Download the Excel template</a> (one line per item; see its "How to fill" tab).</li>
          <li>Fill it in: {UPLOAD_COLUMNS.join(', ')}.</li>
          <li>Upload it here, check the preview, correct anything marked, then save. A PDF of the template can be read too; Excel is the most reliable.</li>
        </ol>
        <div className="row-actions">
          <button type="button" className="btn btn-quiet" onClick={() => input.current?.click()} disabled={busy}>{busy && !drafts.length ? 'Reading…' : fileName ? 'Choose another file' : 'Choose file (Excel or PDF)'}</button>
          <input ref={input} type="file" hidden accept=".xlsx,.xls,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => void choose(e)} />
          {fileName && <span className="small muted">{fileName}</span>}
        </div>
        {fileProblems.map((p) => <p key={p} className="petty-warn small">{p}</p>)}
        {drafts.length > 0 && (
          <>
            <p className="small"><strong>{drafts.length} requisition{drafts.length === 1 ? '' : 's'}</strong> · {money(org, total)} in all. Nothing is saved until you press Save.</p>
            {drafts.map((d) => {
              const s = server[d.line];
              const problems = [...d.problems, ...(s && !s.ok ? s.problems : [])];
              return (
                <section key={d.key} className={`petty-upload-req${problems.length ? ' has-problem' : ''}`}>
                  <div className="petty-upload-head">
                    <strong>From line {d.line}</strong>
                    <span className="muted small">{money(org, itemsTotalCents(d.items))}{s?.ok ? ` · ${s.requesterName}` : ''}</span>
                    <button type="button" className="btn btn-quiet danger-text" onClick={() => removeDraft(d.key)}>Leave out</button>
                  </div>
                  <div className="field-row">
                    <label className="field"><span>Date</span><input type="date" value={d.date} onChange={(e) => change(d.key, { date: e.target.value })} /></label>
                    <label className="field"><span>Requested by</span><input value={d.requestedBy} maxLength={120} placeholder="Your name" onChange={(e) => change(d.key, { requestedBy: e.target.value })} /></label>
                    <label className="field"><span>Category</span>
                      <select value={categories.includes(d.category) ? d.category : ''} onChange={(e) => change(d.key, { category: e.target.value })}>
                        <option value="">Choose…</option>
                        {categories.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </label>
                  </div>
                  <table className="petty-upload-items">
                    <thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead>
                    <tbody>
                      {d.items.map((it, n) => (
                        <tr key={n}>
                          <td><input value={it.description} maxLength={200} onChange={(e) => changeItem(d.key, n, 'description', e.target.value)} /></td>
                          <td><input inputMode="decimal" defaultValue={String(it.quantity)} onChange={(e) => changeItem(d.key, n, 'quantity', e.target.value)} /></td>
                          <td><input inputMode="decimal" defaultValue={it.unitPriceCents ? String(it.unitPriceCents / 100) : ''} onChange={(e) => changeItem(d.key, n, 'unitPrice', e.target.value)} /></td>
                          <td>{it.amountCents ? money(org, it.amountCents) : '–'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="field-row">
                    <label className="field"><span>Paid to</span><input value={d.payee ?? ''} maxLength={120} onChange={(e) => change(d.key, { payee: e.target.value || null })} /></label>
                    <label className="field"><span>Payment code</span><input value={d.mpesaCode ?? ''} maxLength={20} onChange={(e) => change(d.key, { mpesaCode: e.target.value.toUpperCase() || null })} /></label>
                  </div>
                  {problems.map((p) => <p key={p} className="petty-warn small">{p}</p>)}
                </section>
              );
            })}
            {drafts.length > MAX_UPLOAD_REQUISITIONS && <p className="petty-warn small">At most {MAX_UPLOAD_REQUISITIONS} in one upload. Leave some out, or split the file.</p>}
            <div className="row-actions">
              <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy || drafts.length > MAX_UPLOAD_REQUISITIONS}>
                {busy ? 'Saving…' : `Save ${drafts.length} requisition${drafts.length === 1 ? '' : 's'}`}
              </button>
              {localBad && <span className="small muted">Lines marked in red will be checked again when you save.</span>}
            </div>
            <p className="small muted">All are saved together, or none if any needs a correction. Each then waits for {REQUEST_SIGNATURES_NEEDED} signatures, like one typed here.</p>
          </>
        )}
      </div>
    </details>
  );
}
