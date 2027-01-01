import { describe, expect, it } from 'vitest';
import { computeReports } from '../src/modules/reportcard.js';
import { buildSchool, dayOffset } from './fixture.js';
import { createWorld } from './world.js';

const world = await createWorld();
const s = await buildSchool(world, 'horizon');
const today = dayOffset(0);

describe('Appel', () => {
  const url = `/classes/${s.classId}/attendance`;
  it('enregistre, notifie seulement les bons parents et accepte un renvoi identique', async () => {
    expect(await s.teacher.ok('get', url)).toMatchObject({ version: 0, day: today });
    const body = { day: today, baseVersion: 0, records: [{ studentId: s.sarah, status: 'absent' }, { studentId: s.david, status: 'present' }] };
    expect(await s.teacher.ok('put', url, body)).toEqual({ version: 1, ignored: [] });
    expect(await s.teacher.ok('put', url, body)).toEqual({ version: 1, ignored: [] }); // réponse perdue puis renvoi
    expect((await s.parent.ok('get', '/notifications')).items.map((n: { title: string }) => n.title)).toEqual(['Absence signalée']);
    expect((await s.otherParent.ok('get', '/notifications')).unread).toBe(0);
  });
  it('détecte un conflit et renvoie la version du serveur', async () => {
    const res = await s.admin.put(url, { day: today, baseVersion: 0, records: [{ studentId: s.sarah, status: 'late' }] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('conflit_version');
    expect(res.body.details).toMatchObject({ version: 1, takenBy: 'Joseph Kalala' });
    await s.admin.ok('put', url, { day: today, baseVersion: 1, records: [{ studentId: s.sarah, status: 'excused', note: 'Malade' }] });
    expect((await s.parent.ok('get', '/notifications')).items[0].title).toBe('Présence corrigée');
  });
  it('sérialise deux envois simultanés', async () => {
    const day = dayOffset(-1);
    const results = await Promise.all(['absent', 'late'].map((status) => s.teacher.put(url, { day, baseVersion: 0, records: [{ studentId: s.sarah, status }] })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });
  it('borne les dates et ignore un élève parti', async () => {
    const rec = [{ studentId: s.sarah, status: 'present' }];
    expect((await s.teacher.put(url, { day: dayOffset(1), baseVersion: 0, records: rec })).status).toBe(400);
    expect((await s.teacher.put(url, { day: dayOffset(-9), baseVersion: 0, records: rec })).status).toBe(400);
    expect((await s.admin.put(url, { day: dayOffset(-9), baseVersion: 0, records: [...rec, { studentId: s.grace, status: 'absent' }] })).body.ignored).toEqual([s.grace]);
    expect((await s.admin.put(url, { day: dayOffset(-300), baseVersion: 0, records: rec })).status).toBe(400);
  });
  it('résume pour la famille', async () => {
    const a = await s.parent.ok('get', `/students/${s.sarah}/attendance`);
    expect(a.summary.days).toBe(3);
    expect(a.incidents.find((i: { day: string }) => i.day === today)).toMatchObject({ status: 'excused', note: 'Malade' });
  });
});

describe('Calcul du bulletin', () => {
  const periods = [{ id: 'p1', label: 'P1', kind: 'periode', weight: 1 }, { id: 'ex', label: 'Examen', kind: 'examen', weight: 2 }];
  const courses = [{ id: 'm', subject: 'Maths', maxPoints: 40 }, { id: 'f', subject: 'Français', maxPoints: 20 }];
  const n = (studentId: string, courseId: string, periodId: string, score: number, max: number) => ({ studentId, courseId, periodId, score, max });
  it('applique maxima, poids de l’examen et place', () => {
    const [a, b, c, d] = computeReports(['a', 'b', 'c', 'd'], courses, periods, [
      n('a', 'm', 'p1', 15, 20), n('a', 'm', 'p1', 5, 10), n('a', 'm', 'ex', 30, 40), n('a', 'f', 'p1', 10, 10), n('a', 'f', 'ex', 20, 40),
      n('b', 'm', 'p1', 10, 20), n('c', 'm', 'p1', 5, 10)]);
    // Maths P1 : 20/30 × 40 = 26,7 ; examen : 30/40 × 80 = 60. Français : 20/20 et 20/40.
    expect(a!.lines[0]).toMatchObject({ cells: [26.7, 60], total: 86.7, max: 120 });
    expect(a!.lines[1]).toMatchObject({ cells: [20, 20], total: 40, max: 60 });
    expect(a).toMatchObject({ total: 126.7, max: 180, percent: 70.4, rank: 1, missing: 0 });
    expect([b!.rank, c!.rank]).toEqual([2, 2]); // ex æquo
    expect(b).toMatchObject({ percent: 50, max: 40, missing: 3 }); // les cases vides ne pénalisent pas
    expect(d).toMatchObject({ percent: null, rank: null, missing: 4 });
  });
});

describe('Notes et bulletins', () => {
  let maths = '';
  const create = (who: typeof s.teacher, course: string, title: string, period = 0) =>
    who.ok('post', `/courses/${course}/assessments`, { periodId: s.periods[period]!.id, title, maxScore: 20, givenOn: today }).then((r) => r.id as string);
  it('valide les notes côté serveur', async () => {
    maths = await create(s.teacher, s.mathsCourse, 'Interrogation 1');
    const put = (grades: unknown[], baseVersion = 1) => s.teacher.put(`/assessments/${maths}/grades`, { baseVersion, grades });
    expect((await put([{ studentId: s.sarah, score: 21 }])).status).toBe(400);
    expect((await put([{ studentId: s.sarah, score: -1 }])).status).toBe(400);
    expect((await put([{ studentId: s.grace, score: 10 }])).status).toBe(400);
    expect((await put([{ studentId: s.sarah, score: 5, absent: true }])).status).toBe(400);
    expect((await put([{ studentId: s.sarah, score: 16.5 }, { studentId: s.david, score: null, absent: true }])).body).toEqual({ version: 2 });
    expect((await put([{ studentId: s.sarah, score: 1 }], 1)).body.code).toBe('conflit_version');
  });
  it('ne montre rien à la famille avant publication', async () => {
    expect(await s.parent.ok('get', `/students/${s.sarah}/grades`)).toMatchObject({ average: null, grades: [] });
    await s.teacher.ok('post', `/assessments/${maths}/publish`, { published: true });
    expect(await s.parent.ok('get', `/students/${s.sarah}/grades`)).toMatchObject({ average: 16.5, grades: [{ subject: 'Mathématiques', score: 16.5 }] });
    expect(await s.pupil.ok('get', `/students/${s.sarah}/grades`)).toMatchObject({ average: 16.5 });
    expect((await s.pupil.ok('get', '/notifications')).items[0].title).toBe('Nouveau résultat');
  });
  it('trace une modification après publication', async () => {
    await s.teacher.ok('put', `/assessments/${maths}/grades`, { baseVersion: 2, grades: [{ studentId: s.sarah, score: 17 }] });
    expect((await s.admin.ok('get', '/audit'))[0]).toMatchObject({ action: 'note.modification_apres_publication', actor: 'Joseph Kalala' });
  });
  it('publie un bulletin figé, verrouille les notes, et l’ouvre même à une famille endettée', async () => {
    await s.admin.ok('post', '/fees', { label: 'Minerval', currency: 'CDF', amount: 500_000, dueOn: dayOffset(-30) });
    const french = await create(s.otherTeacher, s.frenchCourse, 'Dictée');
    await s.otherTeacher.ok('put', `/assessments/${french}/grades`, { baseVersion: 1, grades: [{ studentId: s.sarah, score: 12 }, { studentId: s.david, score: 18 }] });
    const refused = await s.admin.post(`/classes/${s.classId}/reports`, { term: 1 });
    expect(refused.body.code).toBe('notes_manquantes');
    expect((await s.teacher.post(`/classes/${s.classId}/reports`, { term: 1, acceptMissing: true })).status).toBe(403);
    await s.admin.ok('post', `/classes/${s.classId}/reports`, { term: 1, acceptMissing: true });

    expect((await s.teacher.put(`/assessments/${maths}/grades`, { baseVersion: 3, grades: [{ studentId: s.sarah, score: 20 }] })).body.code).toBe('verrouille');
    expect((await s.teacher.post(`/courses/${s.mathsCourse}/assessments`, { periodId: s.periods[1]!.id, title: 'Tardive', maxScore: 10, givenOn: today })).body.code).toBe('verrouille');

    const debt = await s.parent.ok('get', `/students/${s.sarah}/account`);
    expect(debt.balance).toEqual({ CDF: 500_000, USD: 0 });
    const { reports } = await s.parent.ok('get', `/students/${s.sarah}/grades`);
    // Maths 17/20 × 40 = 34 ; français 12/20 × 20 = 12 → 46/60 = 76,7 %. David : 18/20 → 90 %.
    expect(reports[0]).toMatchObject({ percent: 76.7, rank: 2, class_size: 2 });
    const card = await s.parent.ok('get', `/students/${s.sarah}/reports/${reports[0].id}`);
    expect(card.data).toMatchObject({ total: 46, max: 60, termLabel: '1er semestre', attendance: { excused: 1 } });
    expect((await s.otherParent.get(`/students/${s.sarah}/reports/${reports[0].id}`)).status).toBe(404);
    expect((await s.otherParent.get(`/students/${s.david}/reports/${reports[0].id}`)).status).toBe(200);
  });
  it('permet de corriger après retrait de la publication', async () => {
    await s.admin.ok('del', `/classes/${s.classId}/reports/1`);
    expect((await s.parent.ok('get', `/students/${s.sarah}/grades`)).reports).toEqual([]);
    await s.teacher.ok('put', `/assessments/${maths}/grades`, { baseVersion: 3, grades: [{ studentId: s.sarah, score: 18 }] });
  });
});
