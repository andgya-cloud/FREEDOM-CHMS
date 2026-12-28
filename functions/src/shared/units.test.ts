import { describe, expect, it } from 'vitest';
import { DEFAULT_EXAM_SETTINGS, DEFAULT_EXAM_WEIGHTS, examSettingsWithDefaults, honoursFor, type ExamSheet } from './exams';
import { finalResult, semesterFromSheets } from './examResults';
import {
  ADIA_UNITS, atcNumber, attachmentUnit, dmyDashes, monthYearUpper, creditPoints, guessUnitDept, matchUnit, normCode, sheetsThatDontFit, unitContext, unitDeptOf, unitProblem, unitsFor, unitsMissing, unitsWithDefaults, type UnitDept, type UnitItem,
} from './units';

const sheet = (id: string, courseName: string, courseId: string | null, semester: 1 | 2, marks: Record<string, number> = {}, extra: Partial<ExamSheet> = {}): ExamSheet => ({
  id, cohort: 'Cohort 4', courseId, ownerUid: 'u', ownerName: 'T', courseName, teacherName: 'T', weights: DEFAULT_EXAM_WEIGHTS, status: 'approved', semester,
  marks: Object.fromEntries(Object.entries(marks).map(([k, v]) => [k, { cat1: v, cat2: v, cat3: v, final: v }])), ...extra,
});
const DEPTS: Record<string, UnitDept> = { ict: 'it', fd: 'fashion', ctr: 'hospitality' };
const deptOf = (id: string) => DEPTS[id] ?? null;

