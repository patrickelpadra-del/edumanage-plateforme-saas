import { describe, expect, it } from 'vitest';
import { buildSchool, dayOffset } from './fixture.js';
import { createWorld, uuid } from './world.js';

const world = await createWorld();
const s = await buildSchool(world, 'effacement');
const rows = async (sql: string, params: unknown[] = []) => (await world.owner.query(sql, params)).rows;
/** Tables où une valeur apparaît encore, toutes colonnes confondues. */
async function tablesWith(value: string): Promise<string[]> {
  const tables = (await rows("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")).map((t) => t.table_name as string);
  const found: string[] = [];
  for (const t of tables) if ((await world.owner.query(`SELECT 1 FROM ${t} x WHERE position($1 IN x::text) > 0 LIMIT 1`, [value])).rowCount) found.push(t);
  return found;
}

await s.admin.ok('post', '/fees', { label: 'Minerval', currency: 'CDF', amount: 90_000, dueOn: dayOffset(20) });
const pay = (studentId: string, payerName: string) => s.admin.ok('post', '/payments', { studentId, amount: 10_000, currency: 'CDF', creditedCurrency: 'CDF', method: 'especes', payerName, idempotencyKey: uuid() });
await s.admin.ok('put', `/classes/${s.classId}/attendance`, { day: dayOffset(0), baseVersion: 0, records: [{ studentId: s.sarah, status: 'absent', note: 'Fièvre' }, { studentId: s.david, status: 'present' }] });
await pay(s.sarah, 'Madame Kabeya');
await pay(s.david, 'Monsieur Mbuyi');
await s.parent.ok('post', '/payments/mobile-money', { studentId: s.sarah, amount: 5_000, currency: 'CDF', creditedCurrency: 'CDF', phone: '0899123456', operator: 'mpesa', idempotencyKey: uuid() });
await s.parent.ok('post', '/conversations', { to: 'direction', subject: 'Question', body: 'Bonjour' });

describe("Anonymisation d'un parent", () => {
  const url = `/users/${s.parent.userId}/anonymize`;
  it('demande un compte désactivé et le nom exact', async () => {
    expect((await s.admin.post(url, { confirmName: 'Madame Kabeya' })).status).toBe(409);
    await s.admin.ok('patch', `/users/${s.parent.userId}`, { disabled: true });
    expect((await s.admin.post(url, { confirmName: 'Quelqu’un' })).status).toBe(400);
    expect((await s.admin.post(`/users/${s.admin.userId}/anonymize`, { confirmName: 'Direction Test' })).status).toBe(409);
  });

  it('efface nom et numéros de toute la base, en gardant la comptabilité', async () => {
    const phone = await s.phoneOf(s.parent);
    expect(await tablesWith('Madame Kabeya')).toEqual(expect.arrayContaining(['notifications', 'payments', 'users']));
    const total = await rows('SELECT count(*)::int AS n, sum(amount)::int AS t, count(receipt_no)::int AS r FROM payments');
    await s.admin.ok('post', url, { confirmName: 'madame kabeya' });
    for (const value of ['Madame Kabeya', phone, '899123456']) expect(await tablesWith(value), value).toEqual([]);
    expect(await rows('SELECT count(*)::int AS n, sum(amount)::int AS t, count(receipt_no)::int AS r FROM payments')).toEqual(total);
    // Les autres payeurs ne sont pas touchés.
    expect((await rows("SELECT payer_name FROM payments WHERE student_id = $1", [s.david]))[0].payer_name).toBe('Monsieur Mbuyi');
  });

  it('ferme tout accès, sans retour possible', async () => {
    expect((await s.parent.get('/auth/me')).status).toBe(401);
    expect((await s.admin.ok('get', '/users?role=parent')).items.map((u: { full_name: string }) => u.full_name)).toEqual(['Monsieur Mbuyi']);
    expect((await s.admin.patch(`/users/${s.parent.userId}`, { disabled: false })).status).toBe(404);
    expect((await s.admin.post(`/users/${s.parent.userId}/access-link`)).status).toBe(404);
    expect((await s.admin.post(url, { confirmName: 'Compte anonymisé' })).status).toBe(404);
    expect((await s.admin.ok('get', `/students/${s.sarah}`)).guardians).toEqual([]);
    const { items } = { items: await s.admin.ok('get', '/conversations') };
    expect(JSON.stringify(items)).toContain('Compte anonymisé');
  });
});

describe("Anonymisation d'un enseignant", () => {
  it("libère ses cours de l'année et garde les notes", async () => {
    const assessment = (await s.teacher.ok('post', `/courses/${s.mathsCourse}/assessments`, { periodId: s.periods[0]!.id, title: 'Interrogation', maxScore: 20, givenOn: dayOffset(-2) })).id;
    await s.teacher.ok('put', `/assessments/${assessment}/grades`, { baseVersion: 1, grades: [{ studentId: s.sarah, score: 15 }] });
    await s.admin.ok('patch', `/users/${s.teacher.userId}`, { disabled: true });
    await s.admin.ok('post', `/users/${s.teacher.userId}/anonymize`, { confirmName: 'Joseph Kalala' });
    expect(await tablesWith('Joseph Kalala')).toEqual([]);
    expect((await rows('SELECT teacher_id FROM class_subjects WHERE id = $1', [s.mathsCourse]))[0].teacher_id).toBeNull();
    expect((await rows('SELECT head_teacher_id FROM classes WHERE id = $1', [s.classId]))[0].head_teacher_id).toBeNull();
    expect((await s.admin.ok('get', `/students/${s.sarah}/grades`)).grades).toHaveLength(1);
    expect((await s.admin.ok('get', '/users?role=teacher')).items.map((u: { full_name: string }) => u.full_name)).toEqual(['Béatrice Nsimba']);
  });
});

describe("Anonymisation d'un élève", () => {
  it('refuse de passer par le compte plutôt que par le dossier', async () => {
    await s.admin.ok('patch', `/users/${s.pupil.userId || (await rows('SELECT user_id FROM students WHERE id = $1', [s.sarah]))[0].user_id}`, { disabled: true });
    const account = (await rows('SELECT user_id FROM students WHERE id = $1', [s.sarah]))[0].user_id;
    expect((await s.admin.post(`/users/${account}/anonymize`, { confirmName: 'Sarah Kabeya' })).status).toBe(409);
  });

  it('efface aussi le payeur et les notifications qui le nomment', async () => {
    const name = (await s.admin.ok('get', `/students/${s.david}`)).name as string;
    await pay(s.david, 'Oncle Payeur');
    expect(await tablesWith(name)).toContain('notifications');
    const { matricule } = await s.admin.ok('get', `/students/${s.david}`);
    await s.admin.ok('post', `/students/${s.david}/archive`, { archived: true });
    await s.admin.ok('post', `/students/${s.david}/anonymize`, { confirmMatricule: matricule });
    for (const value of [name, 'Oncle Payeur']) expect(await tablesWith(value), value).toEqual([]);
    expect(await rows('SELECT count(*)::int AS n FROM payments WHERE student_id = $1 AND receipt_no IS NOT NULL', [s.david])).toEqual([{ n: 2 }]);
  });
});
