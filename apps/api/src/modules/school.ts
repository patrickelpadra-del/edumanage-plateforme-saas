import { z } from 'zod';
import type { Db } from '../core/db.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { audit, day, id, optionalText, patch, route, text, type App } from '../core/http.js';
import { normalizePhone } from '../core/security.js';
import { assertClassAccess, teacherClassFilter } from './access.js';
import { currentYear, studentName } from './sql.js';
import { copyTimetable, markChanged, withoutOverlap } from './timetable.js';

const CYCLES = ['maternelle', 'primaire', 'secondaire'] as const;
const STAFF = ['admin', 'teacher'] as const;
const ADMIN = ['admin'] as const;

/** Découpage usuel en RDC : semestres au secondaire, trimestres au primaire. L'examen compte double. */
export async function createPeriods(db: Db, yearId: string): Promise<void> {
  const ordinal = (n: number, feminine = false) => (n === 1 ? (feminine ? '1re' : '1er') : `${n}e`);
  for (const cycle of CYCLES) {
    const terms = cycle === 'secondaire' ? 2 : 3;
    const unit = cycle === 'secondaire' ? 'semestre' : 'trimestre';
    let position = 0;
    let period = 0;
    for (let term = 1; term <= terms; term++) {
      const termLabel = `${ordinal(term)} ${unit}`;
      const rows: Array<[string, string, number]> =
        cycle === 'maternelle'
          ? [[termLabel, 'periode', 1]]
          : [[`${ordinal(++period, true)} période`, 'periode', 1], [`${ordinal(++period, true)} période`, 'periode', 1], [`Examen ${termLabel}`, 'examen', 2]];
      for (const [label, kind, weight] of rows) {
        await db.run(
          'INSERT INTO grading_periods (school_id, academic_year_id, cycle, term_no, term_label, label, kind, weight, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [db.schoolId, yearId, cycle, term, termLabel, label, kind, weight, ++position]);
      }
    }
  }
}

export async function assertHasRole(db: Db, userId: string | null | undefined, role: string, message: string): Promise<void> {
  if (userId && !(await db.maybe('SELECT 1 FROM user_roles WHERE user_id = $1 AND role = $2', [userId, role]))) throw badRequest(message);
}

export function schoolModule(app: App): void {
  route(app, 'PATCH', '/school', {
    roles: ADMIN,
    body: { name: text(2, 120).optional(), city: text(2, 60).optional(), address: optionalText(200), phone: optionalText(20), email: z.email().nullish(), timezone: z.enum(['Africa/Kinshasa', 'Africa/Lubumbashi']).optional() },
  }, async ({ db, auth, body }) => {
    const phone = body.phone ? normalizePhone(body.phone) : body.phone;
    if (body.phone && !phone) throw badRequest('Numéro de téléphone invalide.');
    await patch(db, 'schools', 'id', auth.schoolId, { ...body, phone });
    await audit(db, auth, 'etablissement.modification', undefined, { champs: Object.keys(body) });
  });

  // Années scolaires ---------------------------------------------------------
  route(app, 'GET', '/years', { roles: STAFF }, ({ db }) => db.all('SELECT id, label, starts_on, ends_on, is_current FROM academic_years ORDER BY starts_on DESC'));

  route(app, 'POST', '/years', { roles: ADMIN, body: { label: text(4, 20), startsOn: day, endsOn: day, copyClasses: z.boolean().default(false) } }, async ({ db, auth, body }) => {
    if (body.endsOn <= body.startsOn) throw badRequest('La fin de l’année doit être postérieure au début.');
    const previous = await db.maybe('SELECT id FROM academic_years WHERE is_current');
    await db.run('UPDATE academic_years SET is_current = false WHERE is_current');
    const year = await db.one('INSERT INTO academic_years (school_id, label, starts_on, ends_on, is_current) VALUES ($1,$2,$3,$4,true) RETURNING id', [auth.schoolId, body.label, body.startsOn, body.endsOn]);
    await createPeriods(db, year.id);
    if (body.copyClasses && previous) {
      await db.run(
        `INSERT INTO classes (school_id, academic_year_id, name, option_name, cycle, capacity, head_teacher_id)
         SELECT school_id, $1, name, option_name, cycle, capacity, head_teacher_id FROM classes WHERE academic_year_id = $2`, [year.id, previous.id]);
      await db.run(
        `INSERT INTO class_subjects (school_id, class_id, subject_id, teacher_id, max_points)
         SELECT cs.school_id, n.id, cs.subject_id, cs.teacher_id, cs.max_points FROM class_subjects cs
         JOIN classes o ON o.id = cs.class_id AND o.academic_year_id = $2 JOIN classes n ON n.name = o.name AND n.academic_year_id = $1`, [year.id, previous.id]);
      await copyTimetable(db, previous.id, year.id);
    }
    await audit(db, auth, 'annee.creation', { type: 'academic_year', id: year.id }, { libelle: body.label });
    return year;
  });

  route(app, 'POST', '/years/:id/activate', { roles: ADMIN, params: { id } }, async ({ db, auth, params }) => {
    await db.run('UPDATE academic_years SET is_current = false WHERE is_current');
    if (!(await db.run('UPDATE academic_years SET is_current = true WHERE id = $1', [params.id]))) throw notFound('Année introuvable.');
    await audit(db, auth, 'annee.activation', { type: 'academic_year', id: params.id });
  });

  // Matières -----------------------------------------------------------------
  route(app, 'GET', '/subjects', { roles: STAFF }, ({ db }) => db.all('SELECT id, name FROM subjects ORDER BY name'));
  route(app, 'POST', '/subjects', { roles: ADMIN, body: { name: text(2, 80) } }, ({ db, auth, body }) =>
    db.one('INSERT INTO subjects (school_id, name) VALUES ($1,$2) RETURNING id, name', [auth.schoolId, body.name]));

  // Classes ------------------------------------------------------------------
  route(app, 'GET', '/classes', { roles: STAFF }, async ({ db, auth }) => {
    const mine = auth.role === 'teacher';
    return db.all(
      `SELECT c.id, c.name, c.option_name, c.cycle, c.capacity, c.head_teacher_id, h.full_name AS head_teacher,
              (SELECT count(*) FROM enrollments e WHERE e.class_id = c.id AND e.status = 'active') AS students,
              (SELECT count(*) FROM class_subjects cs WHERE cs.class_id = c.id) AS subjects
       FROM classes c JOIN academic_years y ON y.id = c.academic_year_id AND y.is_current LEFT JOIN users h ON h.id = c.head_teacher_id
       ${mine ? `WHERE ${teacherClassFilter('c', '$1')}` : ''} ORDER BY c.cycle, c.name`, mine ? [auth.userId] : []);
  });

  const classFields = { name: text(1, 60), optionName: optionalText(60), cycle: z.enum(CYCLES), capacity: z.number().int().min(1).max(300).nullish(), headTeacherId: id.nullish() };

  route(app, 'POST', '/classes', { roles: ADMIN, body: classFields }, async ({ db, auth, body }) => {
    const year = await currentYear(db);
    await assertHasRole(db, body.headTeacherId, 'teacher', "Le titulaire doit être un enseignant de l'établissement.");
    const row = await db.one('INSERT INTO classes (school_id, academic_year_id, name, option_name, cycle, capacity, head_teacher_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [auth.schoolId, year.id, body.name, body.optionName ?? null, body.cycle, body.capacity ?? null, body.headTeacherId ?? null]);
    await audit(db, auth, 'classe.creation', { type: 'class', id: row.id }, { nom: body.name });
    return row;
  });

  route(app, 'PATCH', '/classes/:id', { roles: ADMIN, params: { id }, body: { name: classFields.name.optional(), optionName: classFields.optionName, capacity: classFields.capacity, headTeacherId: classFields.headTeacherId } }, async ({ db, auth, params, body }) => {
    await assertHasRole(db, body.headTeacherId, 'teacher', "Le titulaire doit être un enseignant de l'établissement.");
    if (!(await patch(db, 'classes', 'id', params.id, { name: body.name, option_name: body.optionName, capacity: body.capacity, head_teacher_id: body.headTeacherId }))) throw notFound('Classe introuvable.');
    await audit(db, auth, 'classe.modification', { type: 'class', id: params.id }, { champs: Object.keys(body) });
  });

  route(app, 'GET', '/classes/:id', { roles: STAFF, params: { id } }, async ({ db, auth, params }) => {
    const c = await assertClassAccess(db, auth, params.id);
    return {
      ...(await db.one('SELECT c.id, c.name, c.option_name, c.cycle, c.capacity, c.head_teacher_id, h.full_name AS head_teacher FROM classes c LEFT JOIN users h ON h.id = c.head_teacher_id WHERE c.id = $1', [c.id])),
      students: await db.all(
        `SELECT s.id, s.matricule, ${studentName('s')} AS name FROM enrollments e JOIN students s ON s.id = e.student_id
         WHERE e.class_id = $1 AND e.status = 'active' ORDER BY s.last_name, s.middle_name, s.first_name`, [c.id]),
      courses: await db.all(
        `SELECT cs.id, cs.subject_id, sb.name AS subject, cs.max_points, cs.teacher_id, t.full_name AS teacher
         FROM class_subjects cs JOIN subjects sb ON sb.id = cs.subject_id LEFT JOIN users t ON t.id = cs.teacher_id WHERE cs.class_id = $1 ORDER BY sb.name`, [c.id]),
      periods: await db.all('SELECT id, term_no, term_label, label, kind FROM grading_periods WHERE academic_year_id = $1 AND cycle = $2 ORDER BY position', [c.academic_year_id, c.cycle]),
      publications: await db.all('SELECT term_no, published_at FROM report_publications WHERE class_id = $1', [c.id]),
    };
  });

  route(app, 'POST', '/classes/:id/courses', { roles: ADMIN, params: { id }, body: { subjectId: id, teacherId: id.nullish(), maxPoints: z.number().int().min(5).max(500).default(20) } }, async ({ db, auth, params, body }) => {
    await assertHasRole(db, body.teacherId, 'teacher', "Choisissez un enseignant de l'établissement.");
    return db.one('INSERT INTO class_subjects (school_id, class_id, subject_id, teacher_id, max_points) VALUES ($1,$2,$3,$4,$5) RETURNING id', [auth.schoolId, params.id, body.subjectId, body.teacherId ?? null, body.maxPoints]);
  });

  route(app, 'PATCH', '/courses/:id', { roles: ADMIN, params: { id }, body: { teacherId: id.nullish(), maxPoints: z.number().int().min(5).max(500).optional() } }, async ({ db, auth, params, body }) => {
    await assertHasRole(db, body.teacherId, 'teacher', "Choisissez un enseignant de l'établissement.");
    const course = await db.maybe('SELECT cs.class_id, cs.teacher_id, c.academic_year_id FROM class_subjects cs JOIN classes c ON c.id = cs.class_id WHERE cs.id = $1 FOR UPDATE OF cs', [params.id]);
    if (!course) throw notFound('Cours introuvable.');
    const change = () => patch(db, 'class_subjects', 'id', params.id, { teacher_id: body.teacherId, max_points: body.maxPoints });
    if (body.teacherId === undefined || body.teacherId === course.teacher_id) await change();
    else await withoutOverlap(db, course.academic_year_id, async () => {
      await change();
      // Un cours sans enseignant n'est lié à personne : la clé étrangère ne peut pas propager son premier enseignant.
      if (await db.run('UPDATE lessons SET teacher_id = $2 WHERE class_subject_id = $1', [params.id, body.teacherId])) await markChanged(db, [course.class_id]);
    });
    await audit(db, auth, 'cours.modification', { type: 'class_subject', id: params.id }, { champs: Object.keys(body) });
  });

  route(app, 'DELETE', '/courses/:id', { roles: ADMIN, params: { id } }, async ({ db, auth, params }) => {
    if (await db.maybe('SELECT 1 FROM assessments WHERE class_subject_id = $1', [params.id])) throw conflict('Ce cours contient déjà des évaluations et ne peut pas être retiré.');
    if (await db.maybe('SELECT 1 FROM lessons WHERE class_subject_id = $1 LIMIT 1', [params.id])) throw conflict("Ce cours est placé dans l'emploi du temps. Retirez-le d'abord de la semaine.");
    if (!(await db.run('DELETE FROM class_subjects WHERE id = $1', [params.id]))) throw notFound('Cours introuvable.');
    await audit(db, auth, 'cours.suppression', { type: 'class_subject', id: params.id });
  });

  route(app, 'GET', '/audit', { roles: ADMIN, query: { before: z.coerce.number().int().optional() } }, ({ db, query }) =>
    db.all(`SELECT l.id, l.action, l.details, l.created_at, l.actor_role, u.full_name AS actor FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
            WHERE ($1::bigint IS NULL OR l.id < $1) ORDER BY l.id DESC LIMIT 50`, [query.before ?? null]));
}
