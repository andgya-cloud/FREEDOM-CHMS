import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import { friendlyError } from '../../lib/errors';
import { ColumnChart, KpiCard, KpiRow, Panel } from '../../components/charts';
import { formatDateKey, localDateKey } from '../../../functions/src/shared/datetime';
import { formatMinutes, summarisePeople, topCounts, type UsageDay } from '../../../functions/src/shared/usage';

const PERIODS = [
  { days: 1, label: 'Today' },
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 365, label: 'Last 12 months' },
] as const;

function dayKey(daysAgo: number): string {
  return localDateKey(new Date(Date.now() - daysAgo * 86_400_000));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Who uses the app (Andy, 2026-12-16, 1A 2B 3B 4B 5A): Andrew and Doreen see who opened it, how long they
 * stayed, which pages they opened and which buttons they pressed. Tap a name for their own pages and buttons.
 */
export function UsagePage() {
  const [days, setDays] = useState<number>(7);
  const [rows, setRows] = useState<UsageDay[] | null>(null);
  const [team, setTeam] = useState<{ uid: string; displayName: string; active: boolean }[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setRows(null);
    setError('');
    getDocs(query(collection(db, 'usage'), where('date', '>=', dayKey(days - 1))))
      .then((snap) => { if (live) setRows(snap.docs.map((d) => d.data() as UsageDay)); })
      .catch((err) => { if (live) setError(friendlyError(err)); });
    return () => { live = false; };
  }, [days]);

  useEffect(() => {
    getDocs(collection(db, 'users'))
      .then((snap) => setTeam(snap.docs.map((d) => ({ uid: d.id, displayName: String(d.get('displayName') ?? ''), active: d.get('active') === true }))))
      .catch(() => { /* the list of who stayed away is a nice extra */ });
  }, []);

  const people = useMemo(() => summarisePeople(rows ?? []), [rows]);
  const allPages = useMemo(() => {
    const c: Record<string, number> = {};
    for (const p of people) for (const [k, v] of Object.entries(p.pages)) c[k] = (c[k] ?? 0) + v;
    return topCounts(c, 10);
  }, [people]);
  const chart = useMemo(() => {
    const r = rows ?? [];
    if (days === 365) {
      const now = new Date();
      return Array.from({ length: 12 }, (_, i) => {
        const d = new Date(now.getFullYear(), now.getMonth() - 11 + i, 1);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        return { label: MONTHS[d.getMonth()], value: new Set(r.filter((x) => x.date.startsWith(key)).map((x) => x.uid)).size };
      });
    }
    return Array.from({ length: days }, (_, i) => {
      const key = dayKey(days - 1 - i);
      return { label: key.slice(8).replace(/^0/, ''), value: r.filter((x) => x.date === key).length };
    });
  }, [rows, days]);

  const seen = new Set(people.map((p) => p.uid));
  const away = team.filter((t) => t.active && !seen.has(t.uid)).map((t) => t.displayName).sort();
  const totalMin = people.reduce((a, p) => a + p.minutes, 0);
  const totalVisits = people.reduce((a, p) => a + p.visits, 0);
  const totalTaps = people.reduce((a, p) => a + p.taps, 0);

  return (
    <div className="page">
      <p><Link to="/settings">← Settings</Link></p>
      <h1>Who uses the app</h1>
      <label className="field" style={{ maxWidth: 260 }}>
        <span>Show</span>
        <select value={days} onChange={(e) => { setDays(Number(e.target.value)); setOpen(null); }}>
          {PERIODS.map((p) => <option key={p.days} value={p.days}>{p.label}</option>)}
        </select>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && (
        <>
          <KpiRow label="Use of the app">
            <KpiCard label="People" value={String(people.length)} tone="gold" note={team.length ? `of ${team.filter((t) => t.active).length} accounts` : undefined} />
            <KpiCard label="Visits" value={String(totalVisits)} />
            <KpiCard label="Time in the app" value={formatMinutes(totalMin)} />
            <KpiCard label="Buttons pressed" value={String(totalTaps)} />
          </KpiRow>

          {days > 1 && (
            <Panel title={days === 365 ? 'People each month' : 'People each day'}>
              <ColumnChart rows={chart} label={days === 365 ? 'People each month' : 'People each day'} />
            </Panel>
          )}

          <Panel title="People">
            {people.length === 0 ? <p className="muted">Nobody yet in this time.</p> : (
              <div style={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr><th>Name</th><th>Organization</th><th>Days</th><th>Time</th><th>Last seen</th><th>Most used page</th></tr>
                  </thead>
                  <tbody>
                    {people.map((p) => (
                      <UsageRow key={p.uid} p={p} open={open === p.uid} onToggle={() => setOpen(open === p.uid ? null : p.uid)} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {allPages.length > 0 && (
            <Panel title="Most used pages">
              <ol className="small">{allPages.map((x) => <li key={x.label}>{x.label} <span className="muted">· {x.value}</span></li>)}</ol>
            </Panel>
          )}

          {away.length > 0 && (
            <Panel title="Did not open it in this time">
              <p className="small">{away.join(', ')}</p>
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

function UsageRow({ p, open, onToggle }: { p: ReturnType<typeof summarisePeople>[number]; open: boolean; onToggle: () => void }) {
  const pages = topCounts(p.pages, 10);
  const taps = topCounts(p.tapCounts, 10);
  return (
    <>
      <tr>
        <td><button type="button" className="usage-name" aria-expanded={open} onClick={onToggle}>{p.name || 'Unknown'}</button></td>
        <td>{p.orgName}</td>
        <td>{p.days}</td>
        <td>{formatMinutes(p.minutes)}</td>
        <td>{formatDateKey(p.lastDate)}</td>
        <td>{pages[0]?.label ?? '—'}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            <div className="small" style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
              <div>
                <strong>Pages opened</strong>
                <ol>{pages.map((x) => <li key={x.label}>{x.label} <span className="muted">· {x.value}</span></li>)}</ol>
              </div>
              <div>
                <strong>Buttons pressed</strong>
                {taps.length ? <ol>{taps.map((x) => <li key={x.label}>{x.label} <span className="muted">· {x.value}</span></li>)}</ol> : <p className="muted">None</p>}
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
