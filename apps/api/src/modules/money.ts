/** Montants entiers : francs congolais (CDF), ou cents de dollar américain (USD). */
export const CURRENCIES = ['CDF', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];
export type Balance = Record<Currency, number>;

const format = (n: number, digits: number) => new Intl.NumberFormat('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
export const money = (n: number, currency: Currency) => (currency === 'USD' ? `${format(n / 100, 2)} $` : `${format(n, 0)} FC`).replace(/[\u202f\u00a0]/g, ' ');

/** Convertit au taux donné (francs pour 1 dollar), à l'unité la plus proche. La base refait ce calcul et refuse tout écart. */
export const convert = (amount: number, from: Currency, to: Currency, rate: number) =>
  from === to ? amount : Math.round(from === 'CDF' ? (amount * 100) / rate : (amount * rate) / 100);

/** Plus petit montant à recevoir dans `paid` pour solder `due`, exprimé dans `owed`. */
export const settlement = (due: number, owed: Currency, paid: Currency, rate: number) =>
  owed === paid ? due : Math.ceil(owed === 'USD' ? (due * rate) / 100 : (due * 100) / rate);

export interface Paid { amount: number; currency: Currency; credited_amount: number; credited_currency: Currency; rate: number | null }
/** « 140 000 FC, soit 50,00 $ (1 $ = 2 800 FC) » */
export const received = (p: Paid) =>
  money(p.amount, p.currency) + (p.rate ? `, soit ${money(p.credited_amount, p.credited_currency)} (1 $ = ${money(p.rate, 'CDF')})` : '');
