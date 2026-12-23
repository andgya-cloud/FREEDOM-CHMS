import { useEffect, useMemo, useState, type ChangeEvent, type ReactNode } from 'react';
import { aiFill } from '../../lib/aiWrite';
import { AI_MARK, AiTip } from '../../components/Ai';
import { VoiceButton } from '../../components/VoiceButton';
import { Greeting } from '../../components/Greeting';
import { SIGNATORY_ROLE_ID, signatureRole } from '../../../functions/src/shared/permissions';
import { createPortal } from 'react-dom';
import { BankMoneyCard, useBankMoney } from '../finance/BankMoney';
import { BudgetWarning } from '../finance/BudgetWarning';
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../state/AuthContext';
import { useToast } from '../../state/ToastContext';
import { friendlyError } from '../../lib/errors';
import { millis, usePettyCash, usePettyCashAccess, usePettyMonths, useReceipts, type ReceiptRow, type RequisitionRow } from '../../state/usePettyCash';
import { addReceipt, savePayment, receiptData, rejectRequisition, submitRequisition } from '../../lib/pettyCashWrites';
import { requisitionPdf } from '../../lib/pettyPdf';
import { takePettyPrefill } from '../../lib/pettyPrefill';
import { listPettyContacts, listPettySigners, pettyAvailable, pettyVoucherForWhatsapp, raisePettyRequest, sendPettyEmail, signWithPin, type PettySigner } from '../../lib/pettyPin';
import { VoucherSends } from './VoucherSends';
import { UploadRequisitions } from './PettyUpload';
import { PettySignBox } from './PettySignBox';
import { canKeepAccounts } from '../../../functions/src/shared/permissions';

const isPettyOrg = (type: string | undefined) => (PETTY_CASH_ORG_TYPES as readonly string[]).includes(type ?? '');
import { AskDeleteDialog, BinButton, BinNotice } from './PettyBin';
import { downloadFile } from '../../lib/givingPdf';
import { itemLabel, needsReceipt, receiptCode, receiptStatus } from '../../lib/receiptNames';
import type { PackGroup } from '../../lib/receiptPack';
import {
  categoryLabel, lineAmountCents,
  itemsTotalCents, waitingForAccountant, MAX_RECEIPTS_PER_REQUEST, REQUEST_SIGNATURES_NEEDED, MAX_PETTY_CASH_ITEMS, nextStepFor, parseAmountCents, RECEIPT_ACCEPT, receiptKindLabel,
  PETTY_CASH_ORG_TYPES, pettyCashBase, pettyCashCategoriesFor, PETTY_CASH_STATUS_LABELS, type PettyCashCategory,
  DIRECTOR_LIMIT_CENTS, DUPLICATE_DAYS, overDirectorLimit, paymentCodeOf, splitPaymentCode, possibleDuplicates, waitingForDirector,
} from '../../../functions/src/shared/pettyCash';
import { money } from './common';
import { useOrg } from '../../state/OrgContext';
import type { Organization } from '../../state/OrgContext';
import { PasswordInput } from '../../components/PasswordInput';
import type { Timestamp } from 'firebase/firestore';

const when = (t: unknown) => (t && typeof (t as Timestamp).toDate === 'function'
  ? (t as Timestamp).toDate().toLocaleString('en-KE', { dateStyle: 'medium', timeStyle: 'short' }) : 'just now');
const label = (r: RequisitionRow) => r.number ?? 'New request';

/** A requisition and its receipts, as they go into a receipt pack. */
export const packGroup = (org: Organization, r: RequisitionRow, receipts: ReceiptRow[]): PackGroup => ({
  number: label(r), requesterName: r.requesterName, amount: money(org, r.totalCents), category: categoryLabel(r),
  status: receiptStatus(r, receipts.length, PETTY_CASH_STATUS_LABELS[r.status]), items: r.items, receipts, bank: bankLine(org, r),
});

/** "15 Jun 2026 · ref 1161133356 · KES 18,700", for a requisition matched to a bank payment. */
export function bankLine(org: Organization, r: Pick<RequisitionRow, 'bankProof'>) {
  const b = r.bankProof;
  if (!b) return null;
  const day = new Date(`${b.day}T12:00:00`).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' });
  return `${day}${b.ref ? ` · ref ${b.ref}` : ''} · ${money(org, b.cents)}${b.lines && b.lines.length > 1 ? ` (${b.lines.map((l) => money(org, l.cents)).join(' + ')})` : ''}`;
}

/** Saves a receipt pack PDF, or says why it could not. */
export async function savePack(org: Organization, title: string, fileName: string, groups: PackGroup[], toast: { show: (m: string) => void }) {
  try {
    const { downloadReceiptPack } = await import('../../lib/receiptPack');
    const missing = await downloadReceiptPack(org.name, title, fileName, groups, org.id);
    if (missing) toast.show(`${missing} receipt${missing === 1 ? ' has' : 's have'} not reached this device yet and ${missing === 1 ? 'was' : 'were'} left out. Try again when online.`);
  } catch (err) {
    toast.show(friendlyError(err));
  }
}
/** What the stakeholders were emailed about this request, by whom and when. */
function noticeLine(n: NonNullable<RequisitionRow['notice']>) {
  const parts = [];
  if (n.askEmailAt) parts.push(`Approval request emailed to ${n.askEmailed ?? 0} by ${n.askEmailBy ?? 'the requester'}, ${when(n.askEmailAt)}.`);
  else if (n.askedAt && n.askEmailed) parts.push(`Asked to approve by email ${when(n.askedAt)}.`);
  if (n.approvedEmailAt) parts.push(`Signed voucher emailed to ${n.approvedEmailed ?? 0} by ${n.approvedEmailBy ?? 'the requester'}, ${when(n.approvedEmailAt)}.`);
  return parts.join(' ');
}

/** The WhatsApp message the requester sends from their own phone. */
function waText(org: Organization, r: RequisitionRow, approvedBy: string[]) {
  const link = `${location.origin}${pettyCashBase(org.type)}/${r.id}`;
  const head = `${label(r)} for ${money(org, r.totalCents)} (${categoryLabel(r)}), raised by ${r.requesterName}`;
  return r.status === 'approved'
    ? `*${org.name}: petty cash approved*\nRequisition ${head}, has been approved by ${approvedBy.join(' and ')}.\nThe signed payment voucher is attached.\n${link}`
    : `*${org.name}: petty cash approval needed*\nRequisition ${head}.\nItems: ${r.items.map((i) => i.description).join('; ')}\nAny ${REQUEST_SIGNATURES_NEEDED} signers please review and sign here:\n${link}`;
}
const waLink = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;
/** Phones share the PDF straight into WhatsApp; computers save it and open WhatsApp. */
function canSharePdf() {
  try {
    return window.matchMedia('(pointer: coarse)').matches && typeof navigator.canShare === 'function'
      && navigator.canShare({ files: [new File([''], 'voucher.pdf', { type: 'application/pdf' })] });
  } catch {
    return false;
  }
}

