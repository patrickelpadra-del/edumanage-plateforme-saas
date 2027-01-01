import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { loadConfig } from '../core/config.js';
import { Database, type Db } from '../core/db.js';
import { hashPassword } from '../core/security.js';
import { createStudent, enroll } from '../modules/people.js';
import { createPeriods } from '../modules/school.js';
import { required } from './env.js';

// Données FICTIVES de démonstration, dans une école marquée is_demo (bandeau visible dans l'interface).
const config = loadConfig();
if (config.NODE_ENV === 'production') {
  console.error('Les données de démonstration sont interdites en production.');
  process.exit(1);
}
const PASSWORD = process.env.SEED_PASSWORD ?? 'Demo-Ecole-2026';
const passwordHash = await hashPassword(PASSWORD);

let seed = 20261230;
const random = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

const now = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kinshasa' }).format(new Date())}T00:00:00Z`);
const startYear = now.getUTCMonth() >= 7 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
const yearStart = new Date(Date.UTC(startYear, 8, 1));
const yearEnd = new Date(Date.UTC(startYear + 1, 6, 5));

const owner = new pg.Client({ connectionString: required('DATABASE_ADMIN_URL') });
await owner.connect();
const database = new Database(config.DATABASE_URL, 2);

async function school(code: string, name: string, address: string): Promise<string | null> {
  const { rows } = await owner.query("INSERT INTO schools (code, name, city, address, status, plan, is_demo) VALUES ($1,$2,'Kinshasa',$3,'active','démonstration',true) ON CONFLICT (code) DO NOTHING RETURNING id", [code, name, address]);
  return rows[0]?.id ?? null;
}

async function user(db: Db, fullName: string, phone: string, roles: string[], extra: { active?: boolean; speciality?: string; onLeave?: boolean; username?: string } = {}): Promise<string> {
  const active = extra.active ?? true;
  const { id } = await db.one(
    `INSERT INTO users (school_id, full_name, phone, username, password_hash, status, terms_accepted_at, terms_version) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $5::text IS NOT NULL THEN now() END, CASE WHEN $5::text IS NOT NULL THEN 'demo' END) RETURNING id`,
    [db.schoolId, fullName, phone || null, extra.username ?? null, active ? passwordHash : null, active ? 'active' : 'invited']);
  for (const role of roles) await db.run('INSERT INTO user_roles (school_id, user_id, role) VALUES ($1,$2,$3)', [db.schoolId, id, role]);
  if (roles.includes('teacher')) await db.run('INSERT INTO teachers (school_id, user_id, speciality, on_leave) VALUES ($1,$2,$3,$4)', [db.schoolId, id, extra.speciality ?? null, extra.onLeave ?? false]);
  if (roles.includes('parent')) await db.run('INSERT INTO parents (school_id, user_id) VALUES ($1,$2)', [db.schoolId, id]);
  return id;
}

