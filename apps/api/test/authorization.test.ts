import { describe, expect, it } from 'vitest';
import { ROLES } from '../src/core/http.js';
import { buildSchool, dayOffset } from './fixture.js';
import { createWorld, uuid } from './world.js';

const world = await createWorld({ VAPID_PUBLIC_KEY: 'x', VAPID_PRIVATE_KEY: 'x', VAPID_SUBJECT: 'mailto:test@example.org' });
const a = await buildSchool(world, 'horizon');
const b = await buildSchool(world, 'lumiere');
const protectedRoutes = world.app.routes.filter((r) => r.roles !== 'public');

// Données de l'école A pour remplir les paramètres d'URL.
const assessment = (await a.teacher.ok('post', `/courses/${a.mathsCourse}/assessments`, { periodId: a.periods[0]!.id, title: 'Interrogation 1', maxScore: 20, givenOn: dayOffset(-3) })).id;
await a.teacher.ok('put', `/assessments/${assessment}/grades`, { baseVersion: 1, grades: [{ studentId: a.sarah, score: 15 }] });
const fee = (await a.admin.ok('post', '/fees', { label: 'Minerval', currency: 'CDF', amount: 50_000, dueOn: dayOffset(20) })).id;
const payment = (await a.admin.ok('post', '/payments', { studentId: a.sarah, amount: 10_000, currency: 'CDF', creditedCurrency: 'CDF', method: 'especes', idempotencyKey: uuid() })).id;
const announcement = (await a.admin.ok('post', '/announcements', { title: 'Réunion', body: 'Samedi à 10h', category: 'information', audience: 'tous' })).id;
const event = (await a.admin.ok('post', '/events', { title: 'Réunion', startsAt: new Date(Date.now() + 86_400_000).toISOString() })).id;
const conversation = (await a.parent.ok('post', '/conversations', { to: 'direction', subject: 'Question', body: 'Bonjour' })).id;
await a.admin.ok('post', '/finance/rates', { rate: 2800 });
for (const x of [a, b]) await x.admin.ok('put', '/timetable/slots', { cycle: 'secondaire', slots: [{ startsAt: '07:30', endsAt: '08:20', kind: 'cours' }] });
const slotOf = async (x: typeof a) => (await x.admin.ok('get', '/timetable')).slots[0].id as string;
const lesson = (await a.admin.ok('post', `/classes/${a.classId}/lessons`, { slotId: await slotOf(a), day: 1, courseId: a.mathsCourse })).id;
await a.admin.ok('post', `/classes/${a.classId}/timetable/publish`, { published: true });
await a.admin.ok('post', `/classes/${a.classId}/reports`, { term: 1, acceptMissing: true });
const q = async (sql: string) => (await world.owner.query(sql, [a.id])).rows[0].id as string;
const report = await q('SELECT id FROM report_publications WHERE school_id = $1');
const invoice = await q('SELECT id FROM invoices WHERE school_id = $1 LIMIT 1');
const guardian = await q('SELECT id FROM student_guardians WHERE school_id = $1 LIMIT 1');
const year = await q('SELECT id FROM academic_years WHERE school_id = $1');
const session = await q("SELECT s.id FROM sessions s JOIN user_roles r ON r.user_id = s.user_id AND r.role = 'admin' WHERE s.school_id = $1");

const IDS: Record<string, string> = {
  students: a.sarah, classes: a.classId, courses: a.mathsCourse, assessments: assessment, fees: fee, invoices: invoice, payments: payment, announcements: announcement,
  events: event, conversations: conversation, guardians: guardian, years: year, users: a.teacher.userId, auth: session, lessons: lesson,
};
const QUERY: Record<string, string> = { '/classes/:id/results': '?term=1', '/payments/export': `?from=${dayOffset(-5)}&to=${dayOffset(0)}`, '/users': '?role=parent' };
const fill = (url: string) => url.replace(':reportId', report).replace(':term', '1').replace(':id', IDS[url.split('/')[1]!] ?? 'MANQUANT') + (QUERY[url] ?? '');