const SUBMITTED_TEXT = `Request submitted. It now needs ${REQUEST_SIGNATURES_NEEDED} signatures.`;
/** Signatures in the order they were given. */
const signaturesOf = (r: RequisitionRow) => Object.entries(r.signatures ?? {}).sort(([, a], [, b]) => (millis(a.at) ?? Date.now()) - (millis(b.at) ?? Date.now()));

/** Petty cash belongs to ADIA Training Centre, Freedom Hope Center and Freedom Church; asks which when another is selected. */
const keepsPettyCash = (type: string | undefined) => (PETTY_CASH_ORG_TYPES as readonly string[]).includes(type ?? '');
export function PettyGate({ title, children }: { title: string; children: (org: Organization) => ReactNode }) {
  const { current, organizations, select } = useOrg();
  if (current && keepsPettyCash(current.type)) return <>{children(current)}</>;
  const orgs = organizations.filter((o) => keepsPettyCash(o.type) && !o.deletedAt);
  return (
    <div className="page narrow">
      <h1>{title}</h1>
      <div className="card">
        <p>Which organization's petty cash?</p>
        <div className="chips">{orgs.map((o) => <button key={o.id} type="button" className="chip" onClick={() => select(o.id)}>{o.name}</button>)}</div>
      </div>
    </div>
  );
}

export function NoAccess() {
  return <div className="page narrow"><h1>Petty cash</h1><p>Petty cash is for the people the pastor has given access.</p></div>;
}

/** The petty cash sections, shown at the top of every petty cash page. */
export function PettyNav({ org }: { org: Organization }) {
  const p = usePettyCashAccess();
  const base = pettyCashBase(org.type);
  const { pathname } = useLocation();
  // Four tabs (Andy, 2026-11-09, 3A): Reports holds the monthly report, the approved list, the charts and the Bin.
  const inReports = ['reports', 'bin'].some((x) => pathname === `${base}/${x}`);
  const items: [string, string, boolean, boolean | undefined][] = [
    [base, 'Overview', true, undefined], [`${base}/new`, 'New requisition', p.canRequest, undefined], [`${base}/receipts`, 'Receipts', p.seesAll, undefined],
    [`${base}/reports`, 'Reports', p.seesAll, inReports],
  ];
  return (
    <>
      <nav className="chips petty-nav no-print" aria-label="Petty cash">
        {items.filter((i) => i[2]).map(([to, text, , forced]) => <NavLink key={to} to={to} end className={({ isActive }) => `chip${isActive || forced ? ' chip-on' : ''}`}>{text}</NavLink>)}
        {/* Financial statements, in red in the same row (Andy, 2026-11-09, 3A: one button, no dropdown). */}
        {p.seesAll && <Link to="/finance" className="chip fin-chip">Financial statements</Link>}
      </nav>
    </>
  );
}

