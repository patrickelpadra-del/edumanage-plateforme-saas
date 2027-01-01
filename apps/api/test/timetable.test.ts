import { describe, expect, it } from 'vitest';
import { buildSchool, dayOffset } from './fixture.js';
import { createWorld } from './world.js';

const world = await createWorld();
const s = await buildSchool(world, 'horaire');
interface Slot { id: string; cycle: string; starts_at: string; ends_at: string; kind: string; lessons: number }
interface Lesson { id: string; day: number; starts_at: string; ends_at: string; subject: string; teacher: string | null; teacher_id: string | null; room: string | null; class_name: string }

const slots = async (cycle: string): Promise<Slot[]> => (await s.admin.ok('get', '/timetable')).slots.filter((x: Slot) => x.cycle === cycle);
const save = (cycle: string, rows: Array<{ id?: string; startsAt: string; endsAt: string; kind: string }>) => s.admin.put('/timetable/slots', { cycle, slots: rows });
const same = (list: Slot[]) => list.map((x) => ({ id: x.id, startsAt: x.starts_at, endsAt: x.ends_at, kind: x.kind }));
const put = (classId: string, slotId: string, day: number, courseId: string, room?: string) => s.admin.post(`/classes/${classId}/lessons`, { slotId, day, courseId, room });
const week = async (classId = s.classId, client = s.admin) => client.ok('get', `/classes/${classId}/timetable`);
const publish = (published = true, classId = s.classId) => s.admin.ok('post', `/classes/${classId}/timetable/publish`, { published });
const notices = async (client: typeof s.parent) => (await client.ok('get', '/notifications')).items.filter((n: { kind: string }) => n.kind === 'horaire');

const primaryMaths = (await s.admin.ok('post', `/classes/${s.otherClassId}/courses`, { subjectId: s.maths, teacherId: s.teacher.userId })).id as string;

describe('Heures de cours', () => {
  it('enregistre les heures dans l’ordre, avec la récréation', async () => {
    expect((await save('secondaire', [
      { startsAt: '08:20', endsAt: '09:10', kind: 'cours' }, { startsAt: '07:30', endsAt: '08:20', kind: 'cours' }, { startsAt: '09:10', endsAt: '09:30', kind: 'pause' }, { startsAt: '09:30', endsAt: '10:20', kind: 'cours' },
    ])).status).toBe(200);
    expect((await slots('secondaire')).map((x) => `${x.starts_at}-${x.ends_at} ${x.kind}`)).toEqual(['07:30-08:20 cours', '08:20-09:10 cours', '09:10-09:30 pause', '09:30-10:20 cours']);
    expect((await save('primaire', [{ startsAt: '08:00', endsAt: '08:45', kind: 'cours' }, { startsAt: '10:20', endsAt: '11:05', kind: 'cours' }])).status).toBe(200);
  });
  it('refuse des heures impossibles', async () => {
    const one = { startsAt: '07:30', endsAt: '08:20', kind: 'cours' };
    expect((await save('maternelle', [{ ...one, endsAt: '07:30' }])).status).toBe(400);
    expect((await save('maternelle', [one, { startsAt: '08:00', endsAt: '09:00', kind: 'cours' }])).body.message).toBe('Deux heures se chevauchent à 8h00.');
    expect((await save('maternelle', [{ ...one, startsAt: '25:00' }])).status).toBe(400);
    expect((await save('maternelle', [{ ...one, startsAt: '7:30' }])).status).toBe(400);
    expect((await save('maternelle', [{ ...one, id: (await slots('primaire'))[0]!.id }])).status).toBe(404);
    expect(await slots('maternelle')).toEqual([]);
  });
});

