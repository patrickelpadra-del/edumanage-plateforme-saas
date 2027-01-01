import { describe, expect, it } from 'vitest';
import { parseCsv, parseStudentsCsv } from '../src/modules/csv.js';
import { buildSchool, dayOffset } from './fixture.js';
import { createWorld, nextPhone, PASSWORD } from './world.js';

const world = await createWorld();
const s = await buildSchool(world, 'horizon');

describe('Organisation', () => {
  it('découpe l’année selon le système congolais', async () => {
    const secondary = (await s.admin.ok('get', `/classes/${s.classId}`)).periods.map((p: { label: string }) => p.label);
    expect(secondary).toEqual(['1re période', '2e période', 'Examen 1er semestre', '3e période', '4e période', 'Examen 2e semestre']);
    const primary = (await s.admin.ok('get', `/classes/${s.otherClassId}`)).periods.map((p: { label: string }) => p.label);
    expect(primary).toHaveLength(9);
    expect(primary[8]).toBe('Examen 3e trimestre');
  });
  it('refuse les doublons et un titulaire qui n’est pas enseignant', async () => {
    expect((await s.admin.post('/classes', { name: '4e secondaire', cycle: 'secondaire' })).body.message).toMatch(/porte déjà ce nom/);
    expect((await s.admin.post('/classes', { name: '5e', cycle: 'secondaire', headTeacherId: s.parent.userId })).status).toBe(400);
    expect((await s.admin.post('/subjects', { name: 'Français' })).status).toBe(409);
  });
  it('refuse les champs inconnus', async () => {
    expect((await s.admin.patch('/school', { status: 'active', plan: 'gratuit' })).status).toBe(400);
  });
});

describe('Élèves', () => {
  it('attribue un matricule et recherche sans accents', async () => {
    const found = await s.admin.ok('get', '/students?q=grace%20kab');
    expect(found.items).toHaveLength(1);
    expect(found.items[0]).toMatchObject({ name: 'Grâce Kabeya', matricule: 'ELV-0003', class_name: '6e primaire', balance: { CDF: 0, USD: 0 }, average: null });
    expect((await s.admin.ok('get', '/students?q=%25')).total).toBe(0);
  });
  it('conserve un nom contenant du HTML comme simple texte', async () => {
    const { id } = await s.admin.ok('post', '/students', { firstName: '<img src=x onerror=alert(1)>', lastName: "O'Brien" });
    expect((await s.admin.ok('get', `/students/${id}`)).first_name).toBe('<img src=x onerror=alert(1)>');
  });
  it('garde l’historique lors d’un changement de classe', async () => {
    const { id } = await s.admin.ok('post', '/students', { firstName: 'Nathan', lastName: 'Kanku', classId: s.classId });
    await s.admin.ok('post', `/students/${id}/enroll`, { classId: s.otherClassId });
    const student = await s.admin.ok('get', `/students/${id}`);
    expect(student.class_name).toBe('6e primaire');
    expect(student.history.map((h: { status: string }) => h.status).sort()).toEqual(['active', 'transferred']);
  });
  it('anonymise seulement un dossier archivé, en gardant la comptabilité', async () => {
    const { id, matricule } = await s.admin.ok('post', '/students', { firstName: 'Esther', lastName: 'Banza', address: 'Av. Test', classId: s.classId });
    expect((await s.admin.post(`/students/${id}/anonymize`, { confirmMatricule: matricule })).status).toBe(409);
    await s.admin.ok('post', `/students/${id}/archive`, { archived: true });
    expect((await s.admin.post(`/students/${id}/anonymize`, { confirmMatricule: 'autre' })).status).toBe(400);
    await s.admin.ok('post', `/students/${id}/anonymize`, { confirmMatricule: matricule });
    const { rows } = await world.owner.query('SELECT * FROM students WHERE id = $1', [id]);
    expect(JSON.stringify(rows[0])).not.toMatch(/Banza|Esther|Av\. Test/);
  });
});

describe('Familles', () => {
  it('exige la confirmation du contrôle d’identité', async () => {
    const res = await s.admin.post(`/students/${s.sarah}/guardians`, { fullName: 'Inconnu', phone: nextPhone(), relationship: 'pere' });
    expect(res.status).toBe(400);
  });
  it('traite une demande de rattachement sans révéler si l’élève existe', async () => {
    const parent = await s.user('parent', 'Papa Mbuyi');
    const real = await parent.ok('post', '/guardians/request', { matricule: 'elv-0002', birthDate: '2010-05-14', relationship: 'pere' });
    const fake = await parent.ok('post', '/guardians/request', { matricule: 'ELV-9999', birthDate: '2010-05-14', relationship: 'pere' });
    expect(real).toEqual(fake);
    expect((await parent.get(`/students/${s.david}/grades`)).status).toBe(404);
    const pending = await s.admin.ok('get', '/guardians/pending');
    expect(pending).toHaveLength(1);
    await s.admin.ok('patch', `/guardians/${pending[0].id}`, { status: 'verified' });
    expect((await parent.ok('get', '/family')).children.map((c: { id: string }) => c.id)).toEqual([s.david]);
    expect((await parent.ok('get', '/notifications')).items[0].title).toBe('Rattachement confirmé');
  });
});

