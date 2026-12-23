import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { db, FieldValue, requireCaller, requireString, writeAudit, type UserProfile } from './common.js';
import { canSign, requireMember } from './pettyPins.js';
import { isDirector, personKey } from './pettyContacts.js';
import { requireMonthOpen } from './pettyMonths.js';
import { canAccessOrg, canKeepAccounts, isLookOnly } from './shared/permissions.js';
import {
  PETTY_CASH_ORG_TYPES, MAX_PETTY_CASH_ITEMS, MPESA_CODE, cleanMpesaCode, itemsTotalCents, lineAmountCents, pettyCashCategoriesFor, type PettyCashItem,
} from './shared/pettyCash.js';
import { MAX_UPLOAD_REQUISITIONS, uploadMonth } from './shared/pettyUpload.js';

/**
 * Requisitions from the Excel template or a PDF of it (Andy, 2026-12-23, 4A 5A 6A). The page reads the file
 * and shows each requisition to check and correct; this checks them again and saves them all, each waiting
 * for its three signatures, or saves none and says what to fix. "Requested by" is matched to a person who
 * may raise requests here; only Andrew Guya or Doreen (and the Director) upload for someone else.
 */
const CALLABLE = { invoker: 'public', memory: '512MiB' } as const;

interface Checked {
  line: number; ok: boolean; problems: string[]; requesterId: string; requesterName: string;
  category: string; categoryNote: string | null; items: PettyCashItem[]; month: string; payee: string | null; mpesaCode: string | null;
}

const mayRequest = (u: UserProfile, orgId: string) => !!u.active && canAccessOrg(u, orgId) && !isLookOnly(u)
  && (canSign(u, orgId, 'request') || (u.permissions ?? []).includes('pettycash.request'));

