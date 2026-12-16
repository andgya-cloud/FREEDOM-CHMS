import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, increment, serverTimestamp, setDoc, Timestamp } from 'firebase/firestore';
import { makeEnv, seed } from './helpers';

let env: RulesTestEnvironment;
const as = (uid: string) => env.authenticatedContext(uid, uid === 'rev' ? { rv: true } : {}).firestore();

beforeAll(async () => { env = await makeEnv(); });
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed(env);
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/rev'), { email: 'r@example.org', displayName: 'Reviewer One', roleId: 'reviewer', extraPermissions: [], orgIds: ['fcn'], allOrgs: false, permissions: ['people.read'], active: true, createdAt: Timestamp.now() });
  });
});

const day = (uid: string) => ({ uid, name: 'X', email: 'x@example.org', orgName: 'Freedom Church', date: '2026-12-16', lastAt: serverTimestamp(), minutes: increment(1), pages: { Today: increment(1) }, taps: { 'Today · Save': increment(1) } });

describe('Who uses the app (Andy, 2026-12-16)', () => {
  it('each person adds only to their own day, reviewers too', async () => {
    await assertSucceeds(setDoc(doc(as('admin'), 'usage/admin_2026-12-16'), day('admin'), { merge: true }));
    await assertSucceeds(setDoc(doc(as('admin'), 'usage/admin_2026-12-16'), day('admin'), { merge: true }));
    await assertSucceeds(setDoc(doc(as('rev'), 'usage/rev_2026-12-16'), day('rev'), { merge: true }));
    await assertFails(setDoc(doc(as('admin'), 'usage/pastor_2026-12-16'), day('admin'), { merge: true }));
    await assertFails(setDoc(doc(as('admin'), 'usage/admin_2026-12-16'), day('pastor'), { merge: true }));
    await assertFails(setDoc(doc(as('admin'), 'usage/admin_2026-12-16'), { ...day('admin'), typed: 'secret' }, { merge: true }));
  });
  it('only Andrew and Doreen read it, and nobody deletes it', async () => {
    await assertSucceeds(setDoc(doc(as('admin'), 'usage/admin_2026-12-16'), day('admin'), { merge: true }));
    await assertSucceeds(getDocs(collection(as('keeper'), 'usage')));
    await assertFails(getDoc(doc(as('admin'), 'usage/admin_2026-12-16')));
    await assertFails(getDocs(collection(as('pastor'), 'usage'))); // users.manage but not Andrew or Doreen
    await assertFails(deleteDoc(doc(as('keeper'), 'usage/admin_2026-12-16')));
  });
});
