/**
 * Roles and permissions, shared by the web app (to decide what to show) and
 * Cloud Functions (to decide what is allowed). Firestore rules enforce the
 * same permissions from the `permissions` array that functions write onto
 * each user document, so the browser is never the source of truth.
 */

export const PERMISSIONS = [
  // Everyday work (admins have these by default)
  'people.read',
  'people.write',
  'attendance.write',
  'programs.write',
  'gifts.write',
  'receipts.issue',
  'followups.manage',
  // Sensitive areas the pastor can grant to an admin
  'pastoral.read',
  'giving.person.read',
  'finance.reports',
  'settings.manage',
  // ADIA petty cash: make requests, check them (accountant), give final approval and set the budget (board)
  'pettycash.request',
  'pettycash.check',
  'pettycash.approve',
  'pettycash.authorize',
  // ADIA payroll: keep staff pay details and prepare pay runs; approve pay runs and set the deduction rates
  'payroll.manage',
  'payroll.approve',
  // ADIA exam records: trainers key in their own marks sheets; the principal compiles, edits and unlocks
  'exams.mark',
  'exams.manage',
  // ADIA principal (Andy, 2026-10-25): keep admission numbers and issue certificates; see each student's fee balance only
  'school.manage',
  'fees.balances',
  // The events calendar (Andy, 2026-11-14, 3A): Andy, plus the leaders he ticks, add and change events
  'calendar.manage',
  // Service hosts (Andy, 2026-11-17, 10A): Andy, plus the leaders he ticks, plan who hosts each service
  'rota.manage',
  // An organization head adds and manages Staff accounts for their own organization only
  'team.manage',
  // Pastor only
  'users.manage',
  'audit.read',
  'data.export',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/** Permissions the pastor may switch on for an individual admin. */
export const GRANTABLE_PERMISSIONS: readonly Permission[] = [
  'pastoral.read',
  'giving.person.read',
  'finance.reports',
  'settings.manage',
  // Three petty cash roles (Andy, 2026-10-24): Request, Sign, Top up. The old "check" tick now counts as Sign.
  'pettycash.request',
  'pettycash.approve',
  'pettycash.authorize',
  'payroll.manage',
  'payroll.approve',
  'exams.mark',
  'exams.manage',
  'calendar.manage',
  'rota.manage',
];

export const PERMISSION_LABELS: Record<Permission, string> = {
  'people.read': 'See people',
  'people.write': 'Add and edit people',
  'attendance.write': 'Record attendance',
  'programs.write': 'Manage programs and groups',
  'gifts.write': 'Record gifts',
  'receipts.issue': 'Issue receipts',
  'followups.manage': 'Send follow-ups',
  'pastoral.read': 'Pastoral notes and salvation records',
  'giving.person.read': 'Giving history per person',
  'finance.reports': 'Financial reports',
  'settings.manage': 'Settings and organizations',
  'pettycash.request': 'Petty cash: Request (raise requisitions)',
  'pettycash.check': 'Petty cash: Sign (old tick)',
  'pettycash.approve': 'Petty cash: Sign (approve requisitions, any three)',
  'pettycash.authorize': 'Petty cash: Top up (add money; also signs)',
  'payroll.manage': 'Payroll: staff pay details and preparing pay runs',
  'payroll.approve': 'Payroll: approving pay runs and deduction rates',
  'exams.mark': 'Exam records: key in my own marks sheets (trainer)',
  'exams.manage': 'Exam records: compile reports, edit and unlock sheets (principal)',
  'school.manage': 'Students: admission numbers, graduation and certificates',
  'fees.balances': "Each student's fee balance (no payments)",
  'calendar.manage': 'Calendar: add and change events',
  'rota.manage': 'Service hosts: add hosts and plan who hosts each service',
  'team.manage': 'Staff accounts for their own organization',
  'users.manage': 'User accounts',
  'audit.read': 'Audit log',
  'data.export': 'Export and erase data',
};

export interface RoleDefinition {
  name: string;
  /** An owner role always has every permission and every organization. */
  isOwner?: boolean;
  permissions: string[];
}

/** The day-to-day work of an organization, without any money. */
const TEAM_WORK = ['people.read', 'people.write', 'attendance.write', 'programs.write', 'followups.manage'];

/** The role an organization head gives to the staff they add. */
export const TEAM_ROLE_ID = 'staff';

/** The ADIA principal: students, attendance, Exam Records and graduation, each student's fee balance, nothing else (Andy, 2026-10-25). */
export const PRINCIPAL_ROLE_ID = 'principal';

/** An ADIA trainer: keys in their own classes' marks in Exam Records and sees nothing else (Andy, 2026-10-25). */
export const TRAINER_ROLE_ID = 'trainer';

/** An ADIA lab technician: counts their department's inventory and sees nothing else (Andy, 2026-10-29). */
export const LABTECH_ROLE_ID = 'labtech';

/**
 * Inventory counts go to Admin and the Principal, who verify them, set deadlines and reopen late forms;
 * the pastor and Doreen (users.manage) have full access too (Andy, 2026-10-29, 3).
 */
export const INVENTORY_MANAGER_ROLES = ['admin', PRINCIPAL_ROLE_ID] as const;
export function isInventoryManager(profile: (AccessProfile & { roleId?: string }) | null | undefined): boolean {
  return can(profile, 'users.manage') || (!!profile?.active && (INVENTORY_MANAGER_ROLES as readonly string[]).includes(profile.roleId ?? ''));
}

/** Industrial attachment (Andy, 2026-11-19, 4A + Doreen): the Principal, Admin, the pastor and Doreen keep it; other school readers look. */
export const isAttachmentKeeper = isInventoryManager;

/**
 * The ADIA library (Andy, 2026-11-18, 2A): a Librarian sees only the Library (and reads the student names to lend
 * to them). Admin, the Principal and the organization head (Elizabeth runs the library) and the pastor run it too.
 */
export const LIBRARIAN_ROLE_ID = 'librarian';
export const LIBRARY_MANAGER_ROLES = ['admin', PRINCIPAL_ROLE_ID, 'head', LIBRARIAN_ROLE_ID] as const;
export function isLibraryManager(profile: (AccessProfile & { roleId?: string }) | null | undefined): boolean {
  return can(profile, 'users.manage') || (!!profile?.active && (LIBRARY_MANAGER_ROLES as readonly string[]).includes(profile.roleId ?? ''));
}

/** The role for the petty cash signatories: they raise and sign requests, top-ups and resets, and see nothing else. */
export const SIGNATORY_ROLE_ID = 'signatory';

/** The title printed under each signature on a petty cash voucher. Every request needs the accountant's signature. */
export const PETTY_TITLES = ['Director', 'Chairman', 'Treasurer', 'Administrator', 'Accountant', 'Board member'] as const;
export type PettyTitle = (typeof PETTY_TITLES)[number];
export const ACCOUNTANT_TITLE: PettyTitle = 'Accountant';
/** The Treasurer keeps the books, so he counts as the accountant wherever the accountant is asked for. */
export const isAccountantTitle = (t: unknown) => t === 'Accountant' || t === 'Treasurer';

export function isPettyTitle(value: unknown): value is PettyTitle {
  return typeof value === 'string' && (PETTY_TITLES as readonly string[]).includes(value);
}

/**
 * The stakeholders' titles, fixed to the person (Andy, 2026-12-18, 1A 2A 4A 5A 6A): always shown this way in
 * ADIA, Church and Hope, on new and old vouchers, whatever is saved on the account. Matched by name.
 */
const FIXED_PETTY_TITLES: Record<string, PettyTitle> = {
  andrewguya: 'Director', doreenguya: 'Director', doreenmayaka: 'Director',
  eliasomondi: 'Chairman', danielojwang: 'Treasurer', ronaldawili: 'Board member', elizabethmutuku: 'Administrator',
};
const plainName = (n: string) => n.toLowerCase().replace(/[^a-z]/g, '');
export function fixedPettyTitle(name: string | null | undefined): PettyTitle | null {
  return name ? FIXED_PETTY_TITLES[plainName(name)] ?? null : null;
}
/** The title to show for a person: their fixed title, else what is saved. */
export const pettyTitleFor = (name: string | null | undefined, saved: string | null | undefined): string => fixedPettyTitle(name) ?? saved ?? '';
/** A signature's title as shown now (5A: old signatures show the new titles too). */
export const signatureRole = (s: { name: string; role?: string | null }): string => fixedPettyTitle(s.name) ?? s.role ?? '';

/**
 * A Reviewer (Andy, 2026-11-11, 1B 2A 3B 5B 6B): an outsider who looks around the real system to suggest
 * improvements. They see every area of the organisations ticked on their account, change nothing anywhere (the
 * Firestore rules and the server refuse it; Andy, 2026-11-11), write their reviews in My reviews, and never see pastoral notes,
 * safeguarding, staff accounts, the audit log or the full data download. Only Andy creates them.
 */
export const REVIEWER_ROLE_ID = 'reviewer';
const REVIEWER_SEES: Permission[] = ['people.read', 'people.write', 'attendance.write', 'programs.write', 'gifts.write', 'receipts.issue',
  'followups.manage', 'giving.person.read', 'finance.reports', 'settings.manage', 'pettycash.request', 'pettycash.approve', 'pettycash.authorize',
  'payroll.manage', 'payroll.approve', 'exams.mark', 'exams.manage', 'school.manage', 'fees.balances'];
export const isReviewer = (profile: { roleId?: string } | null | undefined) => profile?.roleId === REVIEWER_ROLE_ID;

/**
 * A Viewer (Andy, 2026-12-16, 1A-7A; first for Josh Mitchel and Wade Haskins): sees everything in the places ticked
 * on their account (money, pastoral notes, private conversations, staff accounts, children's private notes) and may
 * download, but changes nothing anywhere, like a Reviewer. Unlike a Reviewer they are never asked to write reviews,
 * and they never see Speak up reports, so the people who report stay safe (5A). They hold no team.manage, so they
 * never count as an organisation head, and they are left out of every signer, reminder and email list.
 */
export const VIEWER_ROLE_ID = 'viewer';
const VIEWER_SEES: Permission[] = PERMISSIONS.filter((p) => p !== 'team.manage');
export const isViewer = (profile: { roleId?: string } | null | undefined) => profile?.roleId === VIEWER_ROLE_ID;
/** Reviewers and Viewers: they look, and the rules and the server refuse every change they try. */
export const isLookOnly = (profile: { roleId?: string } | null | undefined) => isReviewer(profile) || isViewer(profile);
/** Roles only Andy may give or take away. */
export const ANDY_ONLY_ROLES: readonly string[] = [REVIEWER_ROLE_ID, VIEWER_ROLE_ID];

export const DEFAULT_ROLES: Record<'pastor' | 'admin' | 'head' | 'staff' | 'signatory' | 'principal' | 'trainer' | 'labtech' | 'librarian' | 'usher' | 'finance' | 'helper' | 'teacher' | 'ssteacher' | 'youth' | 'reviewer' | 'viewer', RoleDefinition> = {
  pastor: { name: 'Pastor', isOwner: true, permissions: [...PERMISSIONS] },
  admin: {
    name: 'Admin',
    permissions: [
      'people.read',
      'people.write',
      'attendance.write',
      'programs.write',
      'gifts.write',
      'receipts.issue',
      'followups.manage',
    ],
  },
  // For the person in charge of one organization, such as ADIA or Freedom Hope Center:
  // their organization's everyday work, no money, and they can add Staff for it.
  head: { name: 'Organization head', permissions: [...TEAM_WORK, 'team.manage'] },
  staff: { name: 'Staff', permissions: [...TEAM_WORK] },
  signatory: { name: 'Petty cash signatory', permissions: ['pettycash.request', 'pettycash.approve', 'pettycash.authorize'] },
  principal: { name: 'Principal', permissions: ['people.read', 'people.write', 'attendance.write', 'exams.manage', 'school.manage', 'fees.balances'] },
  // A trainer reads only their department's names-only class list, never people or students (Andy, 2026-10-28).
  trainer: { name: 'Trainer', permissions: ['exams.mark'] },
  // Inventory only, for the departments ticked on their account (Andy, 2026-10-29, 2A).
  labtech: { name: 'Lab technician', permissions: [] },
  // The ADIA library only (Andy, 2026-11-18, 2A); people.read lets them pick the student who borrows.
  librarian: { name: 'Librarian', permissions: ['people.read'] },
  // Freedom Church (Andy, 2026-11-01, 8A): an usher sees only Sunday and People; a finance person only Giving and Petty Cash.
  usher: { name: 'Usher', permissions: ['people.read', 'people.write', 'attendance.write'] },
  finance: { name: 'Finance', permissions: ['people.read', 'gifts.write', 'receipts.issue', 'giving.person.read', 'finance.reports'] },
  // Freedom Hope Centre (Andy, 2026-11-04, 2A): a helper sees only the registers and clubs, with big buttons, and
  // records the time they arrive.
  helper: { name: 'Hope helper', permissions: ['people.read', 'attendance.write'] },
  // A Hope class teacher (Andy, 2026-11-22, 1A-10A): marks their own class's register (Jasper, Rubies, Sapphire,
  // Emerald or Topaz) on the day, sees every child's birthday, and writes in the Teachers' room. Nothing else.
  teacher: { name: 'Class teacher', permissions: ['people.read', 'attendance.write'] },
  // A Freedom Church Sunday school teacher (Andy, 2026-11-23, 9A): counts their own class and writes in the Sunday
  // school room. Their class is on their account (ssClassId); everything goes through the server, so no permissions.
  ssteacher: { name: 'Sunday school teacher', permissions: [] },
  // The Freedom Church youth leader (Andy, 2026-11-24: Sheila): counts the youth meetings, keeps the youth timetable
  // and writes in the Youth room. Everything goes through the server, so no permissions.
  youth: { name: 'Youth leader', permissions: [] },
  reviewer: { name: 'Reviewer', permissions: REVIEWER_SEES },
  viewer: { name: 'Viewer (sees everything, changes nothing)', permissions: VIEWER_SEES },
};

export const USHER_ROLE_ID = 'usher';
export const FINANCE_ROLE_ID = 'finance';
export const HELPER_ROLE_ID = 'helper';
export const TEACHER_ROLE_ID = 'teacher';
export const SS_TEACHER_ROLE = 'ssteacher';
export const YOUTH_LEADER_ROLE = 'youth';
/** A Hope helper or a Hope class teacher: both see only the few Hope pages that are theirs. */
export const isHopeHelperRole = (roleId: string | undefined | null) => roleId === HELPER_ROLE_ID || roleId === TEACHER_ROLE_ID;

export function isDefaultRoleId(id: string): id is keyof typeof DEFAULT_ROLES {
  return Object.prototype.hasOwnProperty.call(DEFAULT_ROLES, id);
}

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/**
 * The permissions a user actually has: everything for an owner role,
 * otherwise the role's permissions plus any grants from the grantable list.
 * Unknown strings are dropped so a typo can never widen access.
 */
export function effectivePermissions(
  role: RoleDefinition | undefined,
  extraPermissions: readonly string[] = [],
): Permission[] {
  if (!role) return [];
  if (role.isOwner) return [...PERMISSIONS];
  const granted = new Set<Permission>();
  for (const p of role.permissions) if (isPermission(p)) granted.add(p);
  for (const raw of extraPermissions) {
    const p = raw === 'pettycash.check' ? 'pettycash.approve' : raw;
    if (isPermission(p) && GRANTABLE_PERMISSIONS.includes(p)) granted.add(p);
  }
  return PERMISSIONS.filter((p) => granted.has(p));
}

export interface AccessProfile {
  active: boolean;
  allOrgs?: boolean;
  orgIds?: readonly string[];
  permissions?: readonly string[];
}

export function can(profile: AccessProfile | null | undefined, permission: Permission): boolean {
  return !!profile?.active && !!profile.permissions?.includes(permission);
}

/**
 * Only Andrew Guya and Doreen Mayaka (also "Doreen Guya") may open Staff accounts and set anyone's
 * password (Andy, 2026-10-24), and only while their account manages users.
 */
export const ACCOUNT_KEEPER_NAMES = ['Andrew Guya', 'Doreen Mayaka', 'Doreen Guya'] as const;
export function canKeepAccounts(profile: (AccessProfile & { displayName?: string }) | null | undefined): boolean {
  const plain = (n: string) => n.toLowerCase().replace(/[^a-z]/g, '');
  return can(profile, 'users.manage') && ACCOUNT_KEEPER_NAMES.some((n) => plain(n) === plain(profile?.displayName ?? ''));
}

/** The Director: Andrew Guya's pastor account. Only he deletes alone, sees the deletion register and puts entries back (Andy, 2026-10-24). */
export function isDirectorProfile(profile: (AccessProfile & { displayName?: string }) | null | undefined): boolean {
  return can(profile, 'users.manage') && (profile?.displayName ?? '').toLowerCase().replace(/[^a-z]/g, '') === 'andrewguya';
}

export function canAccessOrg(profile: AccessProfile | null | undefined, orgId: string): boolean {
  if (!profile?.active) return false;
  return !!profile.allOrgs || !!profile.orgIds?.includes(orgId);
}

export interface TeamAccount {
  roleId: string;
  allOrgs?: boolean;
  orgIds?: readonly string[];
}

/**
 * Whether an organization head (team.manage, not the pastor) may create or change this account:
 * only Staff accounts whose organizations are all among the head's own.
 */
export function canManageTeamAccount(head: AccessProfile | null | undefined, account: TeamAccount): boolean {
  if (!can(head, 'team.manage') || head?.allOrgs) return false;
  if (account.roleId !== TEAM_ROLE_ID || account.allOrgs) return false;
  const orgIds = account.orgIds ?? [];
  return orgIds.length > 0 && orgIds.every((id) => !!head?.orgIds?.includes(id));
}

/**
 * A user's permissions as stored on their account. A trainer never gets
 * people.read, whatever their role document says: they read only their
 * department's names-only class list (Andy, 2026-10-28).
 */
export function accountPermissions(roleId: string, role: RoleDefinition | undefined, extraPermissions: readonly string[] = []): Permission[] {
  const all = effectivePermissions(role, extraPermissions);
  if (roleId === VIEWER_ROLE_ID) return all.filter((p) => p !== 'team.manage');
  return roleId === TRAINER_ROLE_ID ? all.filter((p) => p !== 'people.read') : all;
}

/**
 * "Freedom Church, limited" (Andy, 2026-11-26, 1A-7A): a few church jobs for someone whose own work is elsewhere,
 * without the church on their account, so their other ticks (Hope's cash, children and so on) never reach the
 * church. Diana: Service hosts and Sunday numbers. Elizabeth: Sunday prayer. Only Andy or Doreen set it.
 */
export const LIMITED_TICKS = ['hosts', 'sunday', 'prayer'] as const;
export type LimitedTick = (typeof LIMITED_TICKS)[number];
export const LIMITED_LABELS: Record<LimitedTick, string> = {
  hosts: 'Service hosts: add hosts and plan who hosts each service',
  sunday: 'Sunday numbers: the counts and who checked in at each service (look only)',
  prayer: 'Sunday prayer schedule: add prayer leaders and plan who leads',
};
export interface LimitedProfile extends AccessProfile { displayName?: string; limitedOrgId?: string | null; limitedCan?: readonly string[] }

/** The limited jobs this account has at that church (none when it has the church in full). */
export function limitedCan(profile: LimitedProfile | null | undefined, orgId: string | null | undefined, tick: LimitedTick): boolean {
  return !!profile?.active && !!orgId && profile.limitedOrgId === orgId && (profile.limitedCan ?? []).includes(tick);
}

/** Who plans the Sunday prayer schedule (Andy, 2026-11-26): Andy and Doreen, and the limited "Sunday prayer" tick (Elizabeth). */
export function isPrayerManager(profile: LimitedProfile | null | undefined, orgId?: string): boolean {
  if (!profile?.active) return false;
  if (canKeepAccounts(profile)) return !orgId || canAccessOrg(profile, orgId);
  return orgId ? limitedCan(profile, orgId, 'prayer') : (profile.limitedCan ?? []).includes('prayer') && !!profile.limitedOrgId;
}

/** Who plans the Service hosts at a church: the church's own "Service hosts" tick (or users.manage), or the limited one (Diana). */
export function isHostManagerAt(profile: LimitedProfile | null | undefined, orgId: string): boolean {
  if (!profile?.active) return false;
  return (canAccessOrg(profile, orgId) && (can(profile, 'rota.manage') || can(profile, 'users.manage'))) || limitedCan(profile, orgId, 'hosts');
}