describe('Placement des cours', () => {
  it('place un cours et montre à la direction où les enseignants sont pris', async () => {
    const [first] = await slots('secondaire');
    expect((await put(s.classId, first!.id, 1, s.mathsCourse, ' Salle 4 ')).body.warning).toBeNull();
    const w = await week();
    expect(w.lessons).toMatchObject([{ day: 1, starts_at: '07:30', ends_at: '08:20', subject: 'Mathématiques', teacher: 'Joseph Kalala', room: 'Salle 4' }]);
    expect((await week(s.otherClassId)).busy).toEqual([{ teacher_id: s.teacher.userId, day: 1, starts_at: '07:30', ends_at: '08:20', class_name: '4e secondaire' }]);
  });
  it('refuse deux cours en même temps dans une classe', async () => {
    const [first] = await slots('secondaire');
    const r = await put(s.classId, first!.id, 1, s.frenchCourse);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('4e secondaire aurait deux cours en même temps le lundi à 7h30.');
  });
  it('refuse un enseignant à deux endroits, même quand les heures des cycles ne coïncident pas', async () => {
    const r = await put(s.otherClassId, (await slots('primaire'))[0]!.id, 1, primaryMaths);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('Joseph Kalala aurait deux cours en même temps le lundi à 8h00 : 4e secondaire et 6e primaire.');
    expect((await put(s.otherClassId, (await slots('primaire'))[0]!.id, 2, primaryMaths, 'salle 4')).status).toBe(200);
  });
  it('refuse une récréation, un autre cycle, le dimanche et le cours d’une autre classe', async () => {
    const list = await slots('secondaire');
    expect((await put(s.classId, list[2]!.id, 3, s.mathsCourse)).status).toBe(404);
    expect((await put(s.classId, (await slots('primaire'))[0]!.id, 3, s.mathsCourse)).status).toBe(404);
    expect((await put(s.classId, list[0]!.id, 7, s.mathsCourse)).status).toBe(400);
    expect((await put(s.classId, list[0]!.id, 3, primaryMaths)).status).toBe(404);
  });
  it('signale une salle partagée sans bloquer', async () => {
    const r = await put(s.classId, (await slots('secondaire'))[1]!.id, 2, s.frenchCourse, 'SALLE 4');
    expect(r.status).toBe(200);
    expect(r.body.warning).toBe('Attention : 6e primaire utilise cette salle à la même heure.');
  });
  it('ne garde qu’un seul de deux placements simultanés', async () => {
    const last = (await slots('secondaire'))[3]!;
    const results = await Promise.all([put(s.classId, last.id, 5, s.mathsCourse), put(s.classId, last.id, 5, s.frenchCourse), put(s.classId, last.id, 5, s.mathsCourse)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await week()).lessons.filter((l: Lesson) => l.day === 5)).toHaveLength(1);
  });
  it('remplace le cours ou la salle, puis retire le cours', async () => {
    const lesson = (await week()).lessons.find((l: Lesson) => l.day === 5);
    await s.admin.ok('patch', `/lessons/${lesson.id}`, { courseId: s.frenchCourse, room: '' });
    expect((await week()).lessons.find((l: Lesson) => l.id === lesson.id)).toMatchObject({ subject: 'Français', teacher: 'Béatrice Nsimba', room: null });
    await s.admin.ok('del', `/lessons/${lesson.id}`);
    expect((await s.admin.del(`/lessons/${lesson.id}`)).status).toBe(404);
  });
});

describe('Changements en cascade', () => {
  it('déplace les cours avec leur heure', async () => {
    const list = await slots('secondaire');
    await s.admin.ok('put', '/timetable/slots', { cycle: 'secondaire', slots: same(list).map((x) => ({ ...x, startsAt: x.startsAt.replace(/:(\d)0/, ':$15'), endsAt: x.endsAt.replace(/:(\d)0/, ':$15') })) });
    expect((await week()).lessons.map((l: Lesson) => `${l.day} ${l.starts_at}`)).toEqual(['1 07:35', '2 08:25']);
    await s.admin.ok('put', '/timetable/slots', { cycle: 'secondaire', slots: same(list) });
  });
  it('refuse de supprimer une heure occupée, ou d’en faire une récréation', async () => {
    const list = await slots('secondaire');
    expect((await save('secondaire', same(list).slice(1))).body.message).toBe("Des cours sont placés à 7h30. Retirez-les d'abord des emplois du temps.");
    expect((await save('secondaire', same(list).map((x, i) => (i ? x : { ...x, kind: 'pause' })))).status).toBe(409);
    expect(await slots('secondaire')).toEqual(list);
  });
  it('refuse des heures qui mettraient un enseignant à deux endroits, et ne change rien', async () => {
    const before = await slots('primaire');
    await s.admin.ok('post', `/classes/${s.otherClassId}/lessons`, { slotId: before[1]!.id, day: 1, courseId: primaryMaths });
    const r = await save('primaire', [{ ...same(before)[0]!, startsAt: '06:30', endsAt: '07:00' }, { ...same(before)[1]!, startsAt: '08:00', endsAt: '08:45' }]);
    expect(r.status).toBe(409);
    expect(r.body.message).toContain('Joseph Kalala aurait deux cours en même temps le lundi à 8h00');
    expect((await slots('primaire')).map((x) => x.starts_at)).toEqual(['08:00', '10:20']);
  });
  it('suit le changement d’enseignant, ou le refuse s’il est déjà pris', async () => {
    const change = (teacherId: string | null) => s.admin.patch(`/courses/${primaryMaths}`, { teacherId });
    const taught = async () => [...new Set((await week(s.otherClassId)).lessons.map((l: Lesson) => l.teacher))];
    expect((await change(s.otherTeacher.userId)).body.message).toContain('Béatrice Nsimba aurait deux cours en même temps le mardi à 8h20');
    expect(await taught()).toEqual(['Joseph Kalala']);
    expect((await change(null)).status).toBe(200);
    expect(await taught()).toEqual([null]);
    expect((await change(s.teacher.userId)).status).toBe(200);
    expect(await taught()).toEqual(['Joseph Kalala']);
  });
  it('protège un cours placé contre la suppression', async () => {
    expect((await s.admin.del(`/courses/${s.mathsCourse}`)).body.message).toContain("placé dans l'emploi du temps");
  });
});