// Corps valides : le refus doit venir de l'autorisation, pas d'une erreur de saisie.
const BODY: Record<string, unknown> = {
  'PATCH /classes/:id': { name: 'Piraté' }, 'POST /classes/:id/courses': { subjectId: b.maths }, 'PATCH /courses/:id': { maxPoints: 99 },
  'POST /classes/:id/lessons': { slotId: await slotOf(b), day: 2, courseId: b.mathsCourse }, 'POST /classes/:id/timetable/publish': { published: false }, 'PATCH /lessons/:id': { courseId: b.mathsCourse, room: 'pirate' },
  'PATCH /students/:id': { firstName: 'Piraté' }, 'POST /students/:id/enroll': { classId: b.classId }, 'POST /students/:id/archive': { archived: true },
  'POST /users/:id/anonymize': { confirmName: 'Joseph Kalala' }, 'POST /users/:id/mfa/reset': { password: 'pirate' },
  'POST /students/:id/anonymize': { confirmMatricule: 'ELV-0001' }, 'POST /students/:id/guardians': { fullName: 'Pirate', phone: '0810000000', relationship: 'autre', identityChecked: true },
  'PATCH /guardians/:id': { status: 'verified' }, 'PATCH /users/:id': { disabled: true },
  'PUT /classes/:id/attendance': { day: dayOffset(0), baseVersion: 0, records: [{ studentId: a.sarah, status: 'absent' }] },
  'POST /courses/:id/assessments': { periodId: b.periods[0]!.id, title: 'Pirate', maxScore: 10, givenOn: dayOffset(0) },
  'PUT /assessments/:id/grades': { baseVersion: 2, grades: [{ studentId: a.sarah, score: 0 }] }, 'POST /assessments/:id/publish': { published: true },
  'POST /classes/:id/reports': { term: 2, acceptMissing: true }, 'POST /invoices/:id/discount': { discount: 50_000, reason: 'pirate' }, 'POST /invoices/:id/cancel': { reason: 'pirate' },
  'POST /payments/:id/void': { reason: 'pirate' }, 'POST /conversations/:id/messages': { body: 'pirate' },
};

describe('Toutes les routes protégées', () => {
  it.each(protectedRoutes.map((r) => [`${r.method} ${r.url}`, r] as const))('%s : refus sans session et avec un mauvais rôle', async (key, r) => {
    expect((await world.anonymous().call(r.method, fill(r.url), r.method === 'GET' ? undefined : (BODY[key] ?? {}))).status).toBe(401);
    const clients = { admin: a.admin, teacher: a.teacher, parent: a.parent, student: a.pupil };
    for (const role of ROLES) {
      if ((r.roles as readonly string[]).includes(role)) continue;
      expect((await clients[role].call(r.method, fill(r.url), r.method === 'GET' ? undefined : (BODY[key] ?? {}))).status, `${role} sur ${key}`).toBe(403);
    }
  });
});

describe('Toutes les routes de lecture', () => {
  it.each(protectedRoutes.filter((r) => r.method === 'GET').map((r) => [r.url, r] as const))('GET %s répond pour chaque rôle autorisé', async (_, r) => {
    const clients = { admin: a.admin, teacher: a.teacher, parent: a.parent, student: a.pupil };
    for (const role of r.roles as readonly (typeof ROLES)[number][]) {
      // La conversation de test lie un parent et la direction : l'enseignant ne doit pas savoir qu'elle existe.
      const expected = r.url === '/conversations/:id' && role === 'teacher' ? 404 : 200;
      expect((await clients[role].call('GET', fill(r.url))).status, `${role} sur ${r.url}`).toBe(expected);
    }
  });
});

