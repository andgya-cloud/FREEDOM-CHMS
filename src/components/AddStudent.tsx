import { useState, type FormEvent } from 'react';
import { useAuth } from '../state/AuthContext';
import type { Organization } from '../state/OrgContext';
import { useToast } from '../state/ToastContext';
import { useCohorts, useEnrollments, type Program } from '../state/usePrograms';
import { addNewStudent, enrol } from '../lib/programWrites';
import { friendlyError } from '../lib/errors';
import { useSavedMessage } from '../lib/useSavedMessage';
import { PersonPicker } from './PersonPicker';
import { localDateKey } from '../../functions/src/shared/datetime';
import { normalizePhone } from '../../functions/src/shared/phone';

/**
 * "Add a student" (Andy, 2026-12-01, 1B 2A 3A 4A 5A 6A): on each programme
 * page and on the Programmes list. Pick someone already in People, or type a
 * new name and phone and they join People (as Regular) and the class in one go.
 * Programme leaders (programs.write) can do it; one student at a time.
 */
export function AddStudent({ org, programs, label = 'Add a student' }: { org: Organization; programs: Program[]; label?: string }) {
  const [open, setOpen] = useState(false);
  if (programs.length === 0) return null;
  if (!open) {
    return <button type="button" className="btn btn-primary align-start" onClick={() => setOpen(true)}>{label}</button>;
  }
  return <AddStudentForm org={org} programs={programs} onClose={() => setOpen(false)} />;
}

function AddStudentForm({ org, programs, onClose }: { org: Organization; programs: Program[]; onClose: () => void }) {
  const toast = useToast();
  const saved = useSavedMessage();
  const { can } = useAuth();
  const single = programs.length === 1;
  const [programId, setProgramId] = useState(single ? programs[0].id : '');
  const program = programs.find((p) => p.id === programId);
  const { cohorts: allCohorts } = useCohorts(org.id, programId || '__none__');
  const cohorts = allCohorts.filter((c) => c.active);
  const { all } = useEnrollments(org.id, { programId: programId || '__none__' });
  const [who, setWho] = useState<{ id: string | null; name: string }>({ id: null, name: '' });
  const [phone, setPhone] = useState('');
  const [chosen, setCohortId] = useState<string | null | undefined>(undefined);
  const cohortId = chosen === undefined ? cohorts[0]?.id ?? null : chosen;

  const existing = who.id ? all.find((e) => e.personId === who.id) : undefined;
  const alreadyIn = !!existing && !existing.deletedAt && existing.status !== 'dropped';
  const canAddNew = can('people.write');
  const name = who.name.trim().replace(/\s+/g, ' ');
  const isNew = !who.id && name.length >= 3 && canAddNew;
  const phoneTyped = phone.trim();
  const number = phoneTyped ? normalizePhone(phoneTyped) : null;
  const phoneOk = !phoneTyped || !!number;
  const ready = !!program && (who.id ? !alreadyIn : isNew && phoneOk);

  function reset() {
    setWho({ id: null, name: '' });
    setPhone('');
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || !program) return;
    const today = localDateKey(new Date(), org.timeZone);
    try {
      if (who.id) {
        enrol(org.id, program.id, who.id, cohortId, today, existing).catch((err) => toast.show(friendlyError(err)));
        toast.show(saved(`${who.name} added to ${program.name}`));
      } else {
        addNewStudent(org.id, program.id, cohortId, today, { fullName: name, phone: number })
          .synced.catch((err) => toast.show(friendlyError(err)));
        toast.show(saved(`${name} added to People and to ${program.name}`));
      }
      reset();
    } catch (err) {
      toast.show(friendlyError(err));
    }
  }

  return (
    <form className="form enrol-form" onSubmit={submit}>
      <h3>Add a student</h3>
      {!single && (
        <label className="field">
          <span>Programme</span>
          <select value={programId} onChange={(e) => { setProgramId(e.target.value); setCohortId(undefined); }}>
            <option value="">Choose…</option>
            {programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      <PersonPicker
        label="Name"
        value={who}
        onChange={setWho}
        orgId={org.id}
        allowFreeText={canAddNew}
        hint={canAddNew ? 'Type their name. Pick them if they show up; if not, they are added as new.' : 'Type a name or phone number.'}
      />
      {alreadyIn && program && <p className="hint">{who.name} is already in {program.name}.</p>}
      {isNew && (
        <label className="field">
          <span>Phone number (if you have it)</span>
          <input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="07XX XXX XXX" />
          <small className="hint">{phoneOk ? `${name} is new, so they are added to People too.` : 'That number does not look right.'}</small>
        </label>
      )}
      {cohorts.length > 0 && (
        <label className="field">
          <span>Cohort</span>
          <select value={cohortId ?? ''} onChange={(e) => setCohortId(e.target.value || null)}>
            {cohorts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value="">No cohort (joins any class)</option>
          </select>
        </label>
      )}
      <div className="cleanup-head-actions">
        <button type="submit" className="btn btn-primary" disabled={!ready}>{isNew ? 'Add new student' : 'Add student'}</button>
        <button type="button" className="btn btn-quiet" onClick={onClose}>Done</button>
      </div>
    </form>
  );
}