describe('units list', () => {
  it('grades A to E, gives Honours, and replaces the old Distinction bands', () => {
    expect([honoursFor(79), honoursFor(78.9), honoursFor(59), honoursFor(39), honoursFor(38.9)]).toEqual(['Distinction', 'Credit', 'Credit', 'Pass', 'Fail']);
    const old = examSettingsWithDefaults({ bands: [{ min: 79, grade: 'Distinction', remark: '' }, { min: 59.01, grade: 'Credit', remark: '' }, { min: 39, grade: 'Pass', remark: '' }, { min: 0, grade: 'Fail', remark: '' }] });
    expect(old.bands.map((b) => b.grade)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(examSettingsWithDefaults({ passMark: 70 }).passMark).toBe(39);
    expect(examSettingsWithDefaults({ passMark: 50 }).passMark).toBe(50);
    expect(finalResult(70, 80, DEFAULT_EXAM_SETTINGS)).toMatchObject({ final: 75, grade: 'Credit', letter: 'B' });
  });

  it('lists each department\'s units per semester with the right common units', () => {
    const it1 = unitsFor(ADIA_UNITS, 'it', 1).map((x) => x.code);
    expect(it1).toEqual(['COP 106', 'COP 105', 'COP 104', 'COP 103', 'COP 102', 'COM 100', 'SBM 100', 'AFLT 100', 'CCT 100']);
    expect(unitsFor(ADIA_UNITS, 'fashion', 1).map((x) => x.code)).toContain('ICT 102');
    expect(unitsFor(ADIA_UNITS, 'hospitality', 2).map((x) => x.code)).toContain('SBM 101');
    expect(unitsFor(ADIA_UNITS, 'fashion', 2).map((x) => x.code)).not.toContain('SBM 101');
    expect(unitsFor(ADIA_UNITS, 'it', 2).map((x) => x.code)).toEqual(['COP 107', 'COP 108', 'COP 109', 'COP 201', 'ATT 100', 'BUS 100', 'LIF 100', 'AFLT 101']);
    expect(normCode('cop-101')).toBe('COP 101');
    expect([guessUnitDept('ICT'), guessUnitDept('Fashion and Design'), guessUnitDept('Catering'), guessUnitDept('Beauty Therapy & Cosmetology'), guessUnitDept('Music')]).toEqual(['it', 'fashion', 'hospitality', 'cosmetology', null]);
    expect(unitDeptOf('x', 'Music', { x: 'it' })).toBe('it');
    expect(unitDeptOf('x', 'ICT', { x: 'none' })).toBe(null);
  });

  it('matches marks sheets to units by code, common course or name', () => {
    expect(matchUnit(sheet('a', 'Leadership', null, 2), null, ADIA_UNITS)?.unit.code).toBe('AFLT 101');
    expect(matchUnit(sheet('a', 'Basic Mathematics', null, 1), null, ADIA_UNITS)?.unit.code).toBe('SBM 100');
    expect(matchUnit(sheet('a', 'Business Skills', null, 1), null, ADIA_UNITS)?.unit).toMatchObject({ code: 'BUS 100', semester: 2 });
    expect(matchUnit(sheet('a', 'Dress Making Practical', 'fd', 2), 'fashion', ADIA_UNITS)?.unit.code).toBe('DRS 104');
    expect(matchUnit(sheet('a', 'COP 103 Spreadsheets', 'ict', 1), 'it', ADIA_UNITS)?.unit.code).toBe('COP 103');
    expect(matchUnit(sheet('a', 'Food and Beverage Production', 'ctr', 1), 'hospitality', ADIA_UNITS)).toBe(null);
    expect(matchUnit(sheet('a', 'Anything', 'ctr', 1, {}, { unitCode: 'FBSS 102' }), 'hospitality', ADIA_UNITS)?.unit.kind).toBe('practical');
  });

  it('weights semester points by credit, and leaves out common units a department does not take', () => {
    expect(creditPoints([{ value: 80, credit: 1.4 }, { value: 60, credit: 12.1 }])).toEqual({ points: 62.07, weighted: true, missing: 0 });
    expect(creditPoints([{ value: 80, credit: null }, { value: 60, credit: 0.3 }])).toEqual({ points: 70, weighted: false, missing: 1 });
    const sheets = [
      sheet('t', 'Dress Making Theory', 'fd', 2, { f: 80 }), sheet('p', 'Dress Making Practical', 'fd', 2, { f: 60 }),
      sheet('m', 'Basic Mathematics', null, 2, { f: 10, h: 10 }),
    ];
    // Simple Basic Mathematics II is Food Production's (Hospitality) only (Andy, 2026-12-28 evening, 2A).
    const hospOnly = ADIA_UNITS.map((x) => (x.code === 'SBM 101' ? { ...x, only: ['hospitality' as const] } : x));
    const f = semesterFromSheets(sheets, { id: 'f', courseId: 'fd' }, 2, 39, unitContext(hospOnly, deptOf));
    expect(f).toMatchObject({ points: 62.07, weighted: true });
    expect(f.courses.map((c) => c.code)).toEqual(['DRS 103', 'DRS 104']);
    const ctx = unitContext(ADIA_UNITS, deptOf);
    expect(semesterFromSheets(sheets, { id: 'f', courseId: 'fd' }, 2, 39, ctx).courses.map((c) => [c.code, !!c.common])).toEqual([['DRS 103', false], ['DRS 104', false]]);
    const h = semesterFromSheets(sheets, { id: 'h', courseId: 'ctr' }, 2, 39, ctx);
    expect(h.courses.map((c) => c.code)).toEqual(['SBM 101']);
    // IT prints in Andy's order, its own units before the common ones, whatever order the sheets came in.
    const it = [sheet('m2', 'Basic Mathematics', null, 1, { i: 50 }), sheet('w', 'Word Processor', 'ict', 1, { i: 50 }), sheet('o', 'Operating System', 'ict', 1, { i: 50 }), sheet('fc', 'Fundamentals of Computing', 'ict', 1, { i: 50 })];
    expect(semesterFromSheets(it, { id: 'i', courseId: 'ict' }, 1, 39, ctx).courses.map((c) => c.code)).toEqual(['COP 106', 'COP 105', 'COP 102', 'SBM 100']);
  });

  it('lists the sheets that don\'t fit and the units a cohort is missing', () => {
    const sheets = [
      sheet('b', 'Business Skills', null, 1), sheet('c1', 'Communication', null, 1), sheet('c2', 'Communication', null, 2),
      sheet('l1', 'Leadership', null, 1), sheet('l2', 'Leadership', null, 2), sheet('x', 'Computer Packages', 'ict', 1),
      sheet('cos', 'Hair Dressing', 'cos', 1),
    ].map((s) => ({ ...s, hasMarks: false }));
    const out = sheetsThatDontFit(sheets, ADIA_UNITS, deptOf).map((o) => [o.sheet.id, o.problem.kind]);
    expect(out).toEqual(expect.arrayContaining([['b', 'semester'], ['c2', 'duplicate'], ['x', 'unmatched']]));
    expect(out).toHaveLength(3);
    const missing = unitsMissing(sheets, ADIA_UNITS, [{ id: 'fd', dept: 'fashion' }, { id: 'cos', dept: 'cosmetology' }]);
    expect(missing.filter((m) => m.courseId === 'fd')).toHaveLength(8);
    // Hair Dressing is no Cosmetology unit, so all 17 (16 COS units and ATT 100) are still needed.
    expect(missing.filter((m) => m.courseId === 'cos')).toHaveLength(17);
    expect(missing.filter((m) => m.courseId == null).map((m) => m.unit.code)).not.toContain('AFLT 100');
  });

  it('checks a unit before saving', () => {
    expect(unitProblem({ ...ADIA_UNITS[0]!, code: 'X' }, ADIA_UNITS)).toMatch(/not a unit code/);
    expect(unitProblem({ ...ADIA_UNITS[0]!, credit: 0 }, ADIA_UNITS)).toMatch(/credit/);
    expect(unitProblem(ADIA_UNITS[0]!, [...ADIA_UNITS, ADIA_UNITS[0]!])).toMatch(/twice/);
    expect(ADIA_UNITS.map((x) => unitProblem(x, ADIA_UNITS)).filter(Boolean)).toEqual([]);
  });

  it('fills the transcript header and counts the attachment in Semester II', () => {
    expect([atcNumber('2025-08-01'), atcNumber(null), monthYearUpper('2025-08-01'), dmyDashes('2026-12-11')]).toEqual(['ATC-2508', '', 'AUGUST 2025', '11-12-2026']);
    expect(attachmentUnit(ADIA_UNITS, 'hospitality')).toMatchObject({ code: 'ATT 100', credit: 25 });
    const att = { sheetId: 'attachment', courseName: 'Industrial Attachment', teacherName: '', total: 80, partial: 80, complete: true, approved: true, resitUsed: false, code: 'ATT 100', credit: 25 };
    const sheets = [sheet('p', 'Dress Making Practical', 'fd', 2, { f: 60 })];
    const ctx = unitContext(ADIA_UNITS, deptOf);
    expect(semesterFromSheets(sheets, { id: 'f', courseId: 'fd' }, 2, 39, ctx, [att]).points).toBe(Math.round((60 * 12.1 + 80 * 25) / 37.1 * 100) / 100);
    expect(semesterFromSheets([], { id: 'f', courseId: 'fd' }, 2, 39, ctx, [att]).points).toBe(null);
  });

  it('has the Cosmetology units and matches the old Cosmetology sheets', () => {
    const cos = ADIA_UNITS.filter((x) => x.dept === 'cosmetology');
    expect(cos.filter((x) => x.semester === 1).map((x) => x.code)).toEqual(['COS 100', 'COS 101', 'COS 102', 'COS 103', 'COS 110', 'COS 104']);
    expect(cos.filter((x) => x.semester === 2)).toHaveLength(11);
    expect(attachmentUnit(ADIA_UNITS, 'cosmetology')?.credit).toBe(20);
    const m = (name: string, semester: 1 | 2) => matchUnit({ courseId: 'cos', courseName: name, semester }, 'cosmetology', ADIA_UNITS)?.unit.code ?? null;
    expect([m('Make up', 1), m('Makeup', 1), m('Hair Colour', 2), m('Barbering', 2), m('Manicure & Pedicure', 1), m('cos 203', 2), m('Hair Dressing', 1)])
      .toEqual(['COS 104', 'COS 104', 'COS 204', 'COS 200', 'COS 102', 'COS 203', null]);
    // Wash and Blow-dry / Wash and Setting: "Wash" alone fits two units, so it is not guessed.
    expect(m('Wash', 2)).toBeNull();
  });

  it('adds Cosmetology to a units list saved before it came, and keeps what was saved', () => {
    const saved = ADIA_UNITS.filter((x) => x.dept !== 'cosmetology').map((x) => (x.code === 'COP 103' ? { ...x, credit: 2 } : x));
    const out = unitsWithDefaults(saved);
    expect(out.filter((x) => x.dept === 'cosmetology')).toHaveLength(17);
    expect(out.find((x) => x.code === 'COP 103')?.credit).toBe(2);
    const edited = [...saved, { ...ADIA_UNITS.find((x) => x.code === 'COS 100')! }];
    expect(unitsWithDefaults(edited).filter((x) => x.dept === 'cosmetology')).toHaveLength(1);
  });

  it('brings Andy\'s 2026-12-28 IT, ICT and Maths changes into a list saved before them', () => {
    const old: UnitItem[] = [
      { code: 'ICT 102', name: 'Information, Communication & Technology', kind: 'unit', dept: 'common', semester: 1, credit: 0.7, hours: null, skip: ['it'] },
      { code: 'SBM 101', name: 'Simple Basic Mathematics II', kind: 'unit', dept: 'common', semester: 2, credit: 0.3, hours: null, only: ['hospitality'] },
      { code: 'COP 101', name: 'Basic Computer Operation and File Management', kind: 'unit', dept: 'it', semester: 1, credit: null, hours: null },
      { code: 'COP 109', name: 'Internet and Web Design', kind: 'unit', dept: 'it', semester: 2, credit: 1.8, hours: null },
      { code: 'COP 102', name: 'Word Processing (MS Word)', kind: 'unit', dept: 'it', semester: 1, credit: null, hours: null },
    ];
    const out = unitsWithDefaults(old);
    // Andy's evening rules (1A-3A): ICT not for IT, Maths II for Hospitality only, Critical Thinking in Semester 1.
    expect(out.find((x) => x.code === 'ICT 102')?.skip).toEqual(['it']);
    expect(out.find((x) => x.code === 'SBM 101')?.only).toEqual(['hospitality']);
    const open = unitsWithDefaults([{ ...old[0], skip: undefined }, { ...old[1], only: undefined }, { code: 'CCT 100', name: 'Creative & Critical Thinking', kind: 'unit', dept: 'common', semester: 2, credit: 0.3, hours: null }]);
    expect([open[0].skip, open[1].only, open[2].semester]).toEqual([['it'], ['hospitality'], 1]);
    expect(out.some((x) => x.code === 'COP 101')).toBe(false);
    expect(out.find((x) => x.code === 'COP 109')).toMatchObject({ name: 'Internet, Networking and Web Development', credit: 1.8 });
    // A name the principal changed stays as saved.
    expect(out.find((x) => x.code === 'COP 102')?.name).toBe('Word Processing (MS Word)');
    // Sheets named the old way still find their unit.
    expect(matchUnit({ courseId: 'ict', courseName: 'Internet and Web Design', semester: 2 }, 'it', out)?.unit.code).toBe('COP 109');
    expect(matchUnit({ courseId: 'ict', courseName: 'Database Management System', semester: 2 }, 'it', ADIA_UNITS)?.unit.code).toBe('COP 107');
    expect(matchUnit({ courseId: 'ict', courseName: 'Attachment 1', semester: 2 }, 'it', ADIA_UNITS)?.unit.code).toBe('ATT 100');
  });
  it('puts a saved list\'s IT units in Andy\'s order and renames Operating System', () => {
    const it = ADIA_UNITS.filter((x) => x.dept === 'it');
    const old = [...it].reverse().map((x) => (x.code === 'COP 105' ? { ...x, name: 'Operating System', was: undefined } : x));
    const saved = [...ADIA_UNITS.filter((x) => x.dept !== 'it'), ...old];
    const out = unitsWithDefaults(saved).filter((x) => x.dept === 'it');
    expect(out.map((x) => x.code)).toEqual(it.map((x) => x.code));
    expect(out[1].name).toBe('Operating Systems');
    const extra = [...saved, { code: 'COP 300', name: 'Extra', kind: 'unit', dept: 'it', semester: 2, credit: null, hours: null }];
    expect(unitsWithDefaults(extra).filter((x) => x.dept === 'it')[0].code).toBe('ATT 100');
  });
  it('finds Cohort 4\'s extra common sheets for Tidy up (Andy, 2026-12-28 evening)', () => {
    const sh = (id: string, courseName: string, semester: number, hasMarks = false) => ({ id, courseName, courseId: null, semester, hasMarks });
    const list = [sh('a', 'Critical Thinking', 1), sh('b', 'Critical Thinking', 2), sh('c', 'ICT Skills', 1), sh('d', 'ICT Skills', 2), sh('e', 'Simple Basic Mathematics I', 1), sh('f', 'Basic Mathematics', 2), sh('g', 'Basic Mathematics', 2, true)];
    expect(sheetsThatDontFit(list, ADIA_UNITS, () => null).map((m) => [m.sheet.id, m.problem.kind])).toEqual([['f', 'duplicate'], ['b', 'duplicate'], ['d', 'duplicate']]);
  });
});
