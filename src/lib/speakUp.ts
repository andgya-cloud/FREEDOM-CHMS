import { httpsCallable } from 'firebase/functions';
import { functions } from '../firebase';
import { FILE_MAX_BYTES, type SpeakFile, type SpeakLine, type SpeakStatus, type SpeakSummary, type SpeakType } from '../../functions/src/shared/speakUp';

/** Calls for Speak up, the anonymous reports (Andy, 2026-12-16). All go through the speakUp function. */
const call = <T,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, T>(functions, 'speakUp', { timeout: 90_000 })(data).then((r) => r.data);

export interface CleanFile { label: string; data: string }
export interface ReporterView {
  ref: string; orgName: string; type: SpeakType; typeLabel: string; status: SpeakStatus; statusLabel: string; outcome: string; createdOn: string; what: string;
  thread: { by: 'reporter' | 'team'; text: string; at: string; files: string[] }[];
}
export interface ReportDetail extends SpeakSummary {
  what: string; when: string; where: string; who: string; outcome: string; typeLabel: string; statusLabel: string;
  thread: (SpeakLine & { teamName?: string })[]; files: SpeakFile[];
}

export const loadSpeakPlaces = () => call<{ places: { id: string; name: string }[] }>({ action: 'places' }).then((r) => r.places);
export const loadSpeakPage = (orgId: string) => call<{ name: string }>({ action: 'page', orgId });
export const sendReport = (orgId: string, form: Record<string, unknown>, files: CleanFile[]) =>
  call<{ code: string; ref: string }>({ action: 'send', orgId, ...form, files: files.map((f) => ({ data: f.data })) });
export const openReport = (code: string) => call<ReporterView>({ action: 'open', code });
export const addToReport = (code: string, text: string, files: CleanFile[]) => call<ReporterView>({ action: 'add', code, text, files: files.map((f) => ({ data: f.data })) });

export const loadInbox = () => call<{ reports: SpeakSummary[] }>({ action: 'inbox' }).then((r) => r.reports);
export const loadSpeakCount = () => call<{ unread: number; urgent: number; open: number }>({ action: 'count' });
export const loadReport = (id: string) => call<ReportDetail>({ action: 'one', id });
export const replyToReport = (id: string, text: string) => call<{ ok: true }>({ action: 'reply', id, text });
export const setReportStatus = (id: string, status: SpeakStatus, outcome: string) => call<{ ok: true }>({ action: 'status', id, status, outcome });
export const loadReportFile = (id: string, key: string) => call<{ data: string; contentType: string; name: string }>({ action: 'file', id, key });
export const deleteReport = (id: string) => call<{ ok: true }>({ action: 'delete', id });

/** The public link for each place: anyone may open it, no sign-in. */
export const speakLink = (orgId: string) => `${window.location.origin}/speak/${orgId}`;

/** The server's own words when it explains a problem; otherwise a plain message. */
export function speakError(err: unknown, fallback = 'Something went wrong. Please check your internet and try again.') {
  const e = err as { code?: string; message?: string };
  return e?.code?.startsWith('functions/') && e.message && e.code !== 'functions/internal' ? e.message.replace(/\s*\[\d+\]$/, '') : fallback;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * 9A: a photo is drawn again on a fresh canvas, which leaves behind where it was taken, the phone and the time.
 * A PDF loses its author, creator and other hidden details.
 */
export async function cleanFile(file: File): Promise<CleanFile> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const { PDFDocument, PDFName } = await import('pdf-lib');
    const pdf = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, ignoreEncryption: true });
    pdf.setTitle(''); pdf.setAuthor(''); pdf.setSubject(''); pdf.setKeywords([]); pdf.setCreator(''); pdf.setProducer('');
    pdf.setCreationDate(new Date(0)); pdf.setModificationDate(new Date(0));
    pdf.catalog.delete(PDFName.of('Metadata'));
    const bytes = await pdf.save({ useObjectStreams: true });
    if (bytes.length > FILE_MAX_BYTES) throw new Error('This PDF is too big. Please send one under 4 MB.');
    return { label: 'PDF file', data: toBase64(bytes) };
  }
  if (!file.type.startsWith('image/')) throw new Error('Please choose photos or PDF files only.');
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('This photo could not be opened. Please try another one.');
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.82));
  if (!blob) throw new Error('This photo could not be opened. Please try another one.');
  return { label: 'Photo', data: toBase64(new Uint8Array(await blob.arrayBuffer())) };
}
