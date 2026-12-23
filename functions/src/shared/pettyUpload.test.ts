import { describe, expect, it } from 'vitest';
import { PETTY_CASH_CATEGORIES } from './pettyCash.js';
import { centsOf, dayOf, matchCategory, readUploadRows, UPLOAD_COLUMNS, uploadMonth } from './pettyUpload.js';

const head = [...UPLOAD_COLUMNS];

describe('petty cash upload', () => {
  it('groups lines next to each other with the same date, requester, category and payee', () => {
    const { requisitions, problems } = readUploadRows([
      ['ADIA Training Centre · Petty cash requisitions'],
      head,
      ['Example: 4/12/2026', 'Daniel', 'Transport', 'Example — leave this line', 1, 100, '', ''],
      ['4/12/2026', 'Daniel Ojwang', 'transport', 'Fare to town', 2, '500', 'Matatu', ''],
      ['4/12/2026', 'Daniel Ojwang', 'Transport', 'Fare back', 2, 500, 'Matatu', 'SJK4H2XQ7P'],
      ['5/12/2026', 'Elias Omondi', 'office and supplies', 'Printing paper', 3, '1,200', 'Text Book Centre', ''],
    ], PETTY_CASH_CATEGORIES);
    expect(problems).toEqual([]);
    expect(requisitions).toHaveLength(2);
    expect(requisitions[0]).toMatchObject({ date: '2026-12-04', category: 'Transport', payee: 'Matatu', mpesaCode: 'SJK4H2XQ7P', problems: [] });
    expect(requisitions[0]!.items.map((i) => i.amountCents)).toEqual([100000, 100000]);
    expect(requisitions[1]).toMatchObject({ category: 'Office & supplies', line: 6 });
    expect(requisitions[1]!.items[0]!.amountCents).toBe(360000);
  });

  it('lists problems on the requisition instead of failing', () => {
    const { requisitions } = readUploadRows([head, ['', '', 'Food', 'Lunch', 'x', '', '', 'ABC']], PETTY_CASH_CATEGORIES);
    expect(requisitions[0]!.problems.join(' ')).toMatch(/not a category.*quantity.*unit price.*M-Pesa code/);
  });

  it('says when the headings are missing', () => {
    expect(readUploadRows([['a', 'b']], PETTY_CASH_CATEGORIES).problems[0]).toMatch(/headings were not found/);
  });

  it('reads dates, money and categories the way people type them', () => {
    expect(dayOf('4 Dec 2026')).toBe('2026-12-04');
    expect(dayOf(46360)).toBe('2026-12-04');
    expect(centsOf('KES 1,500.50')).toBe(150050);
    expect(matchCategory('repairs', PETTY_CASH_CATEGORIES)).toBe('Repairs & maintenance');
    expect(uploadMonth('', '2026-12-23')).toBe('2026-12');
  });
});
