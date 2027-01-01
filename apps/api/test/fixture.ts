import type { Client, World } from './world.js';
import { nextPhone } from './world.js';

export const dayOffset = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kinshasa' }).format(new Date(Date.now() + days * 86_400_000));

/** École complète : une classe du secondaire, deux cours, trois élèves, un parent de deux enfants. */
export async function buildSchool(world: World, code: string) {
  const school = await world.school(code);
  const { admin } = school;
  await admin.ok('post', '/years', { label: '2026-2027', startsOn: dayOffset(-120), endsOn: dayOffset(180) });
  const teacher = await school.user('teacher', 'Joseph Kalala');
  const otherTeacher = await school.user('teacher', 'Béatrice Nsimba');
  const parent = await school.user('parent', 'Madame Kabeya');
  const otherParent = await school.user('parent', 'Monsieur Mbuyi');
  const classId: string = (await admin.ok('post', '/classes', { name: '4e secondaire', cycle: 'secondaire', headTeacherId: teacher.userId })).id;
  const otherClassId: string = (await admin.ok('post', '/classes', { name: '6e primaire', cycle: 'primaire' })).id;
  const maths: string = (await admin.ok('post', '/subjects', { name: 'Mathématiques' })).id;
  const french: string = (await admin.ok('post', '/subjects', { name: 'Français' })).id;
  const mathsCourse: string = (await admin.ok('post', `/classes/${classId}/courses`, { subjectId: maths, teacherId: teacher.userId, maxPoints: 40 })).id;
  const frenchCourse: string = (await admin.ok('post', `/classes/${classId}/courses`, { subjectId: french, teacherId: otherTeacher.userId, maxPoints: 20 })).id;
  const student = async (firstName: string, lastName: string, cls = classId) =>
    (await admin.ok('post', '/students', { firstName, lastName, birthDate: '2010-05-14', classId: cls })).id as string;
  const sarah = await student('Sarah', 'Kabeya');
  const david = await student('David', 'Mbuyi');
  const grace = await student('Grâce', 'Kabeya', otherClassId);
  const phoneOf = async (c: Client) => (await world.owner.query('SELECT phone FROM users WHERE id = $1', [c.userId])).rows[0].phone as string;
  const link = (studentId: string, phone: string, fullName: string) => admin.ok('post', `/students/${studentId}/guardians`, { fullName, phone, relationship: 'mere', identityChecked: true });
  await link(sarah, await phoneOf(parent), 'Madame Kabeya');
  await link(grace, await phoneOf(parent), 'Madame Kabeya');
  await link(david, await phoneOf(otherParent), 'Monsieur Mbuyi');
  const periods: Array<{ id: string; label: string; term_no: number }> = (await admin.ok('get', `/classes/${classId}`)).periods;
  const { link: activation, identifier } = await admin.ok('post', `/students/${sarah}/account`);
  const pupil = world.anonymous();
  await pupil.ok('post', '/auth/activation', { token: activation.split('#')[1], password: 'Papillon-Jaune-7', acceptTerms: true });
  return { ...school, teacher, otherTeacher, parent, otherParent, pupil, pupilIdentifier: identifier as string, classId, otherClassId, maths, mathsCourse, frenchCourse, sarah, david, grace, periods, phoneOf, nextPhone };
}
export type BuiltSchool = Awaited<ReturnType<typeof buildSchool>>;