export const uploadPettyRequests = onCall(CALLABLE, async (request) => {
  const caller = await requireCaller(request);
  const data = (request.data ?? {}) as Record<string, unknown>;
  const orgId = requireString(data.orgId, 'the organization', { max: 80 });
  requireMember(caller.profile, orgId);
  const save = data.save === true;
  const list = data.requisitions;
  if (!Array.isArray(list) || list.length < 1) throw new HttpsError('invalid-argument', 'There is nothing to upload.');
  if (list.length > MAX_UPLOAD_REQUISITIONS) throw new HttpsError('invalid-argument', `At most ${MAX_UPLOAD_REQUISITIONS} requisitions in one upload.`);
  const org = (await db.doc(`organizations/${orgId}`).get()).data();
  if (!org || !(PETTY_CASH_ORG_TYPES as readonly string[]).includes(org.type ?? '')) throw new HttpsError('failed-precondition', 'This organization does not keep petty cash.');
  const categories = pettyCashCategoriesFor(org.type) as readonly string[];
  const forOthers = canKeepAccounts(caller.profile) || isDirector(caller.profile);

  // Everyone who may raise requests here, to match "Requested by" by name.
  const users = (await db.collection('users').where('active', '==', true).get()).docs
    .map((d) => ({ uid: d.id, profile: d.data() as UserProfile }))
    .filter((u) => mayRequest(u.profile, orgId));
  const nameOf = (u: UserProfile) => u.displayName || u.email;
  const findPerson = (typed: string) => {
    const key = personKey(typed);
    if (!key) return null;
    const exact = users.filter((u) => personKey(nameOf(u.profile)) === key);
    if (exact.length === 1) return exact[0]!;
    // "Daniel" or "Daniel Ojwang" for "Daniel Ojwang'": one person whose name starts with what was typed.
    const words = typed.toLowerCase().split(/\s+/).map((w) => w.replace(/[^a-z]/g, '')).filter(Boolean);
    const near = users.filter((u) => { const n = nameOf(u.profile).toLowerCase().replace(/[^a-z\s]/g, ''); return words.every((w) => n.split(/\s+/).some((p) => p.startsWith(w))); });
    return near.length === 1 ? near[0]! : null;
  };

  const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
  const checked: Checked[] = [];
  for (const raw of list) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const line = typeof r.line === 'number' ? r.line : checked.length + 1;
    const problems: string[] = [];
    const typedBy = typeof r.requestedBy === 'string' ? r.requestedBy.trim().slice(0, 120) : '';
    const person = typedBy ? findPerson(typedBy) : { uid: caller.uid, profile: caller.profile };
    if (!person) problems.push(`"${typedBy}" is not someone who can raise petty cash requests here. Check the spelling.`);
    else if (person.uid !== caller.uid && !forOthers) problems.push(`Only Andrew Guya or Doreen can upload requests for ${nameOf(person.profile)}. Leave "Requested by" as your own name.`);
    const category = typeof r.category === 'string' && categories.includes(r.category) ? r.category : null;
    if (!category) problems.push(`Choose a category (${categories.join(', ')}).`);
    const note = typeof r.categoryNote === 'string' ? r.categoryNote.trim().slice(0, 120) : '';
    if (category === 'Other' && !note) problems.push('Say what "Other" is for.');
    const date = typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : '';
    if (date > today) problems.push('The date is in the future.');
    const month = uploadMonth(date, today);
    const items: PettyCashItem[] = [];
    const rawItems = Array.isArray(r.items) ? r.items : [];
    if (rawItems.length < 1 || rawItems.length > MAX_PETTY_CASH_ITEMS) problems.push(`A requisition has 1 to ${MAX_PETTY_CASH_ITEMS} items.`);
    for (const it of rawItems.slice(0, MAX_PETTY_CASH_ITEMS)) {
      const i = (it ?? {}) as Record<string, unknown>;
      const description = typeof i.description === 'string' ? i.description.trim().slice(0, 200) : '';
      const quantity = typeof i.quantity === 'number' && i.quantity > 0 && i.quantity <= 100000 ? i.quantity : null;
      const unit = Number.isInteger(i.unitPriceCents) && (i.unitPriceCents as number) > 0 && (i.unitPriceCents as number) <= 100_000_000_00 ? (i.unitPriceCents as number) : null;
      if (!description) problems.push('An item has no description.');
      if (quantity == null) problems.push(`Check the quantity of "${description || 'an item'}".`);
      if (unit == null) problems.push(`Check the unit price of "${description || 'an item'}".`);
      if (description && quantity != null && unit != null) items.push({ description, quantity, unitPriceCents: unit, amountCents: lineAmountCents(quantity, unit) });
    }
    const payee = typeof r.payee === 'string' ? r.payee.trim().slice(0, 120) || null : null;
    const code = typeof r.mpesaCode === 'string' ? cleanMpesaCode(r.mpesaCode) : '';
    if (code && !MPESA_CODE.test(code)) problems.push('An M-Pesa code has 10 letters and numbers, such as SJK4H2XQ7P.');
    try { await requireMonthOpen(null, orgId, month); } catch (err) { problems.push((err as Error).message); }
    checked.push({
      line, ok: problems.length === 0, problems: [...new Set(problems)], requesterId: person?.uid ?? '', requesterName: person ? nameOf(person.profile) : typedBy,
      category: category ?? String(r.category ?? ''), categoryNote: category === 'Other' ? note : null, items, month, payee, mpesaCode: code || null,
    });
  }

  const results = checked.map((c) => ({ line: c.line, ok: c.ok, problems: c.problems, requesterName: c.requesterName, month: c.month, totalCents: itemsTotalCents(c.items) }));
  if (!save || checked.some((c) => !c.ok)) return { saved: 0, results, ids: [] as string[] };

  // All or nothing: one batch, so a half-saved upload never happens.
  const batch = db.batch();
  const now = FieldValue.serverTimestamp();
  const byName = caller.profile.displayName || caller.profile.email;
  const ids: string[] = [];
  for (const c of checked) {
    const ref = db.collection(`organizations/${orgId}/pettyCash`).doc();
    ids.push(ref.id);
    batch.set(ref, {
      orgId, number: null, requesterId: c.requesterId, requesterName: c.requesterName,
      category: c.category, categoryNote: c.categoryNote, items: c.items, totalCents: itemsTotalCents(c.items), month: c.month,
      payee: c.payee, mpesaCode: c.mpesaCode, refNo: null,
      status: 'submitted', checked: null, approved: null, rejection: null, signatures: {},
      raisedBy: caller.uid, raisedByName: byName, uploaded: true,
      deletedAt: null, deletedBy: null, createdAt: now, createdBy: c.requesterId, updatedAt: now, updatedBy: caller.uid,
    });
  }
  await batch.commit();
  await writeAudit({
    actorUid: caller.uid, actorEmail: caller.profile.email, action: 'petty_requests_uploaded', path: `organizations/${orgId}/pettyCash`, collection: 'pettyCash', docId: ids[0] ?? '', orgId,
    note: `${ids.length} requisition${ids.length === 1 ? '' : 's'} from a file`,
  });
  return { saved: ids.length, results, ids };
});
