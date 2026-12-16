import { describe, expect, it } from 'vitest';
import { accountPermissions, ANDY_ONLY_ROLES, canKeepAccounts, DEFAULT_ROLES, isDirectorProfile, isLookOnly, isViewer, VIEWER_ROLE_ID } from './permissions';
import { canSeeAllPhotoReports, isHopeDirector } from './hopePhotos';
import { canReadNotes } from './hopeRecords';

// Josh and Wade (Andy, 2026-12-16, 1A-7A): see everything, change nothing.
const perms = accountPermissions(VIEWER_ROLE_ID, DEFAULT_ROLES.viewer);
const viewer = { active: true, roleId: VIEWER_ROLE_ID, allOrgs: true, orgIds: [], displayName: 'Josh Mitchel', permissions: perms };

describe('Viewer', () => {
  it('is look-only and only Andy gives it', () => {
    expect(isViewer(viewer)).toBe(true);
    expect(isLookOnly(viewer)).toBe(true);
    expect(isLookOnly({ roleId: 'reviewer' })).toBe(true);
    expect(isLookOnly({ roleId: 'admin' })).toBe(false);
    expect(ANDY_ONLY_ROLES).toContain(VIEWER_ROLE_ID);
  });
  it('sees money, pastoral notes and accounts, but is never an organisation head', () => {
    expect(perms).toEqual(expect.arrayContaining(['finance.reports', 'giving.person.read', 'pastoral.read', 'users.manage', 'data.export', 'payroll.manage']));
    expect(perms).not.toContain('team.manage');
    expect(accountPermissions(VIEWER_ROLE_ID, DEFAULT_ROLES.viewer, ['team.manage'])).not.toContain('team.manage');
  });
  it('is not Andy or Doreen, so never reads Speak up reports', () => {
    expect(isDirectorProfile(viewer)).toBe(false);
    expect(canKeepAccounts(viewer)).toBe(false);
  });
  it("reads every Hope conversation and the children's notes, but is not the Hope Director", () => {
    expect(canSeeAllPhotoReports(viewer, 'hope1')).toBe(true);
    expect(canReadNotes(viewer, 'hope1')).toBe(true);
    expect(isHopeDirector(viewer, 'hope1')).toBe(false);
  });
});
