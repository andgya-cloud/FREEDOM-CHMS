import { collection, query, where, type Timestamp } from 'firebase/firestore';
import { db } from '../../firebase';
import { useLiveQuery } from '../../lib/useQuery';
import { pdfFileFromBase64 } from '../../lib/pettyPin';
import { downloadFile } from '../../lib/givingPdf';

interface SendRow { id: string; channel: 'email' | 'whatsapp'; to: string[]; byName: string; sentAt?: Timestamp | null; fileName: string; pdf: string | null }

const when = (t: Timestamp | null | undefined) => (t?.toDate ? t.toDate().toLocaleString('en-KE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Just now');

/**
 * The record of an approved voucher sent (Andy, 2026-12-18, 4A): email or WhatsApp, to whom, when and by whom,
 * newest first, each with the exact PDF that went out.
 */
export function VoucherSends({ orgId, reqId }: { orgId: string; reqId: string }) {
  const { rows } = useLiveQuery<SendRow>(() => query(collection(db, 'organizations', orgId, 'pettyVoucherSends'), where('reqId', '==', reqId)), [orgId, reqId]);
  if (!rows.length) return <p className="small muted">Not sent yet. The record of every send shows here.</p>;
  const sorted = [...rows].sort((a, b) => (b.sentAt?.toMillis?.() ?? Infinity) - (a.sentAt?.toMillis?.() ?? Infinity));
  return (
    <ul className="petty-sends stack">
      {sorted.map((s) => (
        <li key={s.id} className="row-actions">
          <span className="small">
            <strong>{s.channel === 'email' ? '✉️ Email' : '💬 WhatsApp'}</strong> to {s.to.join(', ') || '–'}
            <span className="muted"> · {when(s.sentAt)} · by {s.byName}</span>
          </span>
          {s.pdf && <button type="button" className="btn btn-quiet" onClick={() => downloadFile(pdfFileFromBase64(s.pdf!, s.fileName))}>Download</button>}
        </li>
      ))}
    </ul>
  );
}
