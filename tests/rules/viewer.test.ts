import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { addDoc, collection, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { created, makeEnv, person, seed } from './helpers';
import { accountPermissions, DEFAULT_ROLES } from '../../functions/src/shared/permissions';

// Josh and Wade (Andy, 2026-12-16, 1A-7A): see everything, change nothing, may download.
let env: RulesTestEnvironment;
const as = (uid: string) => env.authenticatedContext(uid, uid === 'view' ? { rv: true, vw: true } : {}).firestore();

beforeAll(async () => { env = await makeEnv(); });
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seed(env);
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users/view'), { email: 'v@example.org', displayName: 'Josh Mitchel', roleId: 'viewer', extraPermissions: [], orgIds: [], allOrgs: true, permissions: accountPermissions('viewer', DEFAULT_ROLES.viewer), active: true });
  });
});

const ask = (kind: string, personId: string | null = null) => ({ orgId: 'fcn', kind, personId, status: 'pending', createdAt: serverTimestamp(), createdBy: 'view' });

describe('Viewer (Andy, 2026-12-16)', () => {
  it('reads people and pastoral notes', async () => {
    await assertSucceeds(getDoc(doc(as('view'), 'organizations/fcn/people/p1')));
    await assertSucceeds(getDocs(collection(as('view'), 'organizations/fcn/people')));
    await assertSucceeds(getDoc(doc(as('view'), 'organizations/fcn/pastoralNotes/n1')));
  });
  it('cannot change anything', async () => {
    await assertFails(setDoc(doc(as('view'), 'organizations/fcn/people/p9'), { ...person('fcn'), ...created('view') }));
    await assertFails(updateDoc(doc(as('view'), 'organizations/fcn/people/p1'), { fullName: 'Changed', updatedAt: serverTimestamp(), updatedBy: 'view' }));
  });
  it('may ask for a download, but never to erase anyone', async () => {
    await assertSucceeds(addDoc(collection(as('view'), 'organizations/fcn/dataRequests'), ask('export_all')));
    await assertFails(addDoc(collection(as('view'), 'organizations/fcn/dataRequests'), ask('erase_person', 'p1')));
  });
});