async function seedHorizon(db: Db): Promise<void> {
  const S = db.schoolId;
  const admin = await user(db, 'Patrick Kabongo', '+243810000001', ['admin']);
  const kalala = await user(db, 'Joseph Kalala', '+243810000002', ['teacher', 'parent'], { speciality: 'Mathématiques' });
  const nsimba = await user(db, 'Béatrice Nsimba', '+243810000003', ['teacher'], { speciality: 'Français' });
  const lukusa = await user(db, 'Paul Lukusa', '+243810000004', ['teacher'], { speciality: 'Sciences' });
  const tshala = await user(db, 'Mireille Tshala', '+243810000005', ['teacher'], { speciality: 'Primaire' });
  const mutombo = await user(db, 'Alain Mutombo', '+243810000006', ['teacher'], { speciality: 'Histoire et géographie', onLeave: true });
  const kabeya = await user(db, 'Madame Kabeya', '+243810000010', ['parent']);

  const { id: year } = await db.one('INSERT INTO academic_years (school_id, label, starts_on, ends_on, is_current) VALUES ($1,$2,$3,$4,true) RETURNING id', [S, `${startYear}-${startYear + 1}`, iso(yearStart), iso(yearEnd)]);
  await createPeriods(db, year);

  const subjects: Record<string, string> = {};
  for (const name of ['Mathématiques', 'Français', 'Sciences', 'Histoire', 'Géographie', 'Éducation civique', 'Anglais']) subjects[name] = (await db.one('INSERT INTO subjects (school_id, name) VALUES ($1,$2) RETURNING id', [S, name])).id;

  const plan: Array<[string, string, string, Array<[string, string, number]>]> = [
    ['5e primaire', 'primaire', tshala, [['Mathématiques', tshala, 40], ['Français', tshala, 40], ['Sciences', lukusa, 20], ['Éducation civique', tshala, 10]]],
    ['6e primaire', 'primaire', tshala, [['Mathématiques', tshala, 40], ['Français', tshala, 40], ['Sciences', lukusa, 20], ['Éducation civique', tshala, 10]]],
    ['2e secondaire', 'secondaire', nsimba, [['Mathématiques', kalala, 40], ['Français', nsimba, 40], ['Sciences', lukusa, 20], ['Histoire', mutombo, 10], ['Anglais', nsimba, 20]]],
    ['3e secondaire', 'secondaire', lukusa, [['Mathématiques', kalala, 40], ['Français', nsimba, 40], ['Sciences', lukusa, 20], ['Géographie', mutombo, 10], ['Anglais', nsimba, 20]]],
    ['4e secondaire', 'secondaire', kalala, [['Mathématiques', kalala, 50], ['Français', nsimba, 40], ['Sciences', lukusa, 30], ['Histoire', mutombo, 10], ['Anglais', nsimba, 20]]],
  ];
  const classes: Record<string, { id: string; cycle: string; courses: Array<{ id: string; teacher: string }>; students: Array<{ id: string; level: number }> }> = {};
  for (const [name, cycle, head, courses] of plan) {
    const { id } = await db.one('INSERT INTO classes (school_id, academic_year_id, name, cycle, capacity, head_teacher_id) VALUES ($1,$2,$3,$4,45,$5) RETURNING id', [S, year, name, cycle, head]);
    classes[name] = { id, cycle, courses: [], students: [] };
    for (const [subject, teacher, max] of courses) classes[name]!.courses.push({ id: (await db.one('INSERT INTO class_subjects (school_id, class_id, subject_id, teacher_id, max_points) VALUES ($1,$2,$3,$4,$5) RETURNING id', [S, id, subjects[subject], teacher, max])).id, teacher });
  }

  // Élèves du prototype d'abord, puis des noms composés au hasard.
  const firstNames = { F: ['Merveille', 'Divine', 'Naomie', 'Rachel', 'Gloire', 'Bénédicte', 'Plamedi', 'Ruth', 'Dorcas', 'Exaucée'], M: ['Christian', 'Jonathan', 'Emmanuel', 'Trésor', 'Héritier', 'Samuel', 'Daniel', 'Glody', 'Chadrac', 'Israël'] };
  const lastNames = ['Mukendi', 'Tshibangu', 'Kasongo', 'Ngalula', 'Mwamba', 'Lumbala', 'Kapinga', 'Mbala', 'Nzuzi', 'Matondo', 'Makiese', 'Ilunga', 'Kalonji', 'Bope', 'Mayele'];
  type Row = [string, string, string, string, 'F' | 'M', number, string | null];
  const roster: Row[] = [
    ['Sarah', 'Kabeya', 'Mukendi', '4e secondaire', 'F', 0.79, 'kabeya'], ['David', 'Mbuyi', 'Kazadi', '3e secondaire', 'M', 0.62, 'Monsieur Mbuyi'], ['Grâce', 'Ilunga', 'Mbombo', '6e primaire', 'F', 0.86, 'Madame Ilunga'],
    ['Nathan', 'Kanku', 'Tshiala', '2e secondaire', 'M', 0.68, 'Monsieur Kanku'], ['Esther', 'Banza', 'Kyungu', '5e primaire', 'F', 0.81, 'Madame Banza'],
    ['Josué', 'Kabeya', 'Mukendi', '5e primaire', 'M', 0.71, 'kabeya'], ['Joël', 'Kalala', 'Kabongo', '6e primaire', 'M', 0.74, 'kalala'],
  ];
  for (const name of Object.keys(classes)) {
    while (roster.filter((r) => r[3] === name).length < 9) {
      const gender = random() < 0.5 ? 'F' : 'M';
      roster.push([pick(firstNames[gender]), pick(lastNames), pick(lastNames), name, gender, 0.45 + random() * 0.45, random() < 0.8 ? '' : null]);
    }
  }
  let phone = 810_000_100;
  const students: Array<{ id: string; cls: string; parent: string | null }> = [];
  for (const [firstName, lastName, middleName, cls, gender, level, parent] of roster) {
    const age = { '5e primaire': 10, '6e primaire': 11, '2e secondaire': 13, '3e secondaire': 14, '4e secondaire': 15 }[cls]!;
    const birthDate = iso(new Date(Date.UTC(startYear - age, Math.floor(random() * 12), 1 + Math.floor(random() * 28))));
    const s = await createStudent(db, { firstName, lastName, middleName, gender, birthDate, birthPlace: 'Kinshasa' });
    await enroll(db, s.id, classes[cls]!.id, iso(yearStart));
    classes[cls]!.students.push({ id: s.id, level });
    const parentId = parent === null ? null : parent === 'kabeya' ? kabeya : parent === 'kalala' ? kalala
      : await user(db, parent || `${gender === 'F' ? 'Madame' : 'Monsieur'} ${lastName}`, `+243${phone++}`, ['parent'], { active: false });
    if (parentId) await db.run("INSERT INTO student_guardians (school_id, student_id, parent_id, relationship, status, decided_at, decided_by) VALUES ($1,$2,$3,$4,'verified',now(),$5)", [S, s.id, parentId, gender === 'F' ? 'mere' : 'pere', admin]);
    students.push({ id: s.id, cls, parent: parentId });
    if (firstName === 'Sarah') await db.run('UPDATE students SET user_id = $2 WHERE id = $1', [s.id, await user(db, 'Sarah Kabeya', '', ['student'], { username: s.matricule.toLowerCase() })]);
  }
  // Une demande de rattachement à vérifier.
  await db.run("INSERT INTO student_guardians (school_id, student_id, parent_id, relationship) VALUES ($1,$2,$3,'tuteur')", [S, students[1]!.id, kabeya]);

  // Appels : du lundi au samedi. Aujourd'hui, une partie des classes seulement.
  for (const [name, c] of Object.entries(classes)) {
    for (let d = addDays(yearStart, 5); d <= now; d = addDays(d, 1)) {
      if (d.getUTCDay() === 0 || (d.getTime() === now.getTime() && name.includes('secondaire'))) continue;
      const { id } = await db.one('INSERT INTO attendance_sheets (school_id, class_id, day, taken_by) VALUES ($1,$2,$3,$4) RETURNING id', [S, c.id, iso(d), c.courses[0]!.teacher]);
      const statuses = c.students.map(() => { const r = random(); return r < 0.93 ? 'present' : r < 0.965 ? 'absent' : r < 0.985 ? 'late' : 'excused'; });
      await db.run('INSERT INTO attendance_records (school_id, sheet_id, student_id, status) SELECT $1, $2, * FROM unnest($3::uuid[], $4::text[])', [S, id, c.students.map((x) => x.id), statuses]);
    }
  }

  // Évaluations des deux premières périodes, déjà publiées ; un brouillon pour l'enseignant.
  for (const c of Object.values(classes)) {
    const periods = await db.all('SELECT id FROM grading_periods WHERE academic_year_id = $1 AND cycle = $2 ORDER BY position LIMIT 2', [year, c.cycle]);
    for (const course of c.courses) {
      for (const [p, period] of periods.entries()) {
        for (const [title, max] of [['Interrogation', 10], ['Devoir', 20]] as const) {
          const givenOn = addDays(yearStart, 25 + p * 40 + (max === 20 ? 14 : 0));
          if (givenOn > now) continue;
          const { id } = await db.one('INSERT INTO assessments (school_id, class_subject_id, period_id, title, max_score, given_on, published_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,now(),$7) RETURNING id', [S, course.id, period.id, `${title} ${p + 1}`, max, iso(givenOn), course.teacher]);
          for (const s of c.students) {
            const score = Math.round(Math.min(1, Math.max(0.15, s.level + (random() - 0.5) * 0.25)) * max * 2) / 2;
            await db.run('INSERT INTO grades (school_id, assessment_id, student_id, score, updated_by) VALUES ($1,$2,$3,$4,$5)', [S, id, s.id, score, course.teacher]);
          }
        }
      }
    }
  }

  // Frais et paiements à la caisse. Le taux du dollar est fictif, comme le reste.
  const RATE = 2800;
  await db.run('INSERT INTO exchange_rates (school_id, rate, set_by, created_at) VALUES ($1,$2,$3,$4)', [S, RATE, admin, yearStart]);
  const fee = async (label: string, currency: 'CDF' | 'USD', amount: number, due: Date, cycle: string | null) =>
    ({ id: (await db.one<{ id: string }>('INSERT INTO fees (school_id, academic_year_id, label, currency, amount, due_on, cycle, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [S, year, label, currency, amount, iso(due), cycle, admin])).id, label, currency, amount, due: iso(due), cycle });
  const fees = [
    await fee('Minerval · 1er trimestre', 'CDF', 150_000, new Date(Date.UTC(startYear, 9, 15)), null),
    await fee('Minerval · 2e trimestre', 'CDF', 150_000, new Date(Date.UTC(startYear + 1, 0, 31)), null),
    await fee('Laboratoire et informatique', 'USD', 25_00, new Date(Date.UTC(startYear, 10, 30)), 'secondaire'),
  ];
  let receipt = 0;
  for (const [i, s] of students.entries()) {
    const invoices: string[] = [];
    for (const f of fees) if (!f.cycle || f.cycle === classes[s.cls]!.cycle) invoices.push((await db.one('INSERT INTO invoices (school_id, student_id, academic_year_id, fee_id, label, currency, amount, due_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [S, s.id, year, f.id, f.label, f.currency, f.amount, f.due])).id);
    const ratio = i === 0 ? 1 : pick([1, 1, 1, 0.7, 0.5, 0]);
    if (!ratio) continue;
    const when = addDays(yearStart, 10 + Math.floor(random() * 60));
    const pay = async (invoice: string, currency: 'CDF' | 'USD', credited: number, amount: number, rate: number | null) => {
      const number = `REC-${startYear}-${String(++receipt).padStart(6, '0')}`;
      const p = await db.one(
        `INSERT INTO payments (school_id, student_id, amount, currency, credited_amount, credited_currency, rate, method, status, receipt_no, idempotency_key, created_by, created_at, confirmed_at) VALUES ($1,$2,$3,'CDF',$4,$5,$6,'especes','confirme',$7,$8,$9,$10,$10) RETURNING id`,
        [S, s.id, amount, credited, currency, rate, number, randomUUID(), admin, when > now ? now : when]);
      await db.run('INSERT INTO payment_allocations (school_id, payment_id, invoice_id, currency, amount) VALUES ($1,$2,$3,$4,$5)', [S, p.id, invoice, currency, credited]);
    };
    await pay(invoices[0]!, 'CDF', Math.round(150_000 * ratio), Math.round(150_000 * ratio), null);
    if (i === 0) await pay(invoices[2]!, 'USD', 15_00, 15 * RATE, RATE); // frais en dollars réglés en partie en francs
  }
  await db.run('INSERT INTO counters (school_id, name, value) VALUES ($1,$2,$3)', [S, `recu-${startYear}`, receipt]);

  // Annonces et rendez-vous du prototype.
  for (const [title, body, category] of [
    ['Rappel des frais scolaires', 'Veuillez consulter la situation financière de votre enfant.', 'finance'],
    ['Publication des résultats', 'Les résultats du dernier devoir sont disponibles.', 'pedagogie'],
    ['Réunion des parents', 'Samedi à 10h00, salle polyvalente.', 'information'],
  ]) await db.run("INSERT INTO announcements (school_id, title, body, category, audience, created_by, created_at) VALUES ($1,$2,$3,$4,'parents',$5, clock_timestamp())", [S, title, body, category, admin]);
  const saturday = addDays(now, 7 + ((6 - now.getUTCDay() + 7) % 7));
  const monday = addDays(now, ((1 - now.getUTCDay() + 7) % 7) || 7);
  await db.run("INSERT INTO events (school_id, title, location, starts_at, created_by) VALUES ($1,'Reprise des cours','Cour principale',$2,$3), ($1,'Réunion des parents','Salle polyvalente',$4,$3)", [S, `${iso(monday)}T06:30:00Z`, admin, `${iso(saturday)}T09:00:00Z`]);

  const { id: thread } = await db.one("INSERT INTO conversations (school_id, subject, to_direction, created_by) VALUES ($1,'Attestation de fréquentation',true,$2) RETURNING id", [S, kabeya]);
  await db.run("INSERT INTO conversation_participants (school_id, conversation_id, user_id, role, last_read_at) VALUES ($1,$2,$3,'parent', now() + interval '1 second')", [S, thread, kabeya]);
  await db.run('INSERT INTO messages (school_id, conversation_id, sender_id, body) VALUES ($1,$2,$3,$4)', [S, thread, kabeya, 'Bonjour, comment obtenir une attestation de fréquentation pour Sarah ?']);
  await db.run("INSERT INTO notifications (school_id, user_id, role, kind, title, body, link) VALUES ($1,$2,'admin','message','Nouveau message','Madame Kabeya : Attestation de fréquentation',$3)", [S, admin, `/communication/${thread}`]);
}

/** Semaine fictive, sans conflit. Complète aussi une démonstration installée avant l'emploi du temps, sans toucher à ce qui existe. */
async function seedTimetable(db: Db): Promise<boolean> {
  const year = await db.maybe('SELECT id FROM academic_years WHERE is_current');
  if (!year || await db.maybe('SELECT 1 FROM timetable_slots LIMIT 1')) return false;
  type Slot = { id: string; cycle: string; starts_at: string; ends_at: string };
  const slots: Slot[] = [];
  for (const [cycle, times] of [['primaire', '07:30 08:15 09:00 |09:45 10:05 10:50 11:35'], ['secondaire', '07:30 08:20 09:10 |10:00 10:20 11:10 12:00']] as const) {
    const at = times.split(' ');
    for (const [i, t] of at.slice(0, -1).entries()) {
      const pause = t.startsWith('|');
      const slot = await db.one<Slot>('INSERT INTO timetable_slots (school_id, academic_year_id, cycle, starts_at, ends_at, kind) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, cycle, starts_at, ends_at', [db.schoolId, year.id, cycle, t.replace('|', ''), at[i + 1]!.replace('|', ''), pause ? 'pause' : 'cours']);
      if (!pause) slots.push(slot);
    }
  }
  const classes = await db.all("SELECT id, name, cycle FROM classes WHERE academic_year_id = $1 AND cycle IN ('primaire', 'secondaire') ORDER BY cycle, name", [year.id]);
  const plan = [];
  for (const [n, c] of classes.entries()) {
    const draft = c.name === '2e secondaire'; // laissée en brouillon, avec un cours à placer
    const courses = await db.all('SELECT cs.id, cs.teacher_id, cs.max_points, s.name FROM class_subjects cs JOIN subjects s ON s.id = cs.subject_id WHERE cs.class_id = $1 ORDER BY s.name', [c.id]);
    const left = courses.filter((k) => !draft || k.name !== 'Anglais').map((k) => ({ id: k.id as string, teacher: k.teacher_id as string | null, hours: Math.min(5, Math.max(2, Math.round(k.max_points / 7))) }));
    plan.push({ id: c.id as string, cycle: c.cycle as string, draft, room: `Salle ${n + 1}`, left, perDay: Math.ceil(left.reduce((t, k) => t + k.hours, 0) / 5) });
  }
  for (let day = 1; day <= 6; day++) {
    const busy: Array<{ teacher: string; from: string; to: string }> = [];
    const done = new Set<string>();
    for (const slot of [...slots].sort((x, y) => x.starts_at.localeCompare(y.starts_at))) {
      for (const c of plan.filter((x) => x.cycle === slot.cycle)) {
        if (c.left.filter((k) => done.has(k.id)).length >= c.perDay) continue;
        const course = c.left.filter((k) => k.hours > 0 && !done.has(k.id) && !busy.some((b) => b.teacher === k.teacher && b.from < slot.ends_at && slot.starts_at < b.to)).sort((x, y) => y.hours - x.hours)[0];
        if (!course) continue;
        course.hours--; done.add(course.id);
        if (course.teacher) busy.push({ teacher: course.teacher, from: slot.starts_at, to: slot.ends_at });
        await db.run('INSERT INTO lessons (school_id, academic_year_id, class_id, class_subject_id, teacher_id, slot_id, day, starts_at, ends_at, room) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [db.schoolId, year.id, c.id, course.id, course.teacher, slot.id, day, slot.starts_at, slot.ends_at, c.room]);
      }
    }
  }
  await db.run('UPDATE classes SET timetable_published_at = $2 WHERE id = ANY($1::uuid[]) AND EXISTS (SELECT 1 FROM lessons l WHERE l.class_id = classes.id)', [plan.filter((c) => !c.draft).map((c) => c.id), yearStart]);
  return true;
}

const horizon = await school('institut-horizon', 'Institut Horizon', 'Avenue de la Démonstration, Gombe');
if (horizon) await database.tenant(horizon, seedHorizon);
const demo = horizon ?? (await owner.query("SELECT id FROM schools WHERE code = 'institut-horizon' AND is_demo")).rows[0]?.id;
const timetable = demo ? await database.tenant(demo, seedTimetable) : false;
const lumiere = await school('cs-lumiere', 'Complexe Scolaire Lumière', 'Avenue de l’Exemple, Limete');
if (lumiere) await database.tenant(lumiere, async (db) => { await user(db, 'Odette Mpiana', '+243820000001', ['admin']); });
await database.close();
await owner.end();

console.log(horizon ? 'Données de démonstration créées.' : timetable ? 'Emploi du temps fictif ajouté à la démonstration existante.' : 'Les données de démonstration existent déjà.');
console.log(`
Code école : institut-horizon      Mot de passe commun : ${PASSWORD}
  Direction    0810000001   Patrick Kabongo
  Enseignant   0810000002   Joseph Kalala (aussi parent)
  Parent       0810000010   Madame Kabeya (deux enfants)
  Élève        elv-0001     Sarah Kabeya
Seconde école, vide, pour constater l'isolation : cs-lumiere, 0820000001`);