describe('Une autre école', () => {
  const withIds = protectedRoutes.filter((r) => r.url.includes(':'));
  const snapshot = async () => {
    const tables = (await world.owner.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'school_id' AND table_name NOT IN ('sessions') ORDER BY 1")).rows.map((x) => x.table_name as string);
    const out: Record<string, string> = {};
    for (const t of tables) out[t] = (await world.owner.query(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x WHERE school_id = $1`, [a.id])).rows[0].h;
    return out;
  };

  it('ne peut ni lire ni modifier par identifiant, quel que soit le rôle', async () => {
    const before = await snapshot();
    for (const r of withIds) {
      const key = `${r.method} ${r.url}`;
      expect(fill(r.url), key).not.toContain('MANQUANT');
      const clients = { admin: b.admin, teacher: b.teacher, parent: b.parent, student: b.pupil };
      for (const role of r.roles as readonly (keyof typeof clients)[]) {
        const res = await clients[role].call(r.method, fill(r.url), r.method === 'GET' ? undefined : (BODY[key] ?? {}));
        const harmless = key === 'POST /fees/:id/issue' && res.body.issued === 0; // aucun frais visible, donc aucune facture
        if (!harmless) expect([400, 404, 409], `${role} de l'école B sur ${key} → ${res.status} ${JSON.stringify(res.body)}`).toContain(res.status);
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  it("n'apparaît dans aucune liste", async () => {
    const lists = protectedRoutes.filter((r) => r.method === 'GET' && !r.url.includes(':'));
    const secrets = [a.sarah, a.classId, payment, announcement, conversation, a.teacher.userId, lesson];
    for (const r of lists) {
      for (const [role, client] of Object.entries({ admin: b.admin, teacher: b.teacher, parent: b.parent, student: b.pupil })) {
        if (!(r.roles as readonly string[]).includes(role)) continue;
        const text = JSON.stringify((await client.call('GET', r.url + (QUERY[r.url] ?? '')).catch(() => ({ body: '' }))).body);
        for (const s of secrets) expect(text, `${role} sur ${r.url}`).not.toContain(s);
      }
    }
  });
});

describe('Dans la même école', () => {
  it('un parent ne voit que ses enfants vérifiés', async () => {
    for (const path of ['grades', 'attendance', 'account']) {
      expect((await a.parent.get(`/students/${a.sarah}/${path}`)).status).toBe(200);
      expect((await a.parent.get(`/students/${a.grace}/${path}`)).status).toBe(200);
      expect((await a.parent.get(`/students/${a.david}/${path}`)).status).toBe(404);
    }
    expect((await a.otherParent.get(`/payments/${payment}`)).status).toBe(404);
    expect((await a.otherParent.post('/payments/mobile-money', { studentId: a.sarah, amount: 1000, currency: 'CDF', creditedCurrency: 'CDF', phone: '0812345678', operator: 'mpesa', idempotencyKey: uuid() })).status).toBe(404);
  });

  it("un lien révoqué coupe l'accès immédiatement", async () => {
    const links = (await a.admin.ok('get', `/students/${a.grace}`)).guardians;
    await a.admin.ok('patch', `/guardians/${links[0].id}`, { status: 'revoked' });
    expect((await a.parent.get(`/students/${a.grace}/grades`)).status).toBe(404);
    await a.admin.ok('patch', `/guardians/${links[0].id}`, { status: 'verified' });
    expect((await a.parent.get(`/students/${a.grace}/grades`)).status).toBe(200);
  });

  it("un enseignant n'atteint que ses classes et ses cours", async () => {
    expect((await a.teacher.get(`/classes/${a.otherClassId}`)).status).toBe(404);
    expect((await a.teacher.get(`/students/${a.grace}`)).status).toBe(404);
    expect((await a.teacher.get(`/courses/${a.frenchCourse}`)).status).toBe(404);
    expect((await a.otherTeacher.get(`/assessments/${assessment}`)).status).toBe(404);
    const list = await a.teacher.ok('get', '/students');
    expect(list.items.map((s: { id: string }) => s.id).sort()).toEqual([a.sarah, a.david].sort());
    expect(JSON.stringify(list)).not.toContain('balance');
    expect(JSON.stringify(await a.teacher.ok('get', `/students/${a.sarah}`))).not.toMatch(/phone|balance|address/);
  });

  it("l'espace élève n'expose jamais la situation financière", async () => {
    const family = await a.pupil.ok('get', '/family');
    expect(family.children).toHaveLength(1);
    expect(family.children[0]).not.toHaveProperty('balance');
    expect((await a.pupil.get(`/students/${a.sarah}/account`)).status).toBe(403);
    expect((await a.pupil.get(`/students/${a.david}/grades`)).status).toBe(404);
  });
});