export function RequisitionList({ org, rows, empty }: { org: Organization; rows: RequisitionRow[]; empty: string }) {
  const p = usePettyCashAccess();
  const { receipts } = useReceipts(org);
  const counts = useMemo(() => receipts.reduce<Record<string, number>>((m, rc) => ({ ...m, [rc.reqId]: (m[rc.reqId] ?? 0) + 1 }), {}), [receipts]);
  // No bin icon in the lists (Andy 5A, 2026-10-30): deleting is on each requisition's own page.
  if (rows.length === 0) return <p className="muted small">{empty}</p>;
  return (
    <>
      <ul className="link-list">
        {rows.map((r) => (
          <li key={r.id} className="petty-row">
            <Link to={`${pettyCashBase(org.type)}/${r.id}`}>
              <span className="link-title">{label(r)} · {r.requesterName}</span>
              <span className="link-detail">{money(org, r.totalCents)} · {r.signatures && r.status === 'submitted' ? `${Object.keys(r.signatures).length} of ${REQUEST_SIGNATURES_NEEDED} signatures` : receiptStatus(r, counts[r.id] ?? 0, PETTY_CASH_STATUS_LABELS[r.status])} · {categoryLabel(r)}</span>
              {p.seesAll && r.status !== 'rejected' && (counts[r.id]
                ? <span className="badge">📎 {counts[r.id]} receipt{counts[r.id] === 1 ? '' : 's'}</span>
                : r.bankProof ? <span className="badge">🏦 Bank payment</span>
                : needsReceipt(r, 0) && <span className="badge badge-warn">No receipt yet</span>)}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Petty cash home: the budget, what is waiting for you, your requests and the approved ones. */
export function PettyCashPage() {
  return <PettyGate title="Petty cash">{(org) => <Home org={org} />}</PettyGate>;
}

function Home({ org }: { org: Organization }) {
  const p = usePettyCash(org);
  const actor = { uid: p.uid, canCheck: p.canCheck, canApprove: p.canApprove, canSign: p.canSign, isAccountant: p.isAccountant, isDirector: p.isPastor };
  const waiting = p.requisitions.filter((r) => nextStepFor(r, actor));
  const mine = p.requisitions.filter((r) => r.requesterId === p.uid);
  const { profile } = useAuth();
  if (!p.any) return <NoAccess />;
  return (
    <div className="page narrow">
      {profile?.roleId === SIGNATORY_ROLE_ID && <Greeting />}
      <div className="page-head"><h1>Petty cash</h1></div>
      <PettyNav org={org} />
      {/* Simplicity (Andy, 2026-11-09, 4A): only what waits for you, the money in the bank and your own requests. */}
      {p.canSign && (
        <section className="card stack">
          <h2>Waiting for you</h2>
          <RequisitionList org={org} rows={waiting} empty="Nothing needs your signature." />
        </section>
      )}
      {/* Petty cash is paid from the bank (Andy, 2026-11-09, 1A 2A 5A): no box, no Add money, no typed bank money. */}
      {p.seesAll && <BankMoneyCard org={org} />}
      {p.canSign && <BinNotice org={org} />}
      {p.canRequest && (
        <section className="card stack">
          <h2>My requests</h2>
          <RequisitionList org={org} rows={mine} empty="You have not made a request yet." />
        </section>
      )}
      {p.loading && <p className="muted small">Loading…</p>}
    </div>
  );
}

interface Line { key: number; description: string; quantity: string; unitPrice: string }


/** A typed quantity ("2", "1.5"), or null when it is not a positive number. */
const parseQuantity = (text: string): number | null => {
  const n = Number(text.replace(/,/g, '').trim());
  return Number.isFinite(n) && n > 0 && n <= 100000 ? Math.round(n * 100) / 100 : null;
};

export function NewRequisitionPage() {
  return <PettyGate title="New requisition">{(org) => <NewRequisition org={org} />}</PettyGate>;
}

function NewRequisition({ org }: { org: Organization }) {
  const p = usePettyCash(org);
  const bank = useBankMoney(org);
  const { profile } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  // A request made ready elsewhere, such as the Child Champions' month pay (Andy, 2026-11-05, 10A).
  const [prefill] = useState(() => takePettyPrefill(org.id));
  const [category, setCategory] = useState<PettyCashCategory | ''>((prefill?.category as PettyCashCategory) ?? '');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>(() => prefill?.lines.length ? prefill.lines.map((l, i) => ({ key: i + 1, ...l })) : [{ key: 1, description: '', quantity: '1', unitPrice: '' }]);
  const [copyFrom, setCopyFrom] = useState('');
  const [payee, setPayee] = useState(prefill?.payee ?? '');
  const [payCode, setPayCode] = useState('');
  const paid = splitPaymentCode(payCode);
  // Say or type what you need; the helper fills the form for you to check (Andy, 2026-11-11, idea 8).
  const [words, setWords] = useState('');
  const [filling, setFilling] = useState(false);
  const [filled, setFilled] = useState(false);
  const parsed = lines.map((l) => {
    const quantity = parseQuantity(l.quantity);
    const unitPriceCents = parseAmountCents(l.unitPrice);
    return { description: l.description.trim(), quantity, unitPriceCents, amountCents: quantity != null && unitPriceCents != null ? lineAmountCents(quantity, unitPriceCents) : null };
  });
  const total = itemsTotalCents(parsed.map((i) => ({ amountCents: i.amountCents ?? 0 })));
  const previous = useMemo(() => p.requisitions.filter((r) => r.requesterId === p.uid || p.seesAll).slice(0, 30), [p.requisitions, p.uid, p.seesAll]);
  // The requester is picked from the stakeholders (Andy: ADIA 2026-10-23, Church and Hope 2026-10-30); anyone but the person signed in types their PIN.
  const isAdia = isPettyOrg(org.type);
  const [signers, setSigners] = useState<PettySigner[] | null>(null);
  const [requester, setRequester] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!isAdia) return;
    let live = true;
    listPettySigners(org.id).then((list) => { if (live) setSigners(list); }).catch(() => { if (live) setSigners([]); });
    return () => { live = false; };
  }, [org.id, isAdia]);
  // Only Andrew Guya and Doreen Mayaka raise a request in someone else's name (Andy, 2026-10-24).
  const others = canKeepAccounts(profile) || !isAdia ? (signers ?? []).filter((x) => x.uid !== p.uid) : [];
  const chosen = others.find((x) => x.uid === requester);
  if (!p.any) return <NoAccess />;

  const update = (key: number, field: 'description' | 'quantity' | 'unitPrice', value: string) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, [field]: value } : l)));
  function copy() {
    const r = previous.find((x) => x.id === copyFrom);
    if (!r) return;
    setCategory(r.category);
    setNote(r.categoryNote ?? '');
    setLines(r.items.map((i, n) => ({ key: n + 1, description: i.description, quantity: String(i.quantity ?? 1), unitPrice: String((i.unitPriceCents ?? i.amountCents) / 100) })));
    toast.show(`${label(r)} copied. Change anything, then submit it as a new request.`);
  }
  /** What is still missing, or null when the request is ready. */
  function missing() {
    if (!category) return 'Choose a category.';
    if (category === 'Other' && !note.trim()) return 'Say what "Other" is for.';
    if (parsed.some((i) => !i.description || i.quantity == null || i.unitPriceCents == null || !i.amountCents)) return 'Fill in a description, quantity and unit price for every item.';
    return null;
  }
  // Warnings only (Andy, 2026-10-24): a possible repeat, a reused M-Pesa code, and the Director's limit.
  const dupes = category && total ? possibleDuplicates({ requesterId: chosen?.uid ?? p.uid, requesterName: chosen?.name ?? profile?.displayName ?? '', totalCents: total, category },
    p.requisitions, Date.now(), (r) => millis(r.createdAt)) : [];
  const codeUsed = paid.mpesaCode ? p.requisitions.find((r) => r.mpesaCode && r.mpesaCode === paid.mpesaCode) : undefined;
  const bigOne = total > DIRECTOR_LIMIT_CENTS && !(p.isPastor && !chosen);
  const input = () => ({
    category: category as PettyCashCategory, categoryNote: category === 'Other' ? note.trim().slice(0, 120) : null,
    items: parsed.map((i) => ({ description: i.description.slice(0, 200), quantity: i.quantity!, unitPriceCents: i.unitPriceCents!, amountCents: i.amountCents! })), month: p.month,
    payee: payee.trim().slice(0, 120) || null, mpesaCode: paid.mpesaCode, refNo: paid.refNo,
  });
  /** ADIA: the chosen stakeholder raises it as theirs on this device, with their PIN. */
  async function raiseForChosen() {
    if (!chosen) return;
    if (pin.length < 4) { toast.show(`${chosen.name} types their PIN or Insight-IQ password.`); return; }
    setBusy(true);
    try {
      const res = await raisePettyRequest({ orgId: org.id, requesterUid: chosen.uid, pin, ...input() });
      toast.show(`Request raised for ${res.name}. It now needs ${REQUEST_SIGNATURES_NEEDED} signatures.`);
      navigate(`${pettyCashBase(org.type)}/${res.id}`);
    } catch (err) {
      const e = err as { code?: string; message?: string };
      const code = e?.code ?? '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') toast.show(`That password is not right for ${chosen.name}.`);
      else if (code.startsWith('functions/') && e.message) toast.show(e.message.replace(/\s*\[\d+\]$/, ''));
      else toast.show(code === 'auth/network-request-failed' || code.includes('unavailable') ? 'Raising a request for someone else needs a connection.' : friendlyError(err));
      setPin('');
    } finally {
      setBusy(false);
    }
  }
  function submit() {
    const problem = missing();
    if (problem) { toast.show(problem); return; }
    if (chosen) { void raiseForChosen(); return; }
    const { id, saved } = submitRequisition(org.id, { requesterName: profile?.displayName ?? 'Staff', ...input() });
    saved.catch((err) => toast.show(friendlyError(err)));
    toast.show(SUBMITTED_TEXT);
    navigate(`${pettyCashBase(org.type)}/${id}`);
  }

  return (
    <div className="page narrow">
      <div className="page-head"><h1>New requisition</h1></div>
      <PettyNav org={org} />
      <AvailableNow org={org} bank={bank} />
      <UploadRequisitions org={org} />
      {/* A small link, so the form comes first (Andy 6A, 2026-10-30). */}
      {previous.length > 0 && (
        <details className="petty-copy">
          <summary>Copy an old one</summary>
          <div className="field-row">
            <label className="field"><span>Old requisition</span>
              <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
                <option value="">Choose one…</option>
                {previous.map((r) => <option key={r.id} value={r.id}>{label(r)} · {r.requesterName} · {money(org, r.totalCents)}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn-quiet align-start" disabled={!copyFrom} onClick={copy}>Copy it</button>
          </div>
        </details>
      )}
      <section className="card stack">
        <div className="card-head"><h2>Request</h2><span className="petty-number">Number given when saved</span></div>
        <div className="field-row">
          {isAdia ? (
            <label className="field"><span>Requester</span>
              <select value={chosen ? chosen.uid : ''} disabled={busy} onChange={(e) => { setRequester(e.target.value); setPin(''); }}>
                <option value="">{profile?.displayName ?? 'Me'} (me)</option>
                {others.map((x) => <option key={x.uid} value={x.uid}>{x.name}{x.title ? ` (${x.title})` : ''}</option>)}
              </select>
            </label>
          ) : <label className="field"><span>Requester</span><input value={profile?.displayName ?? ''} readOnly /></label>}
          <label className="field"><span>Category</span>
            <select value={category} onChange={(e) => setCategory(e.target.value as PettyCashCategory)}>
              <option value="">Choose a category…</option>
              {pettyCashCategoriesFor(org.type).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        </div>
        {chosen && (
          <div className="petty-signer-row">
            <label className="field"><span>{chosen.name}'s PIN or Insight-IQ password</span>
              <PasswordInput autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="Typed by them" disabled={busy} />
            </label>
            <Link className="btn btn-quiet petty-pin-link align-start" to="/settings/signing-pin">Set or forgot a PIN?</Link>
          </div>
        )}
        {chosen && <p className="small muted">This is saved as {chosen.name}'s request, so {chosen.name} cannot sign it.</p>}
        {category === 'Other' && (
          <label className="field"><span>What is "Other" for?</span><input value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} placeholder="For example: generator fuel" /></label>
        )}
        {p.seesAll && category && <BudgetWarning org={org} category={category} addingCents={total} />}
        <div className="ai-box no-print">
          <AiTip id="fill">say or type what you need, for example "fuel for the generator, 10 litres at 180 shillings, from Total". The helper fills the form; you check it.</AiTip>
          <label className="field">
            <span className="label-row"><span className="ai-label">{AI_MARK} Say or type what you need</span><VoiceButton value={words} onChange={setWords} /></span>
            <textarea rows={2} maxLength={1500} value={words} onChange={(e) => setWords(e.target.value)} placeholder="For example: 2 printer cartridges at 3,500 each from Text Book Centre" />
          </label>
          <button type="button" className="btn btn-ai align-start" disabled={filling || words.trim().length < 4} onClick={() => void (async () => {
            setFilling(true);
            try {
              const f = await aiFill(org.id, words);
              if (!f.items.length) { toast.show('The helper could not find any items in that. Please add a little more detail.'); return; }
              if (f.category) setCategory(f.category as PettyCashCategory);
              if (f.payee) setPayee(f.payee);
              setLines(f.items.map((it, i) => ({ key: i + 1, description: it.description, quantity: String(it.quantity), unitPrice: it.unitPrice ? String(it.unitPrice) : '' })));
              setFilled(true);
            } catch (err) { toast.show(err instanceof Error ? err.message : 'The helper could not answer.'); }
            finally { setFilling(false); }
          })()}>{AI_MARK} {filling ? 'Filling…' : 'Fill the form for me'}</button>
          {filled && <p className="ai-note">{AI_MARK} Filled by AI from your words. Check every item and price before you save.</p>}
        </div>
        <h3>Expense items</h3>
        <div className="petty-lines">
          {lines.map((l, n) => (
            <div key={l.key} className="petty-line">
              <label className="field petty-line-desc"><span>Item {n + 1}</span><input value={l.description} maxLength={200} onChange={(e) => update(l.key, 'description', e.target.value)} placeholder="What is it for?" /></label>
              <label className="field petty-line-qty"><span>Qty</span><input inputMode="decimal" value={l.quantity} onChange={(e) => update(l.key, 'quantity', e.target.value)} /></label>
              <label className="field petty-line-price"><span>Unit price (KES)</span><input inputMode="decimal" value={l.unitPrice} onChange={(e) => update(l.key, 'unitPrice', e.target.value)} placeholder="0.00" /></label>
              <div className="field petty-line-amount"><span>Amount</span><strong>{parsed[n]!.amountCents != null ? money(org, parsed[n]!.amountCents!) : '–'}</strong></div>
              <button type="button" className="btn btn-quiet danger-text petty-line-del" aria-label={`Delete item ${n + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>Delete</button>
            </div>
          ))}
        </div>
        {lines.length < MAX_PETTY_CASH_ITEMS && (
          <button type="button" className="btn btn-quiet align-start" onClick={() => setLines((ls) => [...ls, { key: Math.max(...ls.map((x) => x.key)) + 1, description: '', quantity: '1', unitPrice: '' }])}>Add another item</button>
        )}
        <p className="petty-total">Total <strong>{money(org, total)}</strong></p>
        <h3 className="pay-head">Payment details <small className="muted">(optional, can be added later with the receipts)</small></h3>
        <div className="field-row pay-row">
          <label className="field"><span>Paid to</span><input value={payee} maxLength={120} onChange={(e) => setPayee(e.target.value)} placeholder="For example: Kenya Power" /></label>
          <label className="field"><span>Payment code</span><input value={payCode} maxLength={40} autoCapitalize="characters" onChange={(e) => setPayCode(e.target.value.toUpperCase())} placeholder="M-Pesa code or Family Bank ref. no." /></label>
        </div>
        {codeUsed && <p className="petty-warn small">This M-Pesa code is already on {label(codeUsed)} ({codeUsed.requesterName}, {money(org, codeUsed.totalCents)}). Check it is not the same payment.</p>}
        {bigOne && <p className="petty-warn small">This request is over {money(org, DIRECTOR_LIMIT_CENTS)}, so the Director must be one of the {REQUEST_SIGNATURES_NEEDED} signatures.</p>}
        {dupes.length > 0 && <p className="petty-warn small">Possible repeat: {dupes.map((d) => `${label(d)} (${when(d.createdAt)})`).join(', ')} asked for the same amount in {category} within {DUPLICATE_DAYS} days. You can still submit it if it is a new expense.</p>}
      </section>
      {p.seesAll && bank.asOf && <p className="petty-left">Money in the bank available after this request: <strong>{money(org, bank.availableCents - total)}</strong></p>}
      <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>{busy ? 'Submitting…' : chosen ? `Submit requisition for ${chosen.name}` : 'Submit requisition'}</button>
    </div>
  );
}

/**
 * "Available now" on the New requisition form, so people know how much they can ask for (Andy, 2026-11-20, 5A).
 * Those who keep the books see it from the statements; everyone else asks the server for the figure only.
 */
function AvailableNow({ org, bank }: { org: Organization; bank: ReturnType<typeof useBankMoney> }) {
  const [remote, setRemote] = useState<{ asOf: string; availableCents: number } | null>(null);
  const local = bank.ready && !!bank.asOf;
  useEffect(() => {
    if (local) return;
    let live = true;
    pettyAvailable(org.id).then((x) => { if (live) setRemote(x); }).catch(() => undefined);
    return () => { live = false; };
  }, [org.id, local]);
  const m = local ? { asOf: bank.asOf, availableCents: bank.availableCents } : remote;
  if (!m?.asOf) return null;
  return <p className="petty-left">Available now: <strong>{money(org, m.availableCents)}</strong> <span className="small muted">(bank balance on {m.asOf.split('-').reverse().join('/')}, less what was approved since)</span></p>;
}

export function RequisitionPage() {
  return <PettyGate title="Requisition">{(org) => <Requisition org={org} />}</PettyGate>;
}

function Requisition({ org }: { org: Organization }) {
  const { reqId = '' } = useParams();
  const p = usePettyCash(org);
  const bank = useBankMoney(org);
  const { profile } = useAuth();
  const toast = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sending, setSending] = useState(false);
  const [waPeople, setWaPeople] = useState<{ name: string; phone: string }[] | null>(null);
  const [waOpen, setWaOpen] = useState(false);
  const { receipts } = useReceipts(org, reqId);
  const { months } = usePettyMonths(org);
  if (!p.any) return <NoAccess />;
  const r = p.requisitions.find((x) => x.id === reqId);
  if (!r) return <div className="page narrow"><h1>Requisition</h1><p className="muted">{p.loading ? 'Loading…' : 'This requisition was not found.'}</p><Link to={pettyCashBase(org.type)}>Back to petty cash</Link></div>;
  const step = nextStepFor(r, { uid: p.uid, canCheck: p.canCheck, canApprove: p.canApprove, canSign: p.canSign, isAccountant: p.isAccountant, isDirector: p.isPastor });
  const needsAccountant = waitingForAccountant(r);
  const needsDirector = waitingForDirector(r);
  const locked = months[r.month]?.status === 'closed';
  // Requests from before signatures (status submitted or checked) are now signed the same way.
  const waitingToSign = r.signatures ? r.status === 'submitted' : r.status === 'submitted' || r.status === 'checked';
  const dupes = r.status === 'submitted' ? possibleDuplicates(r, p.requisitions, millis(r.createdAt) ?? Date.now(), (x) => millis(x.createdAt)) : [];
  const codeTwice = r.mpesaCode ? p.requisitions.filter((x) => x.id !== r.id && x.mpesaCode === r.mpesaCode) : [];
  const name = profile?.displayName ?? 'Staff';
  const act = (write: Promise<unknown>, done: string) => { write.catch((err) => toast.show(friendlyError(err))); toast.show(done); };
  const sigs = signaturesOf(r);
  // Deleting (Andy, 2026-12-23, 1A 3A): the Director, or Andrew/Doreen for a requisition not yet approved, deletes alone;
  // so does the requester while nobody has signed. Everyone else needs two signers. Signers so far stay on the Bin record.
  const signedNames = Object.values(r.signatures ?? {}).map((s) => s.name).filter(Boolean);
  const deleteAlone = p.isPastor || (p.isKeeper && r.status !== 'approved')
    || (r.status !== 'approved' && r.requesterId === p.uid && signedNames.length === 0 && !r.checked);
  // The last signature may not take the cash left below zero (Andy, 2026-10-24).
  // Paid from the bank (Andy, 2026-11-09, 4A): the last signature may not go above the money available.
  const shortOfCash = waitingToSign && bank.ready && sigs.length + 1 >= REQUEST_SIGNATURES_NEEDED && (!bank.asOf || bank.availableCents - r.totalCents < 0);
  const cashNote = shortOfCash && <p className="petty-warn">{bank.asOf ? `Not enough money in the bank to approve this: ${money(org, Math.max(0, bank.availableCents))} available, and this request is ${money(org, r.totalCents)}. You can still sign.` : 'No bank balance in the app yet (Petty cash › Money in the bank). You can still sign.'}</p>;
  const signOffs = r.signatures
    // Requests approved under the rule of two keep their two places; waiting ones show three (Andy, 2026-12-18).
    ? Array.from({ length: r.status === 'submitted' ? Math.max(REQUEST_SIGNATURES_NEEDED, sigs.length) : Math.max(sigs.length, 1) }, (_, n) => {
      const s = sigs[n];
      return { role: s ? signatureRole(s[1]) : `Signature ${n + 1}`, name: s ? `${s[1].name}${s[1].enteredBy ? ` (entered by ${s[1].enteredBy})` : ''}` : null, when: s ? when(s[1].at) : null };
    })
    : [
      { role: 'Accountant', name: r.checked?.name ?? null, when: r.checked ? when(r.checked.at) : null },
      { role: 'Board member', name: r.approved?.name ?? null, when: r.approved ? when(r.approved.at) : null },
    ];

  const makePdf = () => requisitionPdf(org, {
    number: r.number, requesterName: r.requesterName, category: r.category, categoryNote: r.categoryNote, items: r.items,
    totalCents: r.totalCents, status: r.status, statusLabel: PETTY_CASH_STATUS_LABELS[r.status], date: when(r.createdAt),
    payee: r.payee ?? null, mpesaCode: r.mpesaCode ?? null, refNo: r.refNo ?? null,
  }, signOffs, receipts.length, `${window.location.origin}${window.location.pathname}`);
  async function pdf() {
    try {
      downloadFile(await makePdf());
    } catch (err) {
      toast.show(friendlyError(err));
    }
  }
  // Send Email / Send WhatsApp (Andy, 2026-10-23): nothing goes out on its own; the requester sends it.
  // Shown at the top for anyone with petty cash access, straight after a requisition is raised (Andy, 2026-10-24).
  const canSend = !!r.signatures && (r.status === 'submitted' || r.status === 'approved') && p.any;
  const numbered = !!r.number;
  async function sendEmail() {
    setSending(true);
    try {
      const res = await sendPettyEmail(org.id, r!.id);
      const who = res.names?.length ? `: ${res.names.join(', ')}` : '';
      toast.show(`${r!.status === 'approved' ? 'Signed voucher' : 'Approval request'} emailed to ${res.sent} ${res.sent === 1 ? 'person' : 'people'}${who}.`);
    } catch (err) {
      const e = err as { code?: string; message?: string };
      toast.show(e?.code?.startsWith('functions/') && e.message ? e.message.replace(/\s*\[\d+\]$/, '') : friendlyError(err));
    } finally {
      setSending(false);
    }
  }
  // Send WhatsApp to one stakeholder at a time, straight to their number (Andy, 2026-10-24).
  function openWhatsapp() {
    setWaOpen((o) => !o);
    if (!waPeople) listPettyContacts(org.id).then(setWaPeople).catch((err) => { setWaPeople([]); toast.show(friendlyError(err)); });
  }
  // The approved voucher for WhatsApp is made and recorded on the server (Andy, 2026-12-18, 4A); offline, this device makes it.
  const voucherFor = (to?: string) => pettyVoucherForWhatsapp(org.id, r!.id, to).catch(() => makePdf());
  async function whatsappTo(phone: string, name: string) {
    const link = `https://wa.me/${phone.replace(/\D/g, '')}?text=${encodeURIComponent(waText(org, r!, sigs.map(([, s]) => `${s.name} (${signatureRole(s)})`)))}`;
    if (r!.status !== 'approved') { window.open(link, '_blank', 'noopener'); return; }
    const w = window.open('about:blank', '_blank');
    try {
      downloadFile(await voucherFor(name));
      if (w) w.location.href = link; else window.location.href = link;
      toast.show('The signed voucher PDF was saved to this device. Attach it in WhatsApp.');
    } catch (err) {
      w?.close();
      toast.show(friendlyError(err));
    }
  }
  async function sendWhatsapp() {
    const text = waText(org, r!, sigs.map(([, s]) => `${s.name} (${signatureRole(s)})`));
    if (r!.status !== 'approved') { window.open(waLink(text), '_blank', 'noopener'); return; }
    if (canSharePdf()) {
      try {
        await navigator.share({ files: [await voucherFor()], text, title: `${label(r!)} approved` });
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') toast.show(friendlyError(err));
      }
      return;
    }
    // A computer: open WhatsApp now (before the PDF is made, so the browser allows it), then save the voucher to attach.
    const w = window.open('about:blank', '_blank');
    try {
      downloadFile(await voucherFor());
      if (w) w.location.href = waLink(text); else window.location.href = waLink(text);
      toast.show('The signed voucher PDF was saved to your Downloads. Attach it in WhatsApp.');
    } catch (err) {
      w?.close();
      toast.show(friendlyError(err));
    }
  }

  return (
    <div className="page narrow petty-print">
      <div className="page-head">
        <h1>{label(r)}</h1>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void pdf()}>{r.status === 'approved' ? 'Download approved PDF' : 'Download PDF'}</button>
          <button type="button" className="btn btn-quiet" onClick={() => window.print()}>Print</button>
        </div>
      </div>
      <PettyNav org={org} />
      {locked && <p className="notice">🔒 This requisition is in a closed month, so nothing in it can change. Only the Director can reopen the month.</p>}
      {canSend && (
        <section className="card stack no-print">
          <h2>{r.status === 'approved' ? 'Send the payment voucher' : 'Ask the signers to approve'}</h2>
          <p className="small muted">{r.status === 'approved'
            ? `The payment voucher PDF, in ${org.name}'s colours with its logo and the names of all who approved it, to every signer and ${r.requesterName}. Every send is kept below.`
            : `Tells the signers that any ${REQUEST_SIGNATURES_NEEDED} of them must sign, with a link to this request. ${r.requesterName} cannot sign it.`}</p>
          {!numbered && <p className="small muted">Giving this requisition its number… The buttons work in a moment{navigator.onLine ? '' : ', once this device is online'}.</p>}
          <div className="row-actions">
            <button type="button" className="btn btn-primary" disabled={sending || !numbered} onClick={() => void sendEmail()}>{sending ? 'Sending…' : 'Send Email'}</button>
            <button type="button" className="btn btn-whatsapp" disabled={!numbered} onClick={openWhatsapp}>Send WhatsApp</button>
          </div>
          {waOpen && (
            <div className="stack">
              <p className="small muted">Tap a name. WhatsApp opens their chat with the message ready{r.status === 'approved' ? ', and the voucher PDF is saved for you to attach' : ''}. Press send there, then come back for the next person.</p>
              <div className="row-actions">
                {waPeople === null ? <span className="small muted">Loading…</span> : waPeople.map((c) => (
                  <button key={c.phone} type="button" className="btn btn-whatsapp" onClick={() => void whatsappTo(c.phone, c.name)}>{c.name}</button>
                ))}
                <button type="button" className="btn btn-quiet" onClick={() => void sendWhatsapp()}>A group or someone else</button>
              </div>
            </div>
          )}
          {r.status === 'approved' && (
            <div className="stack">
              <h3 className="small">Sent</h3>
              <VoucherSends orgId={org.id} reqId={r.id} />
            </div>
          )}
      <section className="card stack">
        <ul className="petty-figures petty-details">
          <li><span>Requester</span><strong>{r.requesterName}</strong></li>
          <li><span>Category</span><strong>{categoryLabel(r)}</strong></li>
          <li><span>Date</span><strong>{when(r.createdAt)}</strong></li>
          <li><span>Status</span><strong className={needsReceipt(r, receipts.length) ? 'danger-text' : undefined}>{r.signatures && r.status === 'submitted' ? `${sigs.length} of ${REQUEST_SIGNATURES_NEEDED} signatures` : receiptStatus(r, receipts.length, PETTY_CASH_STATUS_LABELS[r.status])}</strong></li>
          {r.bankProof && <li><span>Bank payment</span><strong>{bankLine(org, r)}{r.originalCents ? ` (asked ${money(org, r.originalCents)})` : ''}</strong></li>}
        </ul>
        <h2>Expense items</h2>
        <div className="exam-table-wrap">
          <table className="table petty-items-table">
            <thead><tr><th>#</th><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {r.items.map((i, n) => (
                <tr key={n}><td>{n + 1}</td><td>{i.description}</td><td className="num">{i.quantity ?? 1}</td><td className="num nowrap">{money(org, i.unitPriceCents ?? i.amountCents)}</td><td className="num nowrap">{money(org, i.amountCents)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="petty-total">Total <strong>{money(org, r.totalCents)}</strong></p>
        <PaymentDetails org={org} r={r} locked={locked} />
        {codeTwice.length > 0 && <p className="petty-warn small">The M-Pesa code {r.mpesaCode} is also on {codeTwice.map(label).join(', ')}. Check it is not the same payment counted twice.</p>}
        {dupes.length > 0 && <p className="petty-warn small">Possible repeat: {dupes.map((d) => `${label(d)} (${when(d.createdAt)})`).join(', ')}, same requester, amount and category within {DUPLICATE_DAYS} days.</p>}
      </section>
      <section className="card stack">
        <h2>{r.signatures ? 'Authorization' : 'Approval history'}</h2>
        {r.signatures && <p className="small muted">Any {REQUEST_SIGNATURES_NEEDED} to approve. A signer cannot approve twice, and the requester cannot approve their own request. Each signs with one tap from their own signed-in account, or on another device with their name and PIN.</p>}
        {r.notice && <p className="small muted petty-notice-line">{noticeLine(r.notice)}</p>}
        {needsAccountant && <p className="notice">Waiting for the accountant's signature. It is the last one needed.</p>}
        {overDirectorLimit(r) && r.status === 'submitted' && <p className="notice">{needsDirector ? "Waiting for the Director's signature. " : ''}This request is over {money(org, DIRECTOR_LIMIT_CENTS)}, so the Director must be one of the {REQUEST_SIGNATURES_NEEDED} signatures.</p>}
        <ol className="petty-steps">
          <li className="done"><strong>Requested by {r.requesterName}</strong><span className="small muted">{when(r.createdAt)}</span></li>
          {signOffs.map((s, n) => (
            <li key={n} className={s.name ? 'done' : ''}><strong>{s.name ? `${s.role}: ${s.name}` : r.signatures ? (needsAccountant ? 'Accountant' : needsDirector ? 'The Director' : `Signature ${n + 1}`) : n === 0 ? 'Checked by the accountant' : 'Final approval by a board member'}</strong><span className="small muted">{s.when ?? 'Not yet'}</span></li>
          ))}
        </ol>
        {r.rejection && <p className="notice">Rejected by {r.rejection.name} ({when(r.rejection.at)}): {r.rejection.reason}</p>}
      </section>
        </section>
      )}
      {step && (
        <section className="card stack no-print">
          <h2>Sign this request</h2>
          {rejecting ? (
            <div className="field-row">
              <label className="field"><span>Why is it rejected?</span><input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} autoFocus /></label>
              <button type="button" className="btn btn-danger align-start" disabled={!reason.trim()} onClick={() => { act(rejectRequisition(org.id, r.id, name, reason.trim()), 'Request rejected'); setRejecting(false); }}>Reject</button>
              <button type="button" className="btn btn-quiet align-start" onClick={() => setRejecting(false)}>Cancel</button>
            </div>
          ) : (
            <>
              {cashNote}
              <PettySignBox label={`Signature ${sigs.length + 1} of ${REQUEST_SIGNATURES_NEEDED}${needsAccountant ? ', the accountant' : needsDirector ? ', the Director' : ''}. Choose your name and type your own signing PIN.`} orgId={org.id} selfOneTap directorOnly={needsDirector} exclude={[r.requesterId, ...Object.keys(r.signatures ?? {})]}
                sign={async (uid, pin) => `Signed by ${await signWithPin(org.id, 'request', r.id, uid, pin)}.`} />
              <div className="row-actions">
                <button type="button" className="btn btn-quiet danger-text" onClick={() => setRejecting(true)}>Reject</button>
              </div>
            </>
          )}
        </section>
      )}
      {!step && waitingToSign && sigs.length < REQUEST_SIGNATURES_NEEDED && (
        <section className="card stack no-print">
          <h2>Another signer signs on this device</h2>
          {cashNote}
          <PettySignBox label={`Signature ${sigs.length + 1} of ${REQUEST_SIGNATURES_NEEDED}${needsAccountant ? ', the accountant' : ''}. The signatory picks their name and types their own PIN. You stay signed in.`} orgId={org.id} selfOneTap directorOnly={needsDirector} exclude={[r.requesterId, ...Object.keys(r.signatures ?? {})]}
            sign={async (uid, pin) => `Signed by ${await signWithPin(org.id, 'request', r.id, uid, pin)}.`} />
        </section>
      )}
      <ReceiptsBox org={org} req={r} receipts={receipts} locked={locked} />
      {(p.canSign || r.requesterId === p.uid) && (r.status !== 'approved' || p.isKeeper) && (
        <section className="card stack no-print petty-delete-card">
          <h2>Delete this requisition</h2>
          <p className="small muted">
            {deleteAlone
              ? (r.status === 'approved' ? 'It is already approved, so only you or Andrew Guya / Doreen can delete it.' : 'It is not approved yet, so you can delete it on your own.')
              : 'Any two signers must approve: you sign first.'} A reason is required. It moves to the Bin, out of every list and the budget figures, and only Andrew Guya or Doreen can put it back.
          </p>
          {signedNames.length > 0 && <p className="small">Signed so far by {signedNames.join(', ')}. Their names stay on the Bin record.</p>}
          <div className="row-actions"><button type="button" className="btn btn-danger" onClick={() => setConfirmDelete(true)}>Delete requisition</button></div>
        </section>
      )}
      <AskDeleteDialog org={org} kind="request" targetId={r.id} open={confirmDelete} onClose={() => setConfirmDelete(false)} alone={deleteAlone} signedBy={signedNames}
        title={`Delete ${label(r)}?`} body={`${money(org, r.totalCents)} · ${categoryLabel(r)} · by ${r.requesterName}.`} />
    </div>
  );
}

/** A requisition's receipts: open, add (photos or PDFs) and remove. */
/** Who was paid and the M-Pesa code: shown, and added or corrected by the requester or a signer until the month closes. */
function PaymentDetails({ org, r, locked }: { org: Organization; r: RequisitionRow; locked: boolean }) {
  const p = usePettyCashAccess();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [payee, setPayee] = useState(r.payee ?? '');
  const [code, setCode] = useState(paymentCodeOf(r));
  const canEdit = !locked && r.status !== 'rejected' && (r.requesterId === p.uid || p.canSign);
  function save() {
    const c = splitPaymentCode(code);
    savePayment(org.id, r.id, payee.trim().slice(0, 120) || null, c.mpesaCode, c.refNo).catch((err) => toast.show(friendlyError(err)));
    setEditing(false);
    toast.show('Payment details saved.');
  }
  if (editing) return (
    <div className="stack no-print">
      <div className="field-row pay-row">
        <label className="field"><span>Paid to</span><input value={payee} maxLength={120} onChange={(e) => setPayee(e.target.value)} placeholder="For example: Kenya Power" /></label>
        <label className="field"><span>Payment code</span><input value={code} maxLength={40} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="M-Pesa code or Family Bank ref. no." /></label>
      </div>
      <div className="row-actions"><button type="button" className="btn btn-primary" onClick={save}>Save</button><button type="button" className="btn btn-quiet" onClick={() => setEditing(false)}>Cancel</button></div>
    </div>
  );
  return (
    <div className="pay-facts">
      <dl>
        <div><dt>Paid to</dt><dd>{r.payee || '—'}</dd></div>
        <div><dt>Payment code</dt><dd>{paymentCodeOf(r) || '—'}</dd></div>
      </dl>
      {canEdit && <button type="button" className="btn btn-quiet no-print" onClick={() => setEditing(true)}>{r.payee || r.mpesaCode || r.refNo ? 'Change payment details' : 'Add payment details'}</button>}
    </div>
  );
}

export function ReceiptsBox({ org, req, receipts, locked = false }: { org: Organization; req: RequisitionRow; receipts: ReceiptRow[]; locked?: boolean }) {
  const p = usePettyCashAccess();
  const { profile } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<{ name: string; type: string; data: string } | null>(null);
  const [removing, setRemoving] = useState<ReceiptRow | null>(null);
  const [item, setItem] = useState('');
  const [packing, setPacking] = useState(false);
  const canAdd = !locked && req.status !== 'rejected' && (p.seesAll || req.requesterId === p.uid) && receipts.length < MAX_RECEIPTS_PER_REQUEST;

  async function add(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])].slice(0, MAX_RECEIPTS_PER_REQUEST - receipts.length);
    e.target.value = '';
    if (!files.length) return;
    setBusy(true);
    let added = 0;
    for (const f of files) {
      try {
        // Saved on this device at once and sent when online.
        const saved = addReceipt(org.id, req.id, f, profile?.displayName ?? 'Staff', item === '' ? null : Number(item));
        saved.catch((err) => toast.show(friendlyError(err)));
        await Promise.race([saved, new Promise((r) => setTimeout(r, 1500))]);
        added += 1;
      } catch (err) {
        toast.show(friendlyError(err));
      }
    }
    setBusy(false);
    if (added) toast.show(`${added} receipt${added === 1 ? '' : 's'} added`);
  }
  async function open(rc: ReceiptRow) {
    try {
      const data = await receiptData(org.id, rc.id);
      if (!data) { toast.show('That receipt has not reached this device yet. Try again when online.'); return; }
      setViewing({ name: rc.name, type: rc.type, data });
    } catch (err) {
      toast.show(friendlyError(err));
    }
  }
  function save() {
    if (!viewing) return;
    const a = document.createElement('a');
    a.href = viewing.data;
    a.download = /\.[a-z0-9]+$/i.test(viewing.name) && !(viewing.type === 'image/jpeg' && !/\.jpe?g$/i.test(viewing.name)) ? viewing.name : viewing.name.replace(/\.[a-z0-9]+$/i, '') + (viewing.type === 'image/jpeg' ? '.jpg' : '');
    a.click();
  }

  return (
    <section className="card stack no-print">
      <div className="card-head">
        <h2>Receipts</h2>
        <span className="row-actions">
          {receipts.length > 0 && req.number && (
            <button type="button" className="btn btn-quiet" disabled={packing} onClick={async () => {
              setPacking(true);
              await savePack(org, `${req.number} receipts`, `${req.number}-receipts.pdf`, [packGroup(org, req, receipts)], toast);
              setPacking(false);
            }}>{packing ? 'Making PDF…' : 'Download receipts (PDF)'}</button>
          )}
          {canAdd && (
            <label className="btn btn-quiet">
              {busy ? 'Adding…' : 'Add receipts'}
              <input type="file" accept={RECEIPT_ACCEPT} multiple className="visually-hidden" onChange={(e) => void add(e)} disabled={busy} />
            </label>
          )}
        </span>
      </div>
      {needsReceipt(req, receipts.length) && <p className="petty-warn small">This requisition is approved but has no receipt yet. It counts as complete once a receipt is added.</p>}
      {canAdd && req.items.length > 1 && (
        <label className="field">
          <span>Receipt is for</span>
          <select value={item} onChange={(e) => setItem(e.target.value)}>
            <option value="">Whole requisition</option>
            {req.items.map((_it, i) => <option key={i} value={String(i)}>{itemLabel(req.items, i)}</option>)}
          </select>
        </label>
      )}
      {receipts.length === 0 ? <p className="muted small">No receipts yet. Add a photo or a PDF of each receipt once the money is spent.</p> : (
        <ul className="petty-receipts">
          {receipts.map((rc, i) => (
            <li key={rc.id}>
              <button type="button" className="petty-receipt" onClick={() => void open(rc)}>
                <span className="petty-receipt-kind">{receiptKindLabel(rc.type)}</span>
                <span className="petty-receipt-name">{req.number ? `${receiptCode(req.number, i + 1)} · ` : ''}{rc.name}</span>
                {req.items.length > 1 && <span className="small">{itemLabel(req.items, rc.itemIndex)}</span>}
                <span className="small muted">{Math.max(1, Math.round(rc.size / 1024))} KB · {rc.uploadedByName} · {when(rc.createdAt)}</span>
              </button>
              {(rc.createdBy === p.uid || p.canSign) && <BinButton label={`Remove ${rc.name}`} onClick={() => setRemoving(rc)} />}
            </li>
          ))}
        </ul>
      )}
      <p className="small muted">Photos (JPG, PNG, HEIC and more), PDF, Word, Excel or CSV, up to 10 MB each and {MAX_RECEIPTS_PER_REQUEST} per requisition. Big photos are made smaller. {p.isPastor ? 'You can remove a receipt on your own; others need two signers.' : 'Removing a receipt needs two signers.'}</p>
      <AskDeleteDialog org={org} kind="receipt" targetId={removing?.id ?? ''} open={!!removing} onClose={() => setRemoving(null)}
        title="Remove this receipt?" body={removing ? `${removing.name}, added by ${removing.uploadedByName}.` : ''} />
      {viewing && createPortal(
        <div className="petty-viewer" role="dialog" aria-modal="true" aria-label={viewing.name} onClick={() => setViewing(null)}>
          <div className="petty-viewer-box" onClick={(e) => e.stopPropagation()}>
            <div className="card-head"><strong>{viewing.name}</strong><span className="row-actions"><button type="button" className="btn btn-quiet" onClick={save}>Download</button><button type="button" className="btn btn-primary" onClick={() => setViewing(null)}>Close</button></span></div>
            {viewing.type === 'application/pdf'
              ? <iframe title={viewing.name} src={viewing.data} className="petty-viewer-pdf" />
              : ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp'].includes(viewing.type)
                ? <img src={viewing.data} alt={viewing.name} className="petty-viewer-img" />
                : <p className="petty-viewer-file">This {receiptKindLabel(viewing.type)} file cannot be shown here. Use Download to open it on this device.</p>}
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
