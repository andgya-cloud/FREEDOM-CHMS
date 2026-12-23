import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { Timestamp, type DocumentReference } from 'firebase-admin/firestore';
import { db, FieldValue, requireCaller, requireString, writeAudit, type UserProfile } from './common.js';
import { canSign, requireMember, requireSelfOrKeeper, verifyPin } from './pettyPins.js';
import { isDirector } from './pettyContacts.js';
import { requireMonthOpen } from './pettyMonths.js';
import { canKeepAccounts, fixedPettyTitle } from './shared/permissions.js';
import { canAccessOrg, isPettyTitle } from './shared/permissions.js';
import {
  BIN_DONE_LABELS, BIN_SIGNATURES_NEEDED, binActionsFor, binStateAfter, categoryLabel,
  type BinAction, type BinEntry, type BinKind, type BinSignature, type PettyCashCategory,
} from './shared/pettyCash.js';

/**
 * The petty cash bin (Andy, 2026-10-23). Moving any entry to the bin, putting it back, or deleting it
 * forever needs two stakeholders: whoever asks signs first (from their own account), and a second
 * signs from their own account or picks their name and types their PIN on the same device. Every
 * finished step is kept on the entry's bin record with the signers' names, titles, times and reason.
 * The pastor (Andy, 2026-10-23) carries out any step alone; it is still recorded, marked as sole approval.
 */
const CALLABLE = { invoker: 'public' } as const;
const COLLECTIONS: Record<BinKind, string> = { request: 'pettyCash', fund: 'pettyFunds', receipt: 'pettyReceipts' };

function titleOf(p: UserProfile) {
  return fixedPettyTitle(p.displayName) ?? (isPettyTitle(p.pettyTitle) ? p.pettyTitle! : null) ?? ((p.permissions ?? []).includes('users.manage') ? 'Pastor' : 'Stakeholder');
}

async function describe(orgId: string, kind: BinKind, data: FirebaseFirestore.DocumentData) {
  if (kind === 'request') {
    return { label: `Requisition ${data.number ?? '(not yet numbered)'} · ${categoryLabel({ category: data.category as PettyCashCategory, categoryNote: data.categoryNote ?? null })} · by ${data.requesterName ?? 'unknown'}`, amountCents: (data.totalCents as number) ?? null, reqId: null as string | null };
  }
  if (kind === 'fund') return { label: data.kind === 'reset' ? 'Budget reset' : 'Top-up', amountCents: data.kind === 'reset' ? null : (data.amountCents as number), reqId: null };
  const req = data.reqId ? (await db.doc(`organizations/${orgId}/pettyCash/${data.reqId}`).get()).data() : undefined;
  return { label: `Receipt "${data.name}" on requisition ${req?.number ?? ''}`.trim(), amountCents: null, reqId: (data.reqId as string) ?? null };
}

function ownerOf(kind: BinKind, data: FirebaseFirestore.DocumentData) {
  return kind === 'request' ? data.requesterId : data.createdBy;
}

/** Deletes a receipt's file record and its saved parts. */
export async function purgeReceiptFiles(orgId: string, receiptId: string) {
  const fileRef = db.doc(`organizations/${orgId}/pettyReceiptFiles/${receiptId}`);
  const parts = ((await fileRef.get()).get('parts') as number | undefined) ?? 0;
  const batch = db.batch();
  for (let i = 0; i < parts; i++) batch.delete(db.doc(`organizations/${orgId}/pettyReceiptParts/${receiptId}_${i}`));
  batch.delete(fileRef);
  await batch.commit();
}