describe('Comptes', () => {
  it('crée un enseignant avec un lien d’activation, sans mot de passe connu de la direction', async () => {
    const res = await s.admin.ok('post', '/users', { fullName: 'Alain Ilunga', phone: '0899 111 222', roles: ['teacher', 'parent'], speciality: 'Physique' });
    expect(res.link).toMatch(/^http:\/\/localhost:5173\/activation#[\w-]{43}$/);
    const c = world.anonymous();
    await c.ok('post', '/auth/activation', { token: res.link.split('#')[1], password: PASSWORD, acceptTerms: true });
    expect((await c.ok('get', '/auth/me')).user.roles).toEqual(['teacher', 'parent']);
    expect((await s.admin.post('/users', { fullName: 'Doublon', phone: '+243899111222', roles: ['parent'] })).body.message).toMatch(/déjà utilisé/);
  });
  it('invalide l’ancien lien quand un nouveau est créé', async () => {
    const { id, link } = await s.admin.ok('post', '/users', { fullName: 'Rosine Kasongo', email: 'Rosine@Exemple.cd', roles: ['parent'] });
    await s.admin.ok('post', `/users/${id}/access-link`);
    expect((await world.anonymous().post('/auth/activation/check', { token: link.split('#')[1] })).status).toBe(400);
  });
  it('ferme les sessions d’un compte désactivé et protège l’accès de la direction', async () => {
    const t = await s.user('teacher', 'Ex Enseignant');
    await s.admin.ok('patch', `/users/${t.userId}`, { disabled: true });
    expect((await t.get('/auth/me')).status).toBe(401);
    expect((await s.admin.patch(`/users/${s.admin.userId}`, { disabled: true })).status).toBe(409);
    expect((await s.admin.patch(`/users/${s.admin.userId}`, { roles: ['teacher'] })).status).toBe(409);
  });
});

describe('Import CSV', () => {
  const classes = [{ id: 'c1', name: '4e secondaire' }];
  it('lit guillemets, séparateurs, retours à la ligne et BOM', () => {
    expect(parseCsv('\uFEFFnom;prenom\n"Ka;be""ya";Sarah\r\n\n"a\nb";c').map((r) => [r.line, r.cells])).toEqual([[1, ['nom', 'prenom']], [2, ['Ka;be"ya', 'Sarah']], [4, ['a\nb', 'c']]]);
    expect(parseCsv('nom,prenom\nA,B')[1]!.cells).toEqual(['A', 'B']);
  });
  it('signale chaque erreur avec sa ligne', () => {
    const { rows, errors } = parseStudentsCsv(`Nom;Postnom;Prénom;Sexe;Date_naissance;Classe;Parent_nom;Parent_telephone
Kabeya;Mukendi;Sarah;F;14/05/2010;4E Secondaire;Mme Kabeya;0812345678
;;Paul;X;31/02/2010;9e;;12`, classes, '2026-12-30');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ birthDate: '2010-05-14', parentPhone: '+243812345678', classId: 'c1' });
    expect(errors.every((e) => e.line === 3)).toBe(true);
    expect(errors.length).toBeGreaterThanOrEqual(5);
  });
  it('n’importe rien en simulation ou en cas d’erreur, tout sinon, sans doublon', async () => {
    const phone = nextPhone().replace('+243', '0');
    const csv = `nom;prenom;date_naissance;classe;parent_nom;parent_telephone;parent_lien\nTshimanga;Junior;01/02/2011;4e secondaire;Maman Tshimanga;${phone};mère\nTshimanga;Divine;03/04/2013;6e primaire;Maman Tshimanga;${phone};mère`;
    const count = async () => (await s.admin.ok('get', '/students')).total;
    const before = await count();
    expect(await s.admin.ok('post', '/students/import', { csv, dryRun: true })).toMatchObject({ imported: 0, valid: 2, errors: [] });
    expect((await s.admin.ok('post', '/students/import', { csv: `${csv}\nX;Y;;Classe fantôme;;;`, dryRun: false })).imported).toBe(0);
    expect(await count()).toBe(before);
    expect((await s.admin.ok('post', '/students/import', { csv, dryRun: false })).imported).toBe(2);
    expect(await count()).toBe(before + 2);
    expect((await s.admin.ok('post', '/students/import', { csv, dryRun: false })).errors).toHaveLength(2);
    // Un seul compte parent pour les deux enfants, en attente de vérification.
    const parents = await s.admin.ok('get', '/users?role=parent&q=tshimanga');
    expect(parents.total).toBe(1);
    expect((await s.admin.ok('get', '/guardians/pending')).filter((g: { parent: string }) => g.parent === 'Maman Tshimanga')).toHaveLength(2);
  });
});

it('journalise les opérations sensibles sans secret', async () => {
  const log = await s.admin.ok('get', '/audit');
  expect(log.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['eleve.import', 'compte.creation']));
  expect(JSON.stringify(log)).not.toMatch(/activation#|password|motdepasse/i);
});

it('reprend les classes et les cours dans une nouvelle année', async () => {
  await s.admin.ok('post', '/years', { label: '2027-2028', startsOn: dayOffset(181), endsOn: dayOffset(480), copyClasses: true });
  const classes = await s.admin.ok('get', '/classes');
  expect(classes.map((c: { name: string; students: number; subjects: number }) => [c.name, c.students, c.subjects])).toEqual([['6e primaire', 0, 0], ['4e secondaire', 0, 2]]);
});
