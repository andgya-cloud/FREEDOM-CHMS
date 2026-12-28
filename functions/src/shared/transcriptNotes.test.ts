import { describe, expect, it } from 'vitest';
import { academicYear, departmentHead, noteForPrint, noteId, performanceFor } from './transcriptNotes';

describe('transcript recommendation', () => {
  it('suggests the performance from the grade until one is picked', () => {
    expect(['A', 'B', 'C', 'D', 'E', ''].map(performanceFor)).toEqual(['Excellent', 'Very good', 'Good', 'Fair', 'Poor', '']);
    expect(noteForPrint(null, 'B').performance).toBe('Very good');
    expect(noteForPrint({ performance: 'Good', remarks: 'Keep it up' }, 'A')).toEqual({ performance: 'Good', progression: '', eligibility: '', remarks: 'Keep it up' });
  });
  it('keeps a note per cohort, names the heads and the academic year', () => {
    expect(noteId('Cohort 4', 'abc')).toBe('cohort-4__abc');
    expect(departmentHead(undefined, 'it')).toBe('A.O. Nyaoro');
    expect(departmentHead({ it: '' }, 'it')).toBe('');
    expect(departmentHead({ fashion: 'Jane' }, 'fashion')).toBe('Jane');
    expect(departmentHead(undefined, null)).toBe('');
    expect(academicYear('2025-08-04', '2026-12-11')).toBe('2025/2026');
    expect(academicYear('2026-01-10', null)).toBe('2026/2027');
    expect(academicYear(null, null)).toBe('');
  });
});
