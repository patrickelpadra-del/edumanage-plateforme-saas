const spaces = (s: string) => s.replace(/[\u202f\u00a0]/g, '\u00a0');
export const num = (n: number | null | undefined, digits = 1) => (n === null || n === undefined ? '—' : spaces(new Intl.NumberFormat('fr-FR', { maximumFractionDigits: digits }).format(n)));
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n, 0)} ${n > 1 ? many : one}`;

const parse = (d: string) => new Date(d.length === 10 ? `${d}T12:00:00Z` : d);
const make = (o: Intl.DateTimeFormatOptions) => (d: string | number, timeZone = 'Africa/Kinshasa') => new Intl.DateTimeFormat('fr-FR', { ...o, timeZone }).format(typeof d === 'number' ? d : parse(d));
export const date = make({ day: 'numeric', month: 'short', year: 'numeric' });
export const longDate = make({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const dateTime = make({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const dayMonth = make({ weekday: 'long', hour: '2-digit', minute: '2-digit' });
export const today = (timeZone = 'Africa/Kinshasa') => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const initials = (name: string) => name.replace(/^(Madame|Monsieur|Mme|M\.)\s+/i, '').split(/\s+/).map((w) => w[0] ?? '').slice(0, 2).join('').toUpperCase();
export const phone = (p: string | null | undefined) => (p ? p.replace(/^\+243(\d{2})(\d{3})(\d{2})(\d{2})$/, '0$1 $2 $3 $4') : '');

/** Lit un nombre saisi à la française : « 14,5 ». Renvoie null si vide, NaN si invalide. */
export function readNumber(v: string): number | null {
  const t = v.trim().replace(/\s/g, '').replace(',', '.');
  if (!t) return null;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

export const ATTENDANCE: Record<string, { label: string; tone: string }> = {
  present: { label: 'Présent', tone: 'good' }, absent: { label: 'Absent', tone: 'bad' }, late: { label: 'Retard', tone: 'warn' }, excused: { label: 'Excusé', tone: 'info' },
};
export const PAYMENT_STATUS: Record<string, { label: string; tone: string }> = {
  en_attente: { label: 'En attente', tone: 'warn' }, confirme: { label: 'Confirmé', tone: 'good' }, echoue: { label: 'Échoué', tone: 'bad' }, expire: { label: 'Expiré', tone: 'muted' }, annule: { label: 'Annulé', tone: 'bad' },
};
export const METHODS: Record<string, string> = { especes: 'Espèces', banque: 'Banque', mobile_money: 'Mobile Money' };
export const OPERATORS: Record<string, string> = { mpesa: 'M-Pesa', airtel: 'Airtel Money', orange: 'Orange Money', afrimoney: 'Afrimoney' };
export const RELATIONS: Record<string, string> = { mere: 'Mère', pere: 'Père', tuteur: 'Tuteur ou tutrice', autre: 'Autre' };
export const CYCLES: Record<string, string> = { maternelle: 'Maternelle', primaire: 'Primaire', secondaire: 'Secondaire' };
export const CATEGORIES: Record<string, string> = { information: 'Information', pedagogie: 'Pédagogie', finance: 'Finance', urgence: 'Urgence' };
export const ROLE_LABELS: Record<string, string> = { admin: 'Direction', teacher: 'Enseignant', parent: 'Parent', student: 'Élève' };