describe('Publication', () => {
  it('cache un brouillon à tous, sauf à la direction', async () => {
    for (const w of [await week(s.classId, s.teacher), await s.parent.ok('get', `/students/${s.sarah}/timetable`), await s.pupil.ok('get', `/students/${s.sarah}/timetable`)]) {
      expect(w).toMatchObject({ published_at: null, slots: [], lessons: [] });
      expect(w).not.toHaveProperty('busy');
    }
    expect((await s.teacher.ok('get', '/timetable/mine')).lessons).toEqual([]);
  });
  it('publie et prévient les familles, l’élève et les enseignants de la classe', async () => {
    expect(await publish()).toEqual({ notified: true });
    expect((await s.pupil.ok('get', `/students/${s.sarah}/timetable`)).lessons).toHaveLength(2);
    expect((await s.teacher.ok('get', '/timetable/mine')).lessons.map((l: Lesson) => l.class_name)).toEqual(['4e secondaire']);
    expect(await notices(s.parent)).toMatchObject([{ title: 'Emploi du temps disponible', link: `/enfant/${s.sarah}/horaire` }]);
    for (const c of [s.otherParent, s.pupil, s.teacher, s.otherTeacher]) expect(await notices(c)).toHaveLength(1);
  });
  it('n’annonce un changement que sur demande, et jamais deux fois', async () => {
    expect(await publish()).toEqual({ notified: false });
    await s.admin.ok('post', `/classes/${s.classId}/lessons`, { slotId: (await slots('secondaire'))[0]!.id, day: 6, courseId: s.frenchCourse });
    expect((await week()).changed_at).not.toBeNull();
    expect(await week(s.classId, s.teacher)).not.toHaveProperty('changed_at');
    expect(await notices(s.parent)).toHaveLength(1);
    expect(await publish()).toEqual({ notified: true });
    expect((await notices(s.parent)).map((n: { title: string }) => n.title)).toContain('Emploi du temps modifié');
    expect((await week()).changed_at).toBeNull();
  });
  it('retire la publication, et refuse de publier une semaine vide', async () => {
    await publish(false);
    expect((await s.parent.ok('get', `/students/${s.sarah}/timetable`)).lessons).toEqual([]);
    await publish();
    const empty = (await s.admin.ok('post', '/classes', { name: '1re primaire', cycle: 'primaire' })).id;
    expect((await s.admin.post(`/classes/${empty}/timetable/publish`, { published: true })).status).toBe(409);
  });
  it('résume l’état de chaque classe pour la direction', async () => {
    const { classes } = await s.admin.ok('get', '/timetable');
    expect(classes.find((c: { id: string }) => c.id === s.classId)).toMatchObject({ lessons: 3, courses: 2, unplaced: 0 });
    expect(classes.find((c: { name: string }) => c.name === '1re primaire')).toMatchObject({ lessons: 0, courses: 0, published_at: null });
  });
});

describe('Accès et années', () => {
  it('un parent ne voit que ses enfants, un enseignant que ses classes', async () => {
    expect((await s.otherParent.get(`/students/${s.sarah}/timetable`)).status).toBe(404);
    expect((await s.pupil.get(`/students/${s.david}/timetable`)).status).toBe(404);
    expect((await s.otherTeacher.get(`/classes/${s.otherClassId}/timetable`)).status).toBe(404);
  });
  it('reprend heures et cours dans la nouvelle année, en brouillon, sans gêner l’ancienne', async () => {
    await s.admin.ok('post', '/years', { label: '2027-2028', startsOn: dayOffset(200), endsOn: dayOffset(500), copyClasses: true });
    const { classes } = await s.admin.ok('get', '/timetable');
    const copy = classes.find((c: { name: string }) => c.name === '4e secondaire');
    expect(copy).toMatchObject({ lessons: 3, published_at: null });
    expect(copy.id).not.toBe(s.classId);
    const w = await week(copy.id);
    expect(w.lessons.map((l: Lesson) => `${l.day} ${l.starts_at} ${l.subject}`)).toEqual((await week()).lessons.map((l: Lesson) => `${l.day} ${l.starts_at} ${l.subject}`));
    expect((await s.teacher.ok('get', '/timetable/mine')).lessons).toEqual([]);
  });
});
