import { describe, expect, it } from 'vitest';
import { followingSlot, hour, lessonAt, nextDay, openingDay, overlap, proposeDay, rowsOf, rowsOfDay, type Lesson, type Slot } from '../src/lib/timetable';

const lesson = (day: number, starts_at: string, ends_at: string, slot_id = starts_at): Lesson => ({ id: `${day}${starts_at}`, day, starts_at, ends_at, slot_id, room: null, class_id: 'c', class_name: '4e', course_id: 'k', subject: 'Maths', teacher_id: null, teacher: null });
const slot = (starts_at: string, ends_at: string, kind: Slot['kind'] = 'cours'): Slot => ({ id: starts_at, starts_at, ends_at, kind });
// 2026-12-30 est un mercredi.
const week = [lesson(1, '07:30', '08:20'), lesson(3, '08:20', '09:10'), lesson(3, '07:30', '08:20'), lesson(4, '07:30', '08:20')];

describe('Prochains cours', () => {
  it('garde la journée en cours jusqu’à la fin du dernier cours, dans l’ordre', () => {
    expect(nextDay(week, '2026-12-30', '06:00')).toMatchObject({ title: 'Aujourd’hui', lessons: [{ starts_at: '07:30' }, { starts_at: '08:20' }] });
    expect(nextDay(week, '2026-12-30', '08:20')).toMatchObject({ title: 'Aujourd’hui', lessons: [{ starts_at: '08:20' }] });
    expect(nextDay(week, '2026-12-30', '09:10')).toMatchObject({ title: 'Demain', lessons: [{ day: 4 }] });
  });
  it('saute les jours sans cours et passe la fin de semaine', () => {
    expect(nextDay(week, '2026-12-31', '12:00')).toMatchObject({ title: 'Lundi', lessons: [{ day: 1 }] });
    expect(nextDay(week, '2027-01-03', '12:00')).toMatchObject({ title: 'Demain', lessons: [{ day: 1 }] });
    expect(nextDay([week[0]!], '2027-01-04', '10:00')).toMatchObject({ title: 'Lundi' }); // seul cours de la semaine, déjà passé
    expect(nextDay([], '2026-12-30', '08:00')).toBeNull();
  });
  it('ouvre la semaine sur aujourd’hui, et sur lundi le dimanche', () => {
    expect([openingDay('2026-12-30'), openingDay('2027-01-02'), openingDay('2027-01-03')]).toEqual([3, 6, 1]);
  });
});

describe('Lignes de la semaine', () => {
  const slots = [slot('07:30', '08:20'), slot('08:20', '09:10'), slot('09:10', '09:30', 'pause'), slot('09:30', '10:20')];
  it('suit les heures de l’école et retrouve chaque cours', () => {
    const rows = rowsOf(week, slots);
    expect(rows.map((r) => r.kind)).toEqual(['cours', 'cours', 'pause', 'cours']);
    expect(lessonAt(week, 3, rows[1]!)?.id).toBe('308:20');
    expect(lessonAt(week, 1, rows[1]!)).toBeUndefined();
  });
  it('sans heures fixes, réunit celles des cours', () => {
    const mixed = [...week, lesson(2, '08:00', '08:45')];
    expect(rowsOf(mixed).map((r) => r.starts_at)).toEqual(['07:30', '08:00', '08:20']);
  });
  it('réduit un jour à ses heures utiles', () => {
    const rows = rowsOf([], slots);
    expect(rowsOfDay(rows, [lesson(2, '08:20', '09:10'), lesson(2, '09:30', '10:20')], 2).map((r) => r.starts_at)).toEqual(['08:20', '09:10', '09:30']);
    expect(rowsOfDay(rows, week, 6)).toEqual([]);
  });
});

describe('Heures de l’école', () => {
  it('propose une journée avec récréation', () => {
    expect(proposeDay({ start: '07:30', length: 50, count: 3, breakAfter: 2, breakLength: 20 })).toEqual([
      { startsAt: '07:30', endsAt: '08:20', kind: 'cours' }, { startsAt: '08:20', endsAt: '09:10', kind: 'cours' }, { startsAt: '09:10', endsAt: '09:30', kind: 'pause' }, { startsAt: '09:30', endsAt: '10:20', kind: 'cours' }]);
    expect(proposeDay({ start: '07:30', length: 50, count: 3, breakAfter: 3, breakLength: 20 })).toHaveLength(3); // pas de récréation après le dernier cours
    expect(proposeDay({ start: '20:00', length: 120, count: 3, breakAfter: 0, breakLength: 20 })).toBeNull();
  });
  it('ajoute l’heure suivante avec la même durée', () => {
    expect(followingSlot([{ startsAt: '08:00', endsAt: '08:45', kind: 'cours' }, { startsAt: '08:45', endsAt: '09:00', kind: 'pause' }])).toEqual({ startsAt: '09:00', endsAt: '09:45', kind: 'cours' });
    expect(followingSlot([])).toMatchObject({ startsAt: '07:30' });
    expect(followingSlot([{ startsAt: '23:00', endsAt: '23:50', kind: 'cours' }])).toBeNull();
  });
  it('écrit les heures à la française et compare deux plages', () => {
    expect([hour('07:30'), hour('12:00')]).toEqual(['7h30', '12h00']);
    expect(overlap({ starts_at: '08:00', ends_at: '08:45' }, { starts_at: '08:20', ends_at: '09:10' })).toBe(true);
    expect(overlap({ starts_at: '08:00', ends_at: '08:20' }, { starts_at: '08:20', ends_at: '09:10' })).toBe(false);
  });
});
