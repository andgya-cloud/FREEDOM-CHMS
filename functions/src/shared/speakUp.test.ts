import { describe, expect, it } from 'vitest';
import { cleanCode, cleanText, isUrgent, makeCode, monthSummary, speakMonths } from './speakUp';

describe('Speak up', () => {
  it('makes codes like FR-XXXX-XXXX and reads them back however typed', () => {
    const code = makeCode((n) => Uint8Array.from({ length: n }, (_, i) => i * 37));
    expect(code).toMatch(/^FR-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(cleanCode(code.toLowerCase().replace(/-/g, ' '))).toBe(code);
    expect(cleanCode(code.slice(3))).toBe(code);
    expect(cleanCode('FR-123')).toBeNull();
    expect(cleanCode(42)).toBeNull();
  });
  it('marks a child or abuse urgent (7A)', () => {
    expect(isUrgent('abuse', false)).toBe(true);
    expect(isUrgent('suggestion', true)).toBe(true);
    expect(isUrgent('money', false)).toBe(false);
  });
  it('cleans text', () => {
    expect(cleanText('  hi\r\nthere\u0007 ', 100)).toBe('hi\nthere');
    expect(cleanText('abcdef', 3)).toBe('abc');
    expect(cleanText(null, 3)).toBe('');
  });
  it('sums a month by type, place and status (10A)', () => {
    const rows = [
      { type: 'money', status: 'received', orgName: 'ADIA', month: '2026-12', urgent: false },
      { type: 'abuse', status: 'resolved', orgName: 'Hope', month: '2026-12', urgent: true },
      { type: 'money', status: 'looking', orgName: 'ADIA', month: '2026-11', urgent: false },
    ] as const;
    const s = monthSummary([...rows], '2026-12');
    expect(s.total).toBe(2);
    expect(s.urgent).toBe(1);
    expect(s.byType).toEqual([{ label: 'Harassment or abuse', count: 1 }, { label: 'Money concern', count: 1 }]);
    expect(s.byPlace).toEqual([{ label: 'ADIA', count: 1 }, { label: 'Hope', count: 1 }]);
    expect(speakMonths([...rows], '2027-01')).toEqual(['2027-01', '2026-12', '2026-11']);
  });
});