/** Asks for, signs, or withdraws a bin step. Returns what happened and how many signatures it has. */
export const pettyBinSign = onCall(CALLABLE, async (request) => {
  const caller = await requireCaller(request);
  const data = (request.data ?? {}) as Record<string, unknown>;
  const orgId = requireString(data.orgId, 'the organization', { max: 80 });
  const targetId = requireString(data.targetId, 'the entry', { max: 80 });
  const kind = (['request', 'fund', 'receipt'] as const).find((k) => k === data.kind);
  const action = (['delete', 'restore', 'purge'] as const).find((a) => a === data.action);
  if (!kind || !action) throw new HttpsError('invalid-argument', 'Please check the entry.');
  requireMember(caller.profile, orgId);

  // Who signs: the person signed in, or a stakeholder picked on this device who types their PIN.
  let signerUid = caller.uid;
  let signer = caller.profile;
  let proxy: { enteredBy?: string } = {};
  if (typeof data.signerUid === 'string' && data.signerUid !== caller.uid) {
    proxy = await requireSelfOrKeeper(caller, data.signerUid, orgId);
    signerUid = data.signerUid;
    signer = (await db.doc(`users/${signerUid}`).get()).data() as UserProfile;
    if (!signer?.active) throw new HttpsError('permission-denied', 'That person cannot sign this.');
    await verifyPin(signerUid, typeof data.pin === 'string' ? data.pin.trim() : '');
  }
  const withdraw = data.withdraw === true;
  const reason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 300) : '';

  const targetRef = db.doc(`organizations/${orgId}/${COLLECTIONS[kind]}/${targetId}`);
  const binRef = db.doc(`organizations/${orgId}/pettyBin/${kind}_${targetId}`);
  const vaultRef = db.doc(`organizations/${orgId}/pettyVault/${kind}_${targetId}`);
  const result = await db.runTransaction(async (tx) => {
    const [targetSnap, binSnap, vaultSnap] = await Promise.all([tx.get(targetRef), tx.get(binRef), tx.get(vaultRef)]);
    const vault = vaultSnap.data() as { data: FirebaseFirestore.DocumentData; receipts?: { id: string; data: FirebaseFirestore.DocumentData }[] } | undefined;
    const target = targetSnap.data() ?? (action === 'restore' ? vault?.data : undefined);
    if (!target || target.orgId !== orgId) throw new HttpsError('not-found', action === 'restore' ? 'This entry was deleted forever before safety copies were kept, so it cannot come back.' : 'This entry is no longer there.');
    let bin = binSnap.data() as BinEntry | undefined;
    if (!bin) {
      if (target.deletedAt) throw new HttpsError('failed-precondition', 'This entry was deleted before the bin existed.');
      bin = { orgId, kind, targetId, ...(await describe(orgId, kind, target)), state: 'live', motion: null, history: [] };
    }
    const motion = bin.motion;
    // Nothing in a closed month changes, not even through the bin (Andy, 2026-10-24).
    const reqMonth = kind === 'request' ? target.month : kind === 'receipt' ? (await tx.get(db.doc(`organizations/${orgId}/pettyCash/${target.reqId}`))).get('month') : null;
    await requireMonthOpen(tx, orgId, reqMonth);

    if (withdraw) {
      if (!motion) throw new HttpsError('failed-precondition', 'Nothing is waiting here.');
      if (motion.startedBy !== caller.uid && !isDirector(caller.profile) && !canKeepAccounts(caller.profile)) {
        throw new HttpsError('permission-denied', 'Only whoever asked, or the pastor, can withdraw this.');
      }
      tx.set(binRef, { ...bin, motion: null, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid });
      return { outcome: 'withdrawn' as const, count: 0, action: motion.action };
    }

    // Only Andrew Guya or Doreen, signed in as themselves, put entries back, each alone (Andy, 2026-12-23; was the Director only).
    if (action === 'restore' && !(signerUid === caller.uid && (isDirector(caller.profile) || canKeepAccounts(caller.profile)))) {
      throw new HttpsError('permission-denied', 'Only Andrew Guya or Doreen can put entries back.');
    }
    if (motion && motion.action !== action) throw new HttpsError('failed-precondition', `This is already waiting for "${motion.action}". Sign or withdraw that first.`);
    if (!motion && !binActionsFor(bin.state).includes(action)) throw new HttpsError('failed-precondition', 'That cannot be done to this entry now.');
    // An approved (paid) requisition can only be put up for deleting by Andrew Guya or Doreen (Andy, 2026-10-24).
    if (!motion && action === 'delete' && kind === 'request' && target?.status === 'approved' && !canKeepAccounts(caller.profile)) {
      throw new HttpsError('permission-denied', 'An approved requisition can only be deleted by Andrew Guya or Doreen.');
    }
    const sigs = motion?.signatures ?? [];
    if (sigs.some((s) => s.uid === signerUid)) throw new HttpsError('already-exists', `${signer.displayName || signer.email} has already signed this.`);
    // Any petty cash signer may sign; whoever made the entry may also ask to delete it (and counts as the first).
    const mayAsk = !motion && action === 'delete' && ownerOf(kind, target) === signerUid && canAccessOrg(signer, orgId);
    if (!canSign(signer, orgId, 'request') && !mayAsk) throw new HttpsError('permission-denied', 'That person cannot sign this.');
    // Who acts alone (Andy, 2026-10-24 and 2026-12-23, 1A 2A 3A): the Director always; Andrew or Doreen to delete a
    // requisition that is not approved yet and to put anything back; the requester to delete their own request
    // while nobody has signed it. Everyone else needs two signatures.
    const keeper = signerUid === caller.uid && canKeepAccounts(signer);
    const unapprovedRequest = kind === 'request' && target.status !== 'approved';
    const ownUnsigned = unapprovedRequest && action === 'delete' && signerUid === caller.uid && target.requesterId === signerUid
      && Object.keys(target.signatures ?? {}).length === 0 && !target.checked;
    const pastor = isDirector(signer) || (keeper && (action === 'restore' || (action === 'delete' && unapprovedRequest))) || ownUnsigned;
    // A requisition is deleted only with a reason (2A); for other entries the Director may leave it out.
    if (!motion && action === 'delete' && reason.length < 3 && (kind === 'request' || !isDirector(signer))) throw new HttpsError('invalid-argument', 'Please give a reason for deleting.');
    // A request that had signatures keeps their names on the Bin record (3A).
    const hadSignatures = kind === 'request' && action === 'delete'
      ? Object.values((target.signatures ?? {}) as Record<string, { name?: string }>).map((s) => s.name ?? '').filter(Boolean) : [];

    const sig: BinSignature = { uid: signerUid, name: signer.displayName || signer.email, title: titleOf(signer), at: Timestamp.now(), ...proxy };
    const next = { action, reason: motion?.reason ?? reason, startedBy: motion?.startedBy ?? signerUid, signatures: [...sigs, sig] };
    const stamp = { updatedAt: FieldValue.serverTimestamp(), updatedBy: signerUid };
    const sole = pastor && next.signatures.length < BIN_SIGNATURES_NEEDED;
    if (next.signatures.length < BIN_SIGNATURES_NEEDED && !sole) {
      tx.set(binRef, { ...bin, motion: next, ...stamp });
      return { outcome: 'signed' as const, count: next.signatures.length, action };
    }

    // The second signature: carry it out and keep the record.
    if (action === 'delete') tx.update(targetRef, { deletedAt: FieldValue.serverTimestamp(), deletedBy: signerUid, ...stamp });
    else if (action === 'restore' && bin.state === 'purged') {
      // Bring a deleted-forever entry back from its safety copy, with a requisition's receipts.
      if (!vault) throw new HttpsError('failed-precondition', 'This entry was deleted forever before safety copies were kept, so it cannot come back.');
      tx.set(targetRef, { ...vault.data, deletedAt: null, deletedBy: null, ...stamp });
      for (const r of vault.receipts ?? []) tx.set(db.doc(`organizations/${orgId}/pettyReceipts/${r.id}`), r.data);
      tx.delete(vaultRef);
    } else if (action === 'restore') tx.update(targetRef, { deletedAt: null, deletedBy: null, ...stamp });
    else {
      // "Delete forever" hides the entry from everyone but keeps a safety copy no app user can read.
      const receipts = kind === 'request' ? (await tx.get(db.collection(`organizations/${orgId}/pettyReceipts`).where('reqId', '==', targetId))).docs : [];
      tx.set(vaultRef, { orgId, kind, targetId, data: target, receipts: receipts.map((d) => ({ id: d.id, data: d.data() })), savedAt: FieldValue.serverTimestamp() });
      for (const d of receipts) tx.delete(d.ref);
      tx.delete(targetRef);
    }
    tx.set(binRef, {
      ...bin, state: binStateAfter(action), motion: null,
      history: [...bin.history, { action, reason: next.reason, signatures: next.signatures, doneAt: Timestamp.now(), ...(sole ? { sole: true } : {}), ...(hadSignatures.length ? { hadSignatures } : {}) }], ...stamp,
    });
    return { outcome: 'done' as const, count: next.signatures.length, action };
  });

  // Receipt files stay (unreachable once their receipt record is gone) so a put-back brings them back.
  await writeAudit({
    actorUid: signerUid, actorEmail: signer.email, action: `petty_bin_${result.outcome}`, path: targetRef.path, collection: COLLECTIONS[kind], docId: targetId, orgId,
    note: result.outcome === 'done' ? `${BIN_DONE_LABELS[action]}${result.count === 1 ? ' (alone)' : ''}` : `${action} (${result.count} of ${BIN_SIGNATURES_NEEDED})`,
  });
  return result;
});
