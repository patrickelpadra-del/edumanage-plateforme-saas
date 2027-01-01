import { normalizePhone } from '../core/security.js';

export interface ImportRow {
  line: number; lastName: string; middleName: string | null; firstName: string; gender: string | null; birthDate: string | null;
  classId: string; parentName: string | null; parentPhone: string | null; relationship: string;
}
export interface ImportError { line: number; message: string }

const MAX_ROWS = 2000;
const simplify = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[\s_-]+/g, ' ');

/** Lecteur CSV : guillemets, sauts de ligne dans une cellule, séparateur « ; », « , » ou tabulation. */
export function parseCsv(input: string): Array<{ line: number; cells: string[] }> {
  const src = input.replace(/^\uFEFF/, '');
  const head = src.slice(0, src.search(/\r?\n|$/));
  const separator = [';', '\t', ','].sort((a, b) => head.split(b).length - head.split(a).length)[0]!;
  const rows: Array<{ line: number; cells: string[] }> = [];
  let cells: string[] = [], cell = '', quoted = false, line = 1, start = 1;
  const endRow = () => {
    cells.push(cell.trim());
    if (cells.some(Boolean)) rows.push({ line: start, cells });
    cells = []; cell = ''; start = line + 1;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else { if (ch === '\n') line++; cell += ch; }
    } else if (ch === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (ch === separator) { cells.push(cell.trim()); cell = ''; }
    else if (ch === '\n') { endRow(); line++; }
    else if (ch !== '\r') cell += ch;
  }
  endRow();
  return rows;
}

function readDate(value: string): string | null {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value);
  const iso = m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : value;
  const date = new Date(`${iso}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

const RELATIONS: Record<string, string> = { mere: 'mere', maman: 'mere', pere: 'pere', papa: 'pere', tuteur: 'tuteur', tutrice: 'tuteur' };

export function parseStudentsCsv(csv: string, classes: Array<{ id: string; name: string }>, today: string): { rows: ImportRow[]; errors: ImportError[] } {
  const [header, ...lines] = parseCsv(csv);
  const errors: ImportError[] = [];
  const rows: ImportRow[] = [];
  const columns = new Map((header?.cells ?? []).map((c, i) => [simplify(c), i]));
  const missing = ['nom', 'prenom', 'classe'].filter((c) => !columns.has(c));
  if (missing.length) return { rows, errors: [{ line: 1, message: `Colonne(s) obligatoire(s) absente(s) : ${missing.join(', ')}.` }] };
  if (lines.length > MAX_ROWS) return { rows, errors: [{ line: 1, message: `Fichier trop long : ${MAX_ROWS} élèves au maximum par import.` }] };
  const byName = new Map(classes.map((c) => [simplify(c.name), c.id]));

  for (const { line, cells } of lines) {
    const get = (name: string) => cells[columns.get(name) ?? -1] ?? '';
    const fail = (message: string) => errors.push({ line, message });
    const before = errors.length;
    const [lastName, firstName, middleName] = [get('nom'), get('prenom'), get('postnom')];
    if (!lastName || lastName.length > 60) fail('Nom manquant ou trop long.');
    if (!firstName || firstName.length > 60) fail('Prénom manquant ou trop long.');
    if (middleName.length > 60) fail('Postnom trop long.');
    const classId = byName.get(simplify(get('classe')));
    if (!classId) fail(`Classe inconnue : « ${get('classe')} ».`);
    const gender = get('sexe').toUpperCase().slice(0, 1);
    if (gender && !['F', 'M'].includes(gender)) fail('Sexe : indiquez F ou M.');
    const rawDate = get('date naissance') || get('date de naissance');
    const birthDate = rawDate ? readDate(rawDate) : null;
    if (rawDate && (!birthDate || birthDate > today)) fail(`Date de naissance invalide : « ${rawDate} » (attendu JJ/MM/AAAA).`);
    const parentName = get('parent nom') || get('parent');
    const rawPhone = get('parent telephone') || get('telephone');
    const parentPhone = rawPhone ? normalizePhone(rawPhone) : null;
    if (rawPhone && !parentPhone) fail(`Téléphone du parent invalide : « ${rawPhone} ».`);
    if (Boolean(parentName) !== Boolean(rawPhone)) fail('Indiquez à la fois le nom et le téléphone du parent, ou aucun des deux.');
    if (errors.length === before) {
      rows.push({ line, lastName, middleName: middleName || null, firstName, gender: gender || null, birthDate, classId: classId!, parentName: parentName || null, parentPhone, relationship: RELATIONS[simplify(get('parent lien') || get('lien'))] ?? 'autre' });
    }
  }
  return { rows, errors };
}
