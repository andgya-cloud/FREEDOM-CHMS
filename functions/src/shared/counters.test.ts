import { describe, expect, it } from 'vitest';
import { allFinished, blockMessage, cleanKeyInJobs, COUNTER_JOBS, counterInvite, counterServices, countLines, keyInBlock, keyInDay, keyInJobsAt, LINK_OWNER, LOCK_MS, waPhone } from './counters.js';

describe('phone counters', () => {
  it('offers the usual Sunday service when nothing has started', () => {
    expect(counterServices({ today: '2026-11-29', isSunday: true, started: [], calendar: [], lastSunday: 'Main service 10:00' })).toEqual(['Main service 10:00']);
    expect(counterServices({ today: '2026-11-29', isSunday: true, started: [], calendar: [], lastSunday: null })).toEqual(['Sunday service']);
  });

  it('puts started services first and shows each record once', () => {
    const list = counterServices({
      today: '2026-11-29', isSunday: true, started: ['Main service 10:00'],
      calendar: [{ title: 'Youth service', start: '14:00' }, { title: 'Main service', start: '10:00' }], lastSunday: 'Main service 10:00',
    });
    expect(list).toEqual(['Main service 10:00', 'Youth service 14:00']);
  });

  it('on a weekday shows only calendar services and started ones', () => {
    expect(counterServices({ today: '2026-12-02', isSunday: false, started: [], calendar: [], lastSunday: 'Main service' })).toEqual([]);
    expect(counterServices({ today: '2026-12-24', isSunday: false, started: [], calendar: [{ title: 'Christmas Eve service', start: null }], lastSunday: null }))
      .toEqual(['Christmas Eve service']);
  });

  it('knows when every counter has finished', () => {
    const jobs = [
      { job: 'teens' as const, person: 'Grace', active: true },
      { job: 'children' as const, person: 'Tom', active: true },
      { job: 'adults' as const, person: '', active: true },
      { job: 'salvations' as const, person: 'Ann', active: false },
    ];
    expect(allFinished(jobs, { teens: { person: 'Grace', done: true } })).toBe(false);
    expect(allFinished(jobs, { teens: { person: 'Grace', done: true }, children: { person: 'Tom', done: true } })).toBe(true);
    expect(allFinished([], {})).toBe(false);
  });

  it('writes the email lines and the invite', () => {
    expect(countLines({ teens: 34 }, { teens: { person: 'Grace', done: true } })[1]).toBe('Teens: 34 (Grace)');
    expect(counterInvite('teens', 'Grace Wanjiku', 'https://x/count/a/b', 'Freedom Church')).toContain('Hello Grace, thank you for counting Teens');
    expect(waPhone('0712 345 678')).toBe('254712345678');
    expect(waPhone('+254 712 345 678')).toBe('254712345678');
    expect(waPhone('12')).toBe('');
  });
});

describe('keying in Sunday numbers (Andy, 2026-11-29)', () => {
  const t0 = Date.UTC(2026, 10, 29, 7, 30);
  it('lets the first person keep the number and correct it for 10 minutes', () => {
    const e = { person: 'Diana Kiunga', done: true, owner: 'uid:d', firstAt: t0, lockAt: t0 + LOCK_MS };
    expect(keyInBlock(undefined, 'uid:d', t0)).toBeNull();
    expect(keyInBlock(e, 'uid:d', t0 + 9 * 60_000)).toBeNull();
    expect(keyInBlock(e, 'uid:d', t0 + LOCK_MS)).toEqual({ kind: 'locked', at: t0 + LOCK_MS });
    expect(keyInBlock(e, 'uid:x', t0)).toEqual({ kind: 'taken', person: 'Diana Kiunga', at: t0 });
    expect(keyInBlock(e, LINK_OWNER, t0)?.kind).toBe('taken');
  });
  it('treats an old entry without an owner as the phone link, open until Finished plus 10 minutes', () => {
    expect(keyInBlock({ person: 'Ann', done: false }, LINK_OWNER, t0)).toBeNull();
    expect(keyInBlock({ person: 'Ann', done: false }, 'uid:d', t0)?.kind).toBe('taken');
    expect(keyInBlock({ person: 'Ann', done: true, lockAt: t0 }, LINK_OWNER, t0 + 1)?.kind).toBe('locked');
  });
  it('gives only the ticked numbers, and only to someone who reaches the church', () => {
    expect(cleanKeyInJobs(['salvations', 'adults', 'nope'])).toEqual(['adults', 'salvations']);
    const diana = { active: true, roleId: 'staff', permissions: [], orgIds: ['hope'], allOrgs: false, limitedOrgId: 'church', limitedCan: ['sunday'], keyInJobs: [...COUNTER_JOBS] };
    expect(keyInJobsAt(diana, 'church')).toEqual([...COUNTER_JOBS]);
    expect(keyInJobsAt({ ...diana, limitedCan: ['hosts'] }, 'church')).toEqual([]);
    expect(keyInJobsAt({ ...diana, active: false }, 'church')).toEqual([]);
    expect(keyInJobsAt({ ...diana, limitedCan: [], orgIds: ['church'], keyInJobs: ['adults'] }, 'church')).toEqual(['adults']);
  });
  it('says who has it and when it locked, in Nairobi time', () => {
    expect(blockMessage({ kind: 'taken', person: 'Diana Kiunga', at: t0 }, 'Adults')).toBe('Adults: Diana Kiunga has already entered this number at 10:30.');
    expect(blockMessage({ kind: 'locked', at: t0 + LOCK_MS }, 'Adults')).toBe('Adults locked at 10:40. To change it, please ask Mr Andrew or Doreen.');
  });
});

describe('keying in past days (Andy, 2026-11-30)', () => {
  const t0 = Date.UTC(2026, 10, 30, 16, 0);
  it('fills only empty numbers on a past day, unless the number is their own inside 10 minutes', () => {
    expect(keyInBlock(undefined, 'uid:d', t0, { value: 140 })).toEqual({ kind: 'filled', value: 140 });
    expect(keyInBlock(undefined, 'uid:d', t0, { value: 0 })).toBeNull();
    expect(keyInBlock(undefined, 'uid:d', t0, { value: undefined })).toBeNull();
    expect(keyInBlock({ person: 'Diana', done: true, owner: 'uid:d', firstAt: t0, lockAt: t0 + LOCK_MS }, 'uid:d', t0 + 1, { value: 140 })).toBeNull();
    expect(blockMessage({ kind: 'filled', value: 140 }, 'Adults')).toBe('Adults: 140, entered already. Ask Mr Andrew or Doreen to change it.');
  });
  it('takes any day up to today and none after', () => {
    expect(keyInDay(undefined, '2026-11-30')).toBe('2026-11-30');
    expect(keyInDay('2019-03-03', '2026-11-30')).toBe('2019-03-03');
    expect(keyInDay('2026-12-01', '2026-11-30')).toBeNull();
    expect(keyInDay('2026-02-31x', '2026-11-30')).toBeNull();
  });
});
