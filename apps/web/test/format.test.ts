import { describe, expect, it } from 'vitest';
import { date, initials, longDate, num, phone, plural, readNumber } from '../src/lib/format';

describe('Dates', () => {
  it('ne décale pas le jour', () => expect(date('2026-09-01')).toBe('1 sept. 2026'));
  it('donne le bon jour de la semaine', () => expect(longDate('2026-12-30')).toBe('mercredi 30 décembre 2026'));
  it('suit le fuseau de l’école', () => expect(longDate('2026-12-30T23:30:00Z', 'Africa/Lubumbashi')).toBe('jeudi 31 décembre 2026'));
});

describe('Lecture d’une note', () => {
  it.each([['14,5', 14.5], ['14.5', 14.5], [' 1 000 ', 1000], ['0', 0]])('« %s »', (v, n) => expect(readNumber(v)).toBe(n));
  it('distingue vide et invalide', () => {
    expect(readNumber('  ')).toBeNull();
    for (const bad of ['-3', '12/20', '1,2,3', '1e3', 'abc', '5,']) expect(readNumber(bad), bad).toBeNaN();
  });
});

it('met en forme noms, téléphones et quantités', () => {
  expect(initials('Madame Kabeya')).toBe('K');
  expect(initials('Sarah Kabeya Mukendi')).toBe('SK');
  expect(phone('+243812345678')).toBe('081 234 56 78');
  expect(phone(null)).toBe('');
  expect([plural(0, 'élève'), plural(1, 'élève'), plural(2, 'élève')]).toEqual(['0 élève', '1 élève', '2 élèves']);
  expect(num(null)).toBe('—');
});
