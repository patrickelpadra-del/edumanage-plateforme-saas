import { describe, expect, it } from 'vitest';
import { amountText, convert, inAdvance, money, moneyShort, owed, readAmount, settlement, totalInFrancs, type Currency } from '../src/lib/money';

const plain = (s: string) => s.replace(/\u00a0/g, ' ');

describe('Affichage', () => {
  it('écrit les francs et les dollars toujours de la même façon', () => {
    expect([money(0, 'CDF'), money(1_250_000, 'CDF'), money(5, 'USD'), money(50_00, 'USD'), money(1_250_50, 'USD')].map(plain)).toEqual(['0 FC', '1 250 000 FC', '0,05 $', '50,00 $', '1 250,50 $']);
    for (const c of ['CDF', 'USD'] as const) expect(money(1_250_000, c)).not.toMatch(/[\u202f ]/); // jamais coupé en fin de ligne, même espace partout
  });
  it('abrège à partir du million seulement', () => {
    expect([moneyShort(999_999, 'CDF'), moneyShort(18_400_000, 'CDF'), moneyShort(12_450_00, 'USD'), moneyShort(12_450_75, 'USD'), moneyShort(2_300_000_00, 'USD')].map(plain)).toEqual(['999 999', '18,4 M', '12 450', '12 450,75', '2,3 M']);
  });
  it('n’additionne jamais deux monnaies et sépare dette et avance', () => {
    expect(plain(owed({ CDF: 150_000, USD: 25_00 }))).toBe('150 000 FC + 25,00 $');
    expect(plain(owed({ CDF: -500, USD: 25_00 }))).toBe('25,00 $');
    expect(plain(inAdvance({ CDF: -500, USD: 25_00 }))).toBe('500 FC');
    expect(owed({ CDF: 0, USD: 0 })).toBe('');
  });
});

describe('Lecture d’un montant', () => {
  it.each<[string, Currency, number]>([['150 000', 'CDF', 150_000], ['150\u202f000', 'CDF', 150_000], ['50', 'USD', 50_00], ['49,5', 'USD', 49_50], ['35.71', 'USD', 35_71], ['1 250,05', 'USD', 1_250_05], ['0,29', 'USD', 29]])('« %s » en %s', (v, c, n) => expect(readAmount(v, c)).toBe(n));
  it('refuse ce qui prête à confusion', () => {
    for (const [v, c] of [['', 'CDF'], ['150,50', 'CDF'], ['1.500', 'CDF'], ['1.500', 'USD'], ['1,500', 'USD'], ['-5', 'USD'], ['50 $', 'USD'], ['5,', 'USD'], ['1e3', 'CDF']] as const) expect(readAmount(v, c), `${v} ${c}`).toBeNull();
  });
  it('relit ce qu’il préremplit', () => {
    for (const n of [1, 29, 35_71, 50_00, 49_50, 1_250_05]) expect(readAmount(amountText(n, 'USD'), 'USD')).toBe(n);
    expect([amountText(50_00, 'USD'), amountText(49_50, 'USD'), amountText(150_000, 'CDF')]).toEqual(['50', '49,50', '150000']);
  });
});

it('convertit comme le serveur', () => {
  expect(convert(140_000, 'CDF', 'USD', 2800)).toBe(50_00);
  expect(convert(100_000, 'CDF', 'USD', 2800)).toBe(35_71);
  expect(convert(20_69, 'USD', 'CDF', 2900)).toBe(60_001);
  expect(settlement(13_29, 'USD', 'CDF', 2900)).toBe(38_541);
  expect(totalInFrancs({ CDF: 20_000, USD: 50_00 }, 2800)).toBe(160_000);
  expect(totalInFrancs({ CDF: -20_000, USD: 50_00 }, 2800)).toBe(140_000);
});
