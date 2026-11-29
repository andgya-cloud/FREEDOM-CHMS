import { useCallback, useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../firebase';
import { useAuth } from '../../state/AuthContext';
import { clockTime, COUNTER_INFO, KEY_IN_MINUTES, type CounterJob } from '../../../functions/src/shared/counters';

type Job = { job: CounterJob; value: number | null; fromClasses: boolean; mine: boolean; lockAt: number | null; block: string };
type Info = { church: string; today: string; now: number; services: { name: string; jobs: Job[] }[] };

const call = <R,>(data: Record<string, unknown>) => httpsCallable<typeof data, R>(functions, 'serviceCounters', { timeout: 30_000 })(data).then((r) => r.data);

/**
 * "Key in today's numbers" (Andy, 2026-11-29, 1A 2A 3B 4A-10A): the numbers Andy or Doreen gave this person (Diana
 * all six). Each number can be corrected for 10 minutes after it is first saved, then it locks. Andy sees them
 * live on the Sunday page and gets one email when the person's numbers lock.
 */
export function KeyInCard({ orgId }: { orgId: string }) {
  const { profile } = useAuth();
  const has = (profile?.keyInJobs ?? []).length > 0;
  const [info, setInfo] = useState<Info | null>(null);
  const [service, setService] = useState('');
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  const [skew, setSkew] = useState(0);
  const [, tick] = useState(0);

  const take = useCallback((i: Info) => {
    setInfo(i);
    setSkew(i.now - Date.now());
    setService((s) => (i.services.some((x) => x.name === s) ? s : i.services[0]?.name ?? ''));
  }, []);
  const load = useCallback(() => call<Info>({ action: 'keyInfo', orgId }).then(take)
    .catch((e: { message?: string }) => setError(e.message ?? 'Could not open the numbers.')), [orgId, take]);
  useEffect(() => { if (has && orgId) void load(); }, [has, orgId, load]);
  // The "locks at" lines change on their own.
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 20_000); return () => clearInterval(t); }, []);
  useEffect(() => { setTyped({}); setDone(''); }, [service]);

  if (!has) return null;
  const s = info?.services.find((x) => x.name === service);
  const now = Date.now() + skew;
  const open = (j: Job) => !j.fromClasses && !j.block && !(j.lockAt && now >= j.lockAt);

  async function save() {
    if (!s) return;
    const values: Record<string, number> = {};
    for (const j of s.jobs) {
      const v = typed[j.job];
      if (v !== undefined && v.trim() !== '' && open(j)) values[j.job] = Math.max(0, Math.floor(Number(v) || 0));
    }
    if (!Object.keys(values).length) return setError('Type at least one number first.');
    setBusy(true);
    setError('');
    setDone('');
    try {
      take(await call<Info>({ action: 'keyIn', orgId, service: s.name, values }));
      setTyped({});
      setDone(`Saved ✓ You can still correct it for ${KEY_IN_MINUTES} minutes.`);
    } catch (e) {
      setError((e as { message?: string }).message ?? 'Could not save. Please try again.');
      void load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack">
      <h2>Key in today's numbers</h2>
      {!info && !error && <p className="muted">Loading…</p>}
      {info && info.services.length === 0 && <p className="muted">There is no service today. On Sunday, or on the day of a special service in the calendar, you can key in the numbers here.</p>}
      {info && info.services.length > 1 && (
        <label className="field"><span>Which service?</span>
          <select value={service} onChange={(e) => setService(e.target.value)}>
            {info.services.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
          </select>
        </label>
      )}
      {info && info.services.length === 1 && <p className="muted" style={{ margin: 0 }}>{service}</p>}
      {s && (
        <>
          {s.jobs.map((j) => {
            const label = COUNTER_INFO[j.job].label;
            const locked = !!j.lockAt && now >= j.lockAt;
            return (
              <label key={j.job} className="field">
                <span>{COUNTER_INFO[j.job].emoji} {label}</span>
                {open(j) ? (
                  <input type="number" inputMode="numeric" min={0} value={typed[j.job] ?? (j.value ?? '').toString()}
                    onFocus={(e) => e.target.select()} onChange={(e) => setTyped((t) => ({ ...t, [j.job]: e.target.value }))} aria-label={`${label} number`} />
                ) : <strong>{j.value ?? 0}</strong>}
                <small className="hint">
                  {j.fromClasses ? 'Counted by the Sunday school teachers.'
                    : j.block ? j.block
                      : locked ? `Locked at ${clockTime(j.lockAt!)}. To change it, ask Mr Andrew or Doreen.`
                        : j.lockAt ? `You can correct it until ${clockTime(j.lockAt)}.`
                          : COUNTER_INFO[j.job].hint}
                </small>
              </label>
            );
          })}
          {s.jobs.some(open) && <button type="button" className="btn btn-primary align-start" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>}
          <p className="muted small">Each number can be corrected for {KEY_IN_MINUTES} minutes after you first save it. Then it locks, and Mr Andrew gets an email.</p>
        </>
      )}
      {done && <p className="notice">{done}</p>}
      {error && <p className="notice notice-warn">{error}</p>}
    </section>
  );
}
