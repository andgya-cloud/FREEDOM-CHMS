import { COUNTER_INFO, COUNTER_JOBS } from '../../../functions/src/shared/counters';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { formatPhone, isPhoneLogin, normalizePhone, phoneLoginEmail, phoneOfLogin } from '../../../functions/src/shared/phone';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../firebase';
import { useAuth, type Profile } from '../../state/AuthContext';
import { useOrg } from '../../state/OrgContext';
import { useRoles } from '../../state/useRoles';
import { useSchool } from '../../state/useSchool';
import { useToast } from '../../state/ToastContext';
import { friendlyError } from '../../lib/errors';
import { generateTemporaryPassword } from '../../lib/generatePassword';
import { PasswordChecklist } from '../../components/PasswordChecklist';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { COMMON_DEPARTMENT } from '../../../functions/src/shared/commonCourses';
import { HOPE_CLASSES, classLabel } from '../../../functions/src/shared/hopeClasses';
import { cleanClasses, DEFAULT_SS_CLASSES, SS_HEAD_CLASS, SS_HEAD_LABEL, ssClassWithLeader, type SsClass } from '../../../functions/src/shared/sundaySchool';
import { canKeepAccounts, LIMITED_LABELS, LIMITED_TICKS, GRANTABLE_PERMISSIONS, HELPER_ROLE_ID, TEACHER_ROLE_ID, ANDY_ONLY_ROLES, isDirectorProfile, PERMISSION_LABELS, PETTY_TITLES, fixedPettyTitle, LABTECH_ROLE_ID, LIBRARIAN_ROLE_ID, PRINCIPAL_ROLE_ID, SIGNATORY_ROLE_ID, TEAM_ROLE_ID, TRAINER_ROLE_ID } from '../../../functions/src/shared/permissions';
import { PasswordInput } from '../../components/PasswordInput';
import { passwordProblems } from '../../../functions/src/shared/password';
import { passwordProof } from '../../lib/pettyPin';

interface FormState {
  displayName: string;
  email: string;
  roleId: string;
  allOrgs: boolean;
  orgIds: string[];
  extraPermissions: string[];
  /** "Freedom Church, limited" jobs (Andy, 2026-11-26): hosts, sunday, prayer. */
  limitedCan: string[];
  /** The Sunday numbers they key in (Andy, 2026-11-29, 3B). */
  keyInJobs: string[];
  password: string;
  active: boolean;
  pettyTitle: string;
  phone: string;
  /** A trainer's departments: ADIA programme ids. */
  departments: string[];
  /** Classes ticked under v107, by name, until the programmes load. */
  legacyClasses: string[];
  inventory: string[];
  hopeClasses: string[];
  /** A Sunday school teacher's class (Andy, 2026-11-23, 9A). */
  ssClass: string;
}

const ROLE_HINTS: Record<string, string> = {
  admin: ': everyday work, including recording gifts and receipts',
  head: ': runs one organization and adds its staff, never sees money',
  staff: ': everyday work in their organization, never sees money',
  signatory: ': raises and signs petty cash requests, top-ups and resets, and sees nothing else',
  principal: ': ADIA students, attendance, Exam Records and graduation, with each student\'s fee balance; nothing else',
  trainer: ': keys in marks for their own ADIA classes in Exam Records, and sees nothing else',
  labtech: ': counts their ADIA department\'s inventory, and sees nothing else',
  librarian: ': runs the ADIA library (lends and returns books), and sees nothing else',
  viewer: ': sees everything in the places you tick (money, pastoral notes, conversations, staff accounts, children\'s notes) and can download, but cannot change anything. Never sees Speak up reports and gets no reminders',
  reviewer: ': an outsider who reviews the app. Sees every area of the places you tick, changes nothing, and writes reviews in My reviews for you to answer. Never sees pastoral notes, private conversations, staff accounts or the full download',
  ssteacher: ': Freedom Church only: counts their own Sunday school class (it adds into Children) and writes in the Sunday school room. Nothing else',
  youth: ': Freedom Church only: counts the youth meetings (a Sunday meeting adds into the Sunday total), keeps the youth timetable and writes in the Youth room. Nothing else',
  teacher: ': Freedom Hope Centre only: marks their own class\'s register, sees the children\'s birthdays and writes in the Teachers\' room. Nothing else',
  helper: ': Freedom Hope Centre only: says when they arrive, marks the children\'s and club registers with big buttons, and sees nothing else',
};

