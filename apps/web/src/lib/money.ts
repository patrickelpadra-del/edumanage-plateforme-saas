// Montants entiers : francs congolais (CDF), ou cents de dollar américain (USD). Deux soldes ne s'additionnent jamais.
export type Currency = 'CDF' | 'USD';
export type Balance = Record<Currency, number>;
export const CODES: Currency[] = ['CDF', 'USD'];
export const SYMBOL: Record<Currency, string> = { CDF: 'FC', USD: '$' };
export const IN: Record<Currency, string> = { CDF: 'en francs', USD: 'en dollars' };

const format = (n: number, min = 0, max = min) => new Intl.NumberFormat('fr-FR', { minimumFractionDigits: min, maximumFractionDigits: max }).format(n).replace(/[\u202f\u00a0]/g, '\u00a0');
export const money = (n: number, c: Currency) => `${c === 'USD' ? format(n / 100, 2) : format(n)}\u00a0${SYMBOL[c]}`;
/** « 1 $ = 2 800 FC », jamais coupé en fin de ligne. */
export const rateText = (rate: number) => `1\u00a0$\u00a0=\u00a0${money(rate, 'CDF')}`;
/** Sans symbole, pour les grands chiffres : 18 400 000 → « 18,4 M » ; en dessous d'un million, le montant exact. */
export const moneyShort = (n: number, c: Currency) => {
  const v = c === 'USD' ? n / 100 : n;
  return Math.abs(v) >= 1e6 ? `${format(v / 1e6, 0, 1)}\u00a0M` : format(v, Number.isInteger(v) ? 0 : 2);
};
/** « 150 000 FC + 25,00 $ », ou une chaîne vide si rien n'est dû. */
export const owed = (b: Balance) => CODES.filter((c) => b[c] > 0).map((c) => money(b[c], c)).join(' + ');
export const inAdvance = (b: Balance) => CODES.filter((c) => b[c] < 0).map((c) => money(-b[c], c)).join(' + ');

/** Même calcul que le serveur, qui reste seul à décider : sert à afficher l'équivalent avant l'envoi. */
export const convert = (n: number, from: Currency, to: Currency, rate: number) => (from === to ? n : Math.round(from === 'CDF' ? (n * 100) / rate : (n * rate) / 100));
/** Plus petit montant à remettre dans `paid` pour solder `due`, exprimé dans `owedIn`. */
export const settlement = (due: number, owedIn: Currency, paid: Currency, rate: number) => (owedIn === paid ? due : Math.ceil(owedIn === 'USD' ? (due * rate) / 100 : (due * 100) / rate));
export const totalInFrancs = (b: Balance, rate: number) => Math.max(0, b.CDF) + settlement(Math.max(0, b.USD), 'USD', 'CDF', rate);

/** Lit « 1 250,50 » ou « 150 000 ». Renvoie null si ce n'est pas un montant de cette monnaie : pas de centimes en francs. */
export function readAmount(text: string, c: Currency): number | null {
  const t = text.replace(/\s/g, '').replace(',', '.');
  if (!(c === 'USD' ? /^\d{1,8}(\.\d{1,2})?$/ : /^\d{1,10}$/).test(t)) return null;
  return c === 'USD' ? Math.round(Number(t) * 100) : Number(t);
}
/** Montant tel qu'on le taperait, pour préremplir un champ. */
export const amountText = (n: number, c: Currency) => (c === 'USD' ? (n / 100).toFixed(n % 100 ? 2 : 0).replace('.', ',') : String(n));
