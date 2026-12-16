import { describe, expect, it } from 'vitest';
import { formatMinutes, looksLikeName, pageName, summarisePeople, tapLabel, topCounts } from './usage';

describe('usage', () => {
  it('names pages without record ids', () => {
    expect(pageName('/')).toBe('Today');
    expect(pageName('/petty-cash/receipts')).toBe('Petty cash › Receipts');
    expect(pageName('/people/aB3dE5fG7hJ9kL1mN2pQ')).toBe('People');
    expect(pageName('/hope/child/HC-0012/care')).toBe('Hope › Child › Care');
    expect(pageName('/school/exams?x=1')).toBe('School › Exams');
  });
  it('never keeps a name pressed in a list, phones or emails', () => {
    expect(looksLikeName('Mary Wanjiku')).toBe(true);
    expect(looksLikeName('Save changes')).toBe(false);
    expect(tapLabel('Mary Wanjiku', true)).toBe('A name in a list');
    expect(tapLabel('Send Email', false)).toBe('Send Email');
    expect(tapLabel('0712 345 678', false)).toBeNull();
    expect(tapLabel('  \n Approve \n KES 500', false)).toBe('Approve');
    expect(tapLabel('', false)).toBeNull();
    expect(tapLabel('a.b/c', false)).toBe('a b c');
  });
  it('adds up days per person', () => {
    const people = summarisePeople([
      { uid: 'a', name: 'Ann', date: '2026-12-15', minutes: 5, visits: 1, pages: { Today: 2 }, taps: { Save: 1 } },
      { uid: 'a', name: 'Ann B', date: '2026-12-16', minutes: 10, visits: 2, pages: { Today: 1, People: 1 }, taps: { Save: 2 } },
      { uid: 'b', name: 'Ben', date: '2026-12-16', minutes: 30, visits: 1 },
    ]);
    expect(people.map((p) => p.uid)).toEqual(['b', 'a']);
    expect(people[1]).toMatchObject({ name: 'Ann B', days: 2, minutes: 15, visits: 3, taps: 3, lastDate: '2026-12-16', pages: { Today: 3, People: 1 } });
    expect(topCounts(people[1].pages, 1)).toEqual([{ label: 'Today', value: 3 }]);
  });
  it('shows time', () => {
    expect(formatMinutes(40)).toBe('40 min');
    expect(formatMinutes(85)).toBe('1 h 25 min');
    expect(formatMinutes(120)).toBe('2 h');
  });
});