const EMPTY: FormState = { displayName: '', email: '', roleId: 'admin', allOrgs: false, orgIds: [], extraPermissions: [], limitedCan: [], keyInJobs: [], password: '', active: true, pettyTitle: '', phone: '', departments: [], legacyClasses: [], inventory: [], hopeClasses: [], ssClass: '' };

export function UserFormPage() {
  const { uid } = useParams();
  const isNew = !uid;
  const { profile: me, can } = useAuth();
  const { organizations } = useOrg();
  // An organization head (not the pastor) adds Staff for their own organizations only; the server checks this too.
  const teamOnly = !can('users.manage');
  const myOrgs = teamOnly ? organizations.filter((o) => me?.orgIds?.includes(o.id)) : organizations;
  const roles = useRoles();
  // The Sunday school classes of the churches here (Andy, 2026-11-23, 2A 9A).
  const [ssClasses, setSsClasses] = useState<SsClass[]>([]);
  const churchIds = organizations.filter((o) => o.type === 'church_campus').map((o) => o.id).join(',');
  useEffect(() => {
    if (!churchIds) return;
    Promise.all(churchIds.split(',').map((id) => getDoc(doc(db, `organizations/${id}/sundaySchool/settings`)).then((d) => (d.exists() && Array.isArray(d.get('classes')) ? cleanClasses(d.get('classes')) : DEFAULT_SS_CLASSES)).catch(() => DEFAULT_SS_CLASSES)))
      .then((lists) => setSsClasses(lists.flat()));
  }, [churchIds]);
  const toast = useToast();
  const navigate = useNavigate();
  const [form, setForm] = useState<FormState>(() => ({
    ...EMPTY, password: generateTemporaryPassword(),
    ...(teamOnly ? { roleId: TEAM_ROLE_ID, orgIds: me?.orgIds?.length === 1 ? [...me.orgIds] : [] } : {}),
  }));
  const [loaded, setLoaded] = useState(isNew);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [resetPw, setResetPw] = useState('');
  const [pwDone, setPwDone] = useState<{ email: string; works: boolean; temporary: string } | null>(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const tempPwId = useId();

  useEffect(() => {
    if (!uid) return;
    return onSnapshot(doc(db, 'users', uid), (snap) => {
      const u = snap.data() as Profile | undefined;
      if (u) {
        setForm({
          displayName: u.displayName, email: u.email, roleId: u.roleId, allOrgs: u.allOrgs, orgIds: u.orgIds ?? [],
          extraPermissions: [...new Set((u.extraPermissions ?? []).map((x: string) => (x === 'pettycash.check' ? 'pettycash.approve' : x)))], limitedCan: u.limitedCan ?? [], keyInJobs: u.keyInJobs ?? [], password: '', active: u.active, pettyTitle: u.pettyTitle ?? '', phone: formatPhone(u.phone) || '', departments: u.trainerCourseIds ?? [], legacyClasses: u.trainerCourseIds ? [] : u.registerClasses ?? [], inventory: u.inventoryCourseIds ?? [], hopeClasses: u.hopeClassIds ?? [], ssClass: u.ssClassId ?? '',
        });
      }
      setLoaded(true);
    });
  }, [uid]);

  const role = roles.find((r) => r.id === form.roleId);
  const signatory = form.roleId === SIGNATORY_ROLE_ID;
  // The principal works at ADIA only, with no extra ticks (Andy, 2026-10-25).
  // A trainer works at ADIA only too, in Exam Records (Andy, 2026-10-25).
  // A lab technician works at ADIA only, on inventory (Andy, 2026-10-29).
  const principal = form.roleId === PRINCIPAL_ROLE_ID || form.roleId === TRAINER_ROLE_ID || form.roleId === LABTECH_ROLE_ID || form.roleId === LIBRARIAN_ROLE_ID;
  // Trainers, lab technicians and staff can be in charge of a department's inventory (Andy, 2026-10-29, 2A).
  const counts = !teamOnly && ['trainer', 'labtech', 'staff', 'head'].includes(form.roleId);
  const colleges = organizations.filter((o) => o.type === 'college').map((o) => o.id);
  // A trainer's department: one of ADIA's programmes (Andy, 2026-10-28, 1A).
  const school = useSchool(form.roleId === TRAINER_ROLE_ID || counts ? colleges[0] ?? '' : '');
  const programmes = school.courses.filter((c) => c.active !== false);
  // An account saved with register classes by name picks up those programmes once they load.
  useEffect(() => {
    if (!form.legacyClasses.length || !programmes.length) return;
    setForm((f) => ({ ...f, departments: programmes.filter((c) => f.legacyClasses.includes(c.name)).map((c) => c.id), legacyClasses: [] }));
  }, [form.legacyClasses, programmes.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // The voucher title is for the petty cash signatories, the pastor included when they sign.
  const showTitle = !teamOnly && (signatory || !!role?.isOwner);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));
  // "Freedom Church, limited" (Andy, 2026-11-26): for someone whose own work is elsewhere; set by Andy or Doreen.
  const keeper = canKeepAccounts(me);
  const limitedShown = keeper && !teamOnly && !form.allOrgs && !form.orgIds.some((id) => organizations.find((o) => o.id === id)?.type === 'church_campus');
  // Key in Sunday numbers (Andy, 2026-11-29): for someone who reaches the church, fully or with the Sunday tick.
  const keyInShown = keeper && !teamOnly && (form.allOrgs || form.orgIds.some((id) => organizations.find((o) => o.id === id)?.type === 'church_campus') || (limitedShown && form.limitedCan.includes('sunday')));
  const toggleKeyIn = (j: string) => setForm((f) => ({ ...f, keyInJobs: f.keyInJobs.includes(j) ? f.keyInJobs.filter((x) => x !== j) : [...f.keyInJobs, j] }));
  const toggleLimited = (t: string) => setForm((f) => ({ ...f, limitedCan: f.limitedCan.includes(t) ? f.limitedCan.filter((x) => x !== t) : [...f.limitedCan, t] }));
  const toggle = (k: 'orgIds' | 'extraPermissions', v: string) =>
    setForm((f) => ({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (form.displayName.trim().length < 2) return setError('Enter the person’s name.');
    if (isNew && !/^\S+@\S+\.\S+$/.test(form.email) && !normalizePhone(form.email)) return setError('Enter a valid email, or their WhatsApp number, e.g. 0712 345 678.');
    if (isNew && passwordProblems(form.password, form.email).length) return setError('The temporary password is not strong enough.');
    if (!role?.isOwner && !form.allOrgs && form.orgIds.length === 0) return setError('Choose at least one organization.');
    if (signatory && !form.pettyTitle && !fixedPettyTitle(form.displayName)) return setError('Choose the title printed under their signature.');
    if (principal && (form.allOrgs || form.orgIds.some((id) => !colleges.includes(id)))) return setError(`The ${form.roleId === TRAINER_ROLE_ID ? 'trainer' : form.roleId === LABTECH_ROLE_ID ? 'lab technician' : form.roleId === LIBRARIAN_ROLE_ID ? 'librarian' : 'principal'} works at ADIA only. Untick the other organizations.`);
    if (form.roleId === LABTECH_ROLE_ID && form.inventory.length === 0) return setError('Tick the department whose inventory they count.');
    if (form.roleId === 'ssteacher' && !form.ssClass) return setError('Pick the Sunday school class this teacher counts.');
    if (form.roleId === TEACHER_ROLE_ID && !teamOnly && form.hopeClasses.length === 0) return setError('Tick the class this teacher marks, for example Topaz.');
    if (form.roleId === TRAINER_ROLE_ID && !teamOnly && form.departments.length === 0) return setError('Tick the department this trainer teaches.');
    if (form.phone.trim() && !normalizePhone(form.phone)) return setError('Check the WhatsApp number, e.g. 0712 345 678.');
    setBusy(true);
    try {
      const payload = teamOnly
        ? { displayName: form.displayName.trim(), orgIds: form.orgIds, phone: form.phone.trim() }
        : {
          displayName: form.displayName.trim(), roleId: form.roleId, allOrgs: form.allOrgs, orgIds: form.orgIds,
          extraPermissions: role?.isOwner || signatory || principal || form.roleId === TEACHER_ROLE_ID || form.roleId === 'ssteacher' || form.roleId === 'youth' ? [] : form.extraPermissions,
          pettyTitle: showTitle ? fixedPettyTitle(form.displayName) ?? form.pettyTitle : '',
          phone: form.phone.trim(),
          departments: form.roleId === TRAINER_ROLE_ID ? form.departments : [],
          inventoryDepartments: counts ? form.inventory : [],
          hopeClasses: form.roleId === HELPER_ROLE_ID || form.roleId === TEACHER_ROLE_ID ? form.hopeClasses : [],
          ...(form.roleId === 'ssteacher' ? { ssClass: form.ssClass } : {}),
          // Only Mr Andrew or Doreen change these; the server checks too.
          ...(keeper ? { limitedCan: limitedShown ? form.limitedCan : [], keyInJobs: keyInShown ? form.keyInJobs : [] } : {}),
        };
      if (isNew) {
        // No email? Their WhatsApp number becomes the sign-in (Andy, 2026-11-23); they sign in with the password alone.
        const typed = form.email.trim();
        const loginEmail = typed.includes('@') ? typed : phoneLoginEmail(typed || form.phone) ?? typed;
        await httpsCallable(functions, 'createUser')({ ...payload, phone: form.phone.trim() || (typed.includes('@') ? '' : typed), email: loginEmail, password: form.password });
        const wa = normalizePhone(form.phone.trim() || (typed.includes('@') ? '' : typed))?.replace(/\D/g, '');
        if (wa && isPhoneLogin(loginEmail)) {
          const first = form.displayName.trim().split(' ')[0];
          const text = `Hello ${first}, welcome to Insight-IQ for Freedom Church.\nOpen ${location.origin} on your phone and type this password: ${form.password}\nYou will then choose your own password. Save the page to your home screen.`;
          window.open(`https://wa.me/${wa}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
        }
        toast.show(`Account created. Give ${form.displayName.split(' ')[0]} the temporary password: ${form.password}`);
      } else {
        await httpsCallable(functions, 'updateUser')({ uid, ...payload });
        toast.show('Account updated.');
      }
      navigate('/settings/users');
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  }

  async function setActive(active: boolean) {
    setConfirmOff(false);
    try {
      await httpsCallable(functions, 'updateUser')({ uid, active });
      toast.show(active ? 'Account switched on.' : 'Account switched off and signed out everywhere.');
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  async function deleteAccount() {
    setConfirmDelete(false);
    try {
      await httpsCallable(functions, 'deleteUser')({ uid });
      toast.show(`${form.displayName}'s account was deleted.`);
      navigate('/settings/users');
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  async function resetPassword() {
    setError('');
    const pw = resetPw || generateTemporaryPassword(form.email);
    if (passwordProblems(pw, form.email).length) return setError('The new password is not strong enough.');
    try {
      const keep = !!resetPw;
      const res = await httpsCallable<object, { ok: boolean; loginEmail?: string }>(functions, 'resetUserPassword')({ uid, password: pw, keep });
      setResetPw('');
      const loginEmail = res.data.loginEmail || form.email;
      // Prove it at once with a real sign-in, so a problem shows here and not later at the signing box.
      const works = await passwordProof('', loginEmail, pw).then(() => true).catch(() => false);
      setPwDone({ email: loginEmail, works, temporary: keep ? '' : pw });
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  if (!loaded) return <div className="page"><p>Loading…</p></div>;

  return (
    <div className="page narrow">
      <p><Link to="/settings/users">← Staff accounts</Link></p>
      <h1>{isNew ? 'Add a staff account' : form.displayName}</h1>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Full name</span>
          <input value={form.displayName} onChange={(e) => set('displayName', e.target.value)} />
        </label>
        <label className="field">
          <span>Email or WhatsApp number</span>
          <input type="text" inputMode="email" value={isPhoneLogin(form.email) ? `${formatPhone(phoneOfLogin(form.email))} (WhatsApp sign-in)` : form.email} disabled={!isNew} onChange={(e) => set('email', e.target.value)} />
          {isNew && <small className="hint">No email? Type their WhatsApp number. They sign in with the password alone, and the password goes to them on WhatsApp.</small>}
        </label>
        {teamOnly ? (
          <p className="hint">Role: <strong>Staff</strong>. They can record people, attendance, programmes and follow-ups, and never see money.</p>
        ) : (
          <fieldset className="field">
            <legend>Role</legend>
            {roles.filter((r) => !ANDY_ONLY_ROLES.includes(r.id) || isDirectorProfile(me) || form.roleId === r.id).map((r) => (
              <label key={r.id} className="check">
                <input type="radio" name="role" checked={form.roleId === r.id} onChange={() => setForm((f) => (r.id === PRINCIPAL_ROLE_ID || r.id === TRAINER_ROLE_ID || r.id === LABTECH_ROLE_ID || r.id === LIBRARIAN_ROLE_ID ? { ...f, roleId: r.id, allOrgs: false, orgIds: colleges } : { ...f, roleId: r.id }))} disabled={uid === me?.uid} />
                <span><strong>{r.name}</strong>{r.isOwner ? ': full access to everything' : ROLE_HINTS[r.id] ?? ''}</span>
              </label>
            ))}
          </fieldset>
        )}

        {!role?.isOwner && (
          <>
            <fieldset className="field">
              <legend>Organizations</legend>
              {!teamOnly && (
                <label className="check">
                  <input type="checkbox" checked={form.allOrgs} onChange={(e) => set('allOrgs', e.target.checked)} />
                  <span>All organizations, including new ones</span>
                </label>
              )}
              {!form.allOrgs && myOrgs.map((o) => (
                <label key={o.id} className="check">
                  <input type="checkbox" checked={form.orgIds.includes(o.id)} onChange={() => toggle('orgIds', o.id)} />
                  <span>{o.name}</span>
                </label>
              ))}
            </fieldset>
            {!teamOnly && !signatory && !principal && form.roleId !== TEACHER_ROLE_ID && form.roleId !== 'ssteacher' && form.roleId !== 'youth' && <fieldset className="field">
              <legend>Also allow</legend>
              <p className="hint">Off by default for admins.</p>
              {GRANTABLE_PERMISSIONS.map((p) => (
                <label key={p} className="check">
                  <input type="checkbox" checked={form.extraPermissions.includes(p)} onChange={() => toggle('extraPermissions', p)} />
                  <span>{PERMISSION_LABELS[p]}</span>
                </label>
              ))}
            </fieldset>}
            {limitedShown && <fieldset className="field">
              <legend>Freedom Church, limited</legend>
              <p className="hint">Only these jobs at Freedom Church. Nothing else there opens, even with the ticks above. Only Mr Andrew or Doreen can set this.</p>
              {LIMITED_TICKS.map((t) => (
                <label key={t} className="check">
                  <input type="checkbox" checked={form.limitedCan.includes(t)} onChange={() => toggleLimited(t)} />
                  <span>{LIMITED_LABELS[t]}</span>
                </label>
              ))}
            </fieldset>}
            {keyInShown && <fieldset className="field">
              <legend>Key in Sunday numbers</legend>
              <p className="hint">The numbers they type in on Sunday. Each one locks 10 minutes after they save it, and you get an email. Only Mr Andrew or Doreen can set this.</p>
              {COUNTER_JOBS.map((j) => (
                <label key={j} className="check">
                  <input type="checkbox" checked={form.keyInJobs.includes(j)} onChange={() => toggleKeyIn(j)} />
                  <span>{COUNTER_INFO[j].label}</span>
                </label>
              ))}
              <button type="button" className="btn btn-quiet align-start" onClick={() => set('keyInJobs', form.keyInJobs.length === COUNTER_JOBS.length ? [] : [...COUNTER_JOBS])}>
                {form.keyInJobs.length === COUNTER_JOBS.length ? 'Untick all' : 'Tick all six'}
              </button>
            </fieldset>}
          </>
        )}

        {form.roleId === TRAINER_ROLE_ID && !teamOnly && (
          <fieldset className="field">
            <legend>Department</legend>
            {programmes.length === 0 ? <p className="small muted">ADIA has no programmes yet.</p> : programmes.map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" checked={form.departments.includes(c.id)}
                  onChange={() => setForm((f) => ({ ...f, departments: f.departments.includes(c.id) ? f.departments.filter((x) => x !== c.id) : [...f.departments, c.id] }))} />
                {c.name}
              </label>
            ))}
            {programmes.length > 0 && (
              <label className="check">
                <input type="checkbox" checked={form.departments.includes(COMMON_DEPARTMENT)}
                  onChange={() => setForm((f) => ({ ...f, departments: f.departments.includes(COMMON_DEPARTMENT) ? f.departments.filter((x) => x !== COMMON_DEPARTMENT) : [...f.departments, COMMON_DEPARTMENT] }))} />
                Common courses
              </label>
            )}
            <small className="hint">They see only this department's students (names and admission numbers), mark its register for today or yesterday, and key in marks for its courses given to them in Exam Records. With Common courses, they also see the cohorts their common courses are taught to. Nothing else.</small>
          </fieldset>
        )}

        {form.roleId === 'ssteacher' && (
          <label className="field">
            <span>Sunday school class</span>
            <select value={form.ssClass} onChange={(e) => set('ssClass', e.target.value)}>
              <option value="">Pick the class…</option>
              <option value={SS_HEAD_CLASS}>{SS_HEAD_LABEL} (Dorothy: sees every class)</option>
              {ssClasses.map((c) => <option key={c.id} value={c.id}>{ssClassWithLeader(c)}</option>)}
            </select>
            <small className="hint">{ssClasses.length ? 'The teacher counts this class on Sunday and writes in the Sunday school room. The head of Sunday school sees every class, every post and keeps the class list. Tick Freedom Church above.' : 'No classes yet: Dorothy adds them on the Sunday school page (More, then Sunday school).'}</small>
          </label>
        )}
        {(form.roleId === HELPER_ROLE_ID || form.roleId === TEACHER_ROLE_ID) && !teamOnly && (
          <fieldset className="field">
            <legend>Class register (Hope Centre)</legend>
            {HOPE_CLASSES.map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" checked={form.hopeClasses.includes(c.id)}
                  onChange={() => setForm((f) => ({ ...f, hopeClasses: f.hopeClasses.includes(c.id) ? f.hopeClasses.filter((x) => x !== c.id) : [...f.hopeClasses, c.id] }))} />
                {classLabel(c)}
              </label>
            ))}
            {form.roleId === TEACHER_ROLE_ID ? <small className="hint">The class teacher marks this class's register on the day (and can fix it until the day ends), sees every child's birthday, and writes in the Teachers' room. Nothing else.</small>
              : <small className="hint">A class volunteer sees only this class on the Registers page and marks Present, Late, Absent or Excused one child at a time. Leave empty to let them mark every child.</small>}
          </fieldset>
        )}

        {counts && (
          <fieldset className="field">
            <legend>In charge of inventory</legend>
            {programmes.length === 0 ? <p className="small muted">ADIA has no programmes yet.</p> : programmes.map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" checked={form.inventory.includes(c.id)}
                  onChange={() => setForm((f) => ({ ...f, inventory: f.inventory.includes(c.id) ? f.inventory.filter((x) => x !== c.id) : [...f.inventory, c.id] }))} />
                {c.name}
              </label>
            ))}
            <small className="hint">They fill in this department's inventory form at the start and the end of each cohort and get the deadline reminders. Leave empty if they don't count inventory.</small>
          </fieldset>
        )}

        {showTitle && (
          <label className="field">
            <span>Title on petty cash vouchers</span>
            {fixedPettyTitle(form.displayName) ? (
              <input value={fixedPettyTitle(form.displayName)!} readOnly disabled />
            ) : (
            <select value={form.pettyTitle} onChange={(e) => set('pettyTitle', e.target.value)}>
              <option value="">{signatory ? 'Choose a title' : 'None'}</option>
              {PETTY_TITLES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            )}
            <small className="hint">{fixedPettyTitle(form.displayName) ? 'Fixed for this person (Andy, 18 Dec 2026).' : 'Printed under their signature.'} Any three stakeholders approve a request.</small>
          </label>
        )}

        <label className="field">
          <span>WhatsApp number</span>
          <input type="tel" inputMode="tel" autoComplete="off" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="e.g. 0712 345 678" />
          <small className="hint">Petty cash notices (please approve, approved) go to this number and to their email.</small>
        </label>

        {isNew && (
          <div className="field">
            <label htmlFor={tempPwId}>Temporary password</label>
            <div className="input-with-button">
              <PasswordInput id={tempPwId} shown autoComplete="new-password" value={form.password} onChange={(e) => set('password', e.target.value)} />
              <button type="button" className="btn btn-quiet" onClick={() => set('password', generateTemporaryPassword(form.email))}>New</button>
            </div>
            <PasswordChecklist password={form.password} email={form.email} />
            <small className="hint">They will be asked to choose their own password at first sign-in.</small>
          </div>
        )}

        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Create account' : 'Save changes'}</button>
      </form>

      {!isNew && uid !== me?.uid && (
        <section className="card">
          <h2>Password</h2>
          <div className="input-with-button">
            <PasswordInput shown autoComplete="new-password" placeholder="Leave empty to generate one" value={resetPw} onChange={(e) => setResetPw(e.target.value)} />
            <button type="button" className="btn" onClick={() => { setPwDone(null); void resetPassword(); }}>Set password</button>
          </div>
          <small className="hint">Type the password you want {form.displayName.split(' ')[0] || 'them'} to use. It works for signing in and for signing petty cash.</small>
          {pwDone && (pwDone.works
            ? <p className="small" role="status">✓ Saved and checked. {form.displayName.split(' ')[0]} signs in with <strong>{pwDone.email}</strong>{pwDone.temporary ? <> and the temporary password <strong>{pwDone.temporary}</strong> (they will choose their own)</> : ' and the password you typed'}. The same password signs petty cash.</p>
            : <p className="error" role="alert">The password was saved for petty cash signing, but a test sign-in with {pwDone.email} failed. Check that this is their sign-in email.</p>)}
          <h2>Access</h2>
          {form.active
            ? <button type="button" className="btn btn-danger" onClick={() => setConfirmOff(true)}>Switch off this account</button>
            : <button type="button" className="btn" onClick={() => setActive(true)}>Switch account back on</button>}
          <h2>Delete staff member</h2>
          <p className="hint">Removes their sign-in for good. What they recorded stays, with their name on it. To stop them only for a while, switch the account off instead.</p>
          <button type="button" className="btn btn-danger" onClick={() => setConfirmDelete(true)}>Delete this account</button>
        </section>
      )}

      <ConfirmDialog
        open={confirmOff}
        title="Switch off this account?"
        body="They will be signed out on every device and cannot sign in until you switch the account back on. Their past work stays."
        confirmLabel="Switch off"
        danger
        onConfirm={() => void setActive(false)}
        onCancel={() => setConfirmOff(false)}
      />
      <ConfirmDialog
        open={confirmDelete}
        title={`Delete ${form.displayName}'s account?`}
        body="They will be signed out and can never sign in with this account again. This cannot be undone. Their past work stays."
        confirmLabel="Delete account"
        danger
        onConfirm={() => void deleteAccount()}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}
