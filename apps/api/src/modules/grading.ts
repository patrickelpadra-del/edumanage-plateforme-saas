import { z } from 'zod';
import type { Db } from '../core/db.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { audit, day, EVERYONE, id, route, text, today, type App, type Auth } from '../core/http.js';
import { assertClassAccess, assertCourseAccess, assertStudentAccess } from './access.js';
import { notifyGuardians, notifyStudent } from './notify.js';
import { computeReports, type StudentReport } from './reportcard.js';
import { averageSql, studentName } from './sql.js';

const STAFF = ['admin', 'teacher'] as const;
const termNo = z.coerce.number().int().min(1).max(3);

const LOCKED = 'Le bulletin de cette période est publié : les notes sont verrouillées. La direction doit d’abord retirer la publication.';

async function loadAssessment(db: Db, auth: Auth, assessmentId: string, forUpdate = false) {
  const a = await db.maybe(
    `SELECT a.*, cs.class_id, sb.name AS subject, c.name AS class_name, p.label AS period_label,
            EXISTS (SELECT 1 FROM report_publications rp WHERE rp.class_id = cs.class_id AND rp.term_no = p.term_no) AS locked
     FROM assessments a JOIN class_subjects cs ON cs.id = a.class_subject_id JOIN subjects sb ON sb.id = cs.subject_id JOIN classes c ON c.id = cs.class_id JOIN grading_periods p ON p.id = a.period_id
     WHERE a.id = $1 ${forUpdate ? 'FOR UPDATE OF a' : ''}`, [assessmentId]);
  if (!a) throw notFound('Évaluation introuvable.');
  await assertCourseAccess(db, auth, a.class_subject_id);
  return a;
}

/** Résultats calculés en direct pour une classe et un semestre ou trimestre. */
export async function classResults(db: Db, classId: string, term: number) {
  const c = await db.one('SELECT c.*, y.label AS year_label, h.full_name AS head_teacher FROM classes c JOIN academic_years y ON y.id = c.academic_year_id LEFT JOIN users h ON h.id = c.head_teacher_id WHERE c.id = $1', [classId]);
  const periods = await db.all('SELECT id, label, kind, weight, term_label FROM grading_periods WHERE academic_year_id = $1 AND cycle = $2 AND term_no = $3 ORDER BY position', [c.academic_year_id, c.cycle, term]);
  if (!periods.length) throw notFound('Cette période n’existe pas pour cette classe.');
  const courses = await db.all('SELECT cs.id, sb.name AS subject, cs.max_points AS "maxPoints" FROM class_subjects cs JOIN subjects sb ON sb.id = cs.subject_id WHERE cs.class_id = $1 ORDER BY cs.max_points DESC, sb.name', [classId]);
  const students = await db.all<{ id: string; name: string; matricule: string }>(
    `SELECT s.id, s.matricule, ${studentName('s')} AS name FROM enrollments e JOIN students s ON s.id = e.student_id WHERE e.class_id = $1 AND e.status = 'active' ORDER BY s.last_name, s.middle_name, s.first_name`, [classId]);
  const scores = await db.all(
    `SELECT g.student_id AS "studentId", a.class_subject_id AS "courseId", a.period_id AS "periodId", g.score, a.max_score AS max
     FROM grades g JOIN assessments a ON a.id = g.assessment_id JOIN class_subjects cs ON cs.id = a.class_subject_id
     WHERE cs.class_id = $1 AND a.period_id = ANY($2::uuid[]) AND g.score IS NOT NULL`, [classId, periods.map((p) => p.id)]);
  const reports = computeReports(students.map((s) => s.id), courses as never, periods as never, scores as never);
  return { class: c, term, termLabel: periods[0]!.term_label as string, periods, students, reports };
}

export function gradingModule(app: App): void {
  route(app, 'GET', '/courses', { roles: STAFF }, ({ db, auth }) =>
    db.all(
      `SELECT cs.id, c.id AS class_id, c.name AS class_name, c.cycle, sb.name AS subject, t.full_name AS teacher, cs.max_points,
              (SELECT count(*) FROM assessments a WHERE a.class_subject_id = cs.id) AS assessments,
              (SELECT count(*) FROM assessments a WHERE a.class_subject_id = cs.id AND a.published_at IS NULL) AS drafts
       FROM class_subjects cs JOIN classes c ON c.id = cs.class_id JOIN academic_years y ON y.id = c.academic_year_id AND y.is_current JOIN subjects sb ON sb.id = cs.subject_id LEFT JOIN users t ON t.id = cs.teacher_id
       WHERE $1::uuid IS NULL OR cs.teacher_id = $1 ORDER BY c.cycle, c.name, sb.name`, [auth.role === 'teacher' ? auth.userId : null]));

  route(app, 'GET', '/courses/:id', { roles: STAFF, params: { id } }, async ({ db, auth, params }) => {
    const course = await assertCourseAccess(db, auth, params.id);
    const c = await db.one('SELECT c.name, c.cycle, c.academic_year_id, sb.name AS subject FROM class_subjects cs JOIN classes c ON c.id = cs.class_id JOIN subjects sb ON sb.id = cs.subject_id WHERE cs.id = $1', [course.id]);
    return {
      id: course.id, classId: course.class_id, className: c.name, subject: c.subject, maxPoints: course.max_points,
      periods: await db.all(
        `SELECT p.id, p.label, p.term_no, p.term_label, p.kind, EXISTS (SELECT 1 FROM report_publications rp WHERE rp.class_id = $3 AND rp.term_no = p.term_no) AS locked
         FROM grading_periods p WHERE p.academic_year_id = $1 AND p.cycle = $2 ORDER BY p.position`, [c.academic_year_id, c.cycle, course.class_id]),
      assessments: await db.all(
        `SELECT a.id, a.title, a.period_id, a.max_score, a.given_on, a.published_at, count(g.score) AS graded, round(avg(g.score) / a.max_score * 20, 1) AS average
         FROM assessments a LEFT JOIN grades g ON g.assessment_id = a.id WHERE a.class_subject_id = $1 GROUP BY a.id ORDER BY a.given_on DESC, a.created_at DESC`, [course.id]),
    };
  });

  route(app, 'POST', '/courses/:id/assessments', { roles: STAFF, params: { id }, body: { periodId: id, title: text(2, 100), maxScore: z.number().positive().max(500), givenOn: day } }, async ({ db, auth, params, body }) => {
    const course = await assertCourseAccess(db, auth, params.id);
    const period = await db.maybe(
      `SELECT p.id, y.starts_on, y.ends_on, EXISTS (SELECT 1 FROM report_publications rp WHERE rp.class_id = c.id AND rp.term_no = p.term_no) AS locked
       FROM grading_periods p JOIN classes c ON c.academic_year_id = p.academic_year_id AND c.cycle = p.cycle JOIN academic_years y ON y.id = p.academic_year_id WHERE p.id = $1 AND c.id = $2`, [body.periodId, course.class_id]);
    if (!period) throw badRequest('Cette période ne correspond pas à la classe.');
    if (period.locked) throw conflict(LOCKED, undefined, 'verrouille');
    if (body.givenOn < period.starts_on || body.givenOn > period.ends_on) throw badRequest("La date est en dehors de l'année scolaire.");
    return db.one('INSERT INTO assessments (school_id, class_subject_id, period_id, title, max_score, given_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [auth.schoolId, course.id, body.periodId, body.title, body.maxScore, body.givenOn, auth.userId]);
  });

  route(app, 'GET', '/assessments/:id', { roles: STAFF, params: { id } }, async ({ db, auth, params }) => {
    const a = await loadAssessment(db, auth, params.id);
    const students = await db.all(
      `SELECT s.id, s.matricule, ${studentName('s')} AS name, g.score, coalesce(g.is_absent, false) AS absent FROM enrollments e JOIN students s ON s.id = e.student_id
       LEFT JOIN grades g ON g.student_id = s.id AND g.assessment_id = $2 WHERE e.class_id = $1 AND e.status = 'active' ORDER BY s.last_name, s.middle_name, s.first_name`, [a.class_id, a.id]);
    return { id: a.id, courseId: a.class_subject_id, title: a.title, maxScore: a.max_score, givenOn: a.given_on, publishedAt: a.published_at, version: a.version, locked: a.locked, subject: a.subject, className: a.class_name, periodLabel: a.period_label, students };
  });

  route(app, 'PUT', '/assessments/:id/grades', {
    roles: STAFF, params: { id },
    body: { baseVersion: z.number().int().min(1), grades: z.array(z.object({ studentId: id, score: z.number().min(0).nullable(), absent: z.boolean().default(false) })).min(1).max(300) },
  }, async ({ db, auth, params, body }) => {
    const a = await loadAssessment(db, auth, params.id, true);
    if (a.locked) throw conflict(LOCKED, undefined, 'verrouille');
    if (a.version !== body.baseVersion) throw conflict('Ces notes ont été modifiées entre-temps. Rechargez la page avant de continuer.', undefined, 'conflit_version');
    const tooHigh = body.grades.find((g) => g.score !== null && g.score > a.max_score);
    if (tooHigh) throw badRequest(`Une note dépasse le maximum de ${a.max_score}.`, { studentId: tooHigh.studentId });
    if (body.grades.some((g) => g.absent && g.score !== null)) throw badRequest('Un élève absent ne peut pas avoir de note.');
    const roster = new Set((await db.all("SELECT student_id FROM enrollments WHERE class_id = $1 AND status = 'active'", [a.class_id])).map((r) => r.student_id));
    if (body.grades.some((g) => !roster.has(g.studentId))) throw badRequest("Un des élèves n'est pas inscrit dans cette classe.");
    const changed = await db.all(
      `INSERT INTO grades AS g (school_id, assessment_id, student_id, score, is_absent, updated_by)
       SELECT $1, $2, i.s, i.score, i.absent, $3 FROM unnest($4::uuid[], $5::numeric[], $6::bool[]) AS i(s, score, absent)
       ON CONFLICT (assessment_id, student_id) DO UPDATE SET score = excluded.score, is_absent = excluded.is_absent, updated_by = excluded.updated_by, updated_at = now()
       WHERE g.score IS DISTINCT FROM excluded.score OR g.is_absent <> excluded.is_absent RETURNING student_id`,
      [auth.schoolId, a.id, auth.userId, body.grades.map((g) => g.studentId), body.grades.map((g) => g.score), body.grades.map((g) => g.absent)]);
    const { version } = await db.one('UPDATE assessments SET version = version + 1 WHERE id = $1 RETURNING version', [a.id]);
    // Modifier une note déjà communiquée aux familles est une opération sensible.
    if (a.published_at && changed.length) await audit(db, auth, 'note.modification_apres_publication', { type: 'assessment', id: a.id }, { eleves: changed.map((r) => r.student_id) });
    return { version };
  });

  route(app, 'POST', '/assessments/:id/publish', { roles: STAFF, params: { id }, body: { published: z.boolean() } }, async ({ db, auth, params, body }) => {
    const a = await loadAssessment(db, auth, params.id, true);
    if (a.locked) throw conflict(LOCKED, undefined, 'verrouille');
    const graded = await db.all<{ student_id: string }>('SELECT student_id FROM grades WHERE assessment_id = $1 AND (score IS NOT NULL OR is_absent)', [a.id]);
    if (body.published && !graded.length) throw badRequest("Encodez au moins une note avant de publier.");
    await db.run('UPDATE assessments SET published_at = CASE WHEN $2 THEN coalesce(published_at, now()) END WHERE id = $1', [a.id, body.published]);
    await audit(db, auth, body.published ? 'note.publication' : 'note.retrait', { type: 'assessment', id: a.id }, { titre: a.title });
    if (body.published && !a.published_at) {
      for (const { student_id } of graded) {
        const notice = { kind: 'note', title: 'Nouveau résultat', body: `${a.subject} : « ${a.title} » est disponible.` };
        await notifyGuardians(app, db, student_id, { ...notice, link: `/enfant/${student_id}/resultats` });
        await notifyStudent(app, db, student_id, { ...notice, link: `/enfant/${student_id}/resultats` });
      }
    }
  });

  route(app, 'DELETE', '/assessments/:id', { roles: STAFF, params: { id } }, async ({ db, auth, params }) => {
    const a = await loadAssessment(db, auth, params.id, true);
    if (a.locked) throw conflict(LOCKED, undefined, 'verrouille');
    if (a.published_at) throw conflict("Retirez d'abord la publication de cette évaluation.");
    await db.run('DELETE FROM assessments WHERE id = $1', [a.id]);
    await audit(db, auth, 'evaluation.suppression', { type: 'assessment', id: a.id }, { titre: a.title });
  });

  // Bulletins ----------------------------------------------------------------
  route(app, 'GET', '/classes/:id/results', { roles: STAFF, params: { id }, query: { term: termNo } }, async ({ db, auth, params, query }) => {
    await assertClassAccess(db, auth, params.id);
    const r = await classResults(db, params.id, query.term);
    const publication = await db.maybe('SELECT published_at FROM report_publications WHERE class_id = $1 AND term_no = $2', [params.id, query.term]);
    const byId = new Map(r.reports.map((x) => [x.studentId, x]));
    return {
      className: r.class.name, termLabel: r.termLabel, publishedAt: publication?.published_at ?? null,
      missing: r.reports.reduce((n, x) => n + x.missing, 0),
      students: r.students.map((s) => ({ ...s, total: byId.get(s.id)!.total, max: byId.get(s.id)!.max, percent: byId.get(s.id)!.percent, rank: byId.get(s.id)!.rank, missing: byId.get(s.id)!.missing })),
    };
  });

  route(app, 'POST', '/classes/:id/reports', { roles: ['admin'], params: { id }, body: { term: termNo, acceptMissing: z.boolean().default(false) } }, async ({ db, auth, params, body }) => {
    const c = await assertClassAccess(db, auth, params.id);
    const r = await classResults(db, c.id, body.term);
    if (!r.reports.some((x) => x.percent !== null)) throw badRequest('Aucune note encodée pour cette période.');
    const missing = r.reports.reduce((n, x) => n + x.missing, 0);
    if (missing && !body.acceptMissing) throw conflict(`${missing} résultat(s) manquent encore. Confirmez pour publier malgré tout.`, { missing }, 'notes_manquantes');
    if (await db.maybe('SELECT 1 FROM report_publications WHERE class_id = $1 AND term_no = $2', [c.id, body.term])) throw conflict('Ces bulletins sont déjà publiés.');
    const pub = await db.one('INSERT INTO report_publications (school_id, class_id, term_no, published_by) VALUES ($1,$2,$3,$4) RETURNING id', [auth.schoolId, c.id, body.term, auth.userId]);
    const absences = new Map((await db.all(
      `SELECT r.student_id, count(*) FILTER (WHERE r.status = 'absent') AS absent, count(*) FILTER (WHERE r.status = 'late') AS late, count(*) FILTER (WHERE r.status = 'excused') AS excused
       FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id WHERE sh.class_id = $1 GROUP BY r.student_id`, [c.id])).map((a) => [a.student_id, a]));
    const classSize = r.reports.filter((x) => x.rank !== null).length;
    const card = (x: StudentReport) => ({
      className: r.class.name, optionName: r.class.option_name, year: r.class.year_label, term: body.term, termLabel: r.termLabel, headTeacher: r.class.head_teacher,
      periods: r.periods.map((p) => ({ label: p.label, weight: p.weight })), lines: x.lines, total: x.total, max: x.max, percent: x.percent, rank: x.rank, classSize,
      attendance: { absent: absences.get(x.studentId)?.absent ?? 0, late: absences.get(x.studentId)?.late ?? 0, excused: absences.get(x.studentId)?.excused ?? 0 },
      date: today(auth.timezone),
    });
    for (const x of r.reports) {
      await db.run('INSERT INTO report_cards (school_id, publication_id, student_id, data) VALUES ($1,$2,$3,$4)', [auth.schoolId, pub.id, x.studentId, JSON.stringify(card(x))]);
      const notice = { kind: 'bulletin', title: 'Bulletin disponible', body: `Le bulletin du ${r.termLabel} est publié.`, link: `/enfant/${x.studentId}/resultats` };
      await notifyGuardians(app, db, x.studentId, notice);
      await notifyStudent(app, db, x.studentId, notice);
    }
    await audit(db, auth, 'bulletin.publication', { type: 'class', id: c.id }, { periode: r.termLabel, manquants: missing });
    return { published: r.reports.length };
  });

  route(app, 'DELETE', '/classes/:id/reports/:term', { roles: ['admin'], params: { id, term: termNo } }, async ({ db, auth, params }) => {
    if (!(await db.run('DELETE FROM report_publications WHERE class_id = $1 AND term_no = $2', [params.id, params.term]))) throw notFound("Ces bulletins ne sont pas publiés.");
    await audit(db, auth, 'bulletin.retrait', { type: 'class', id: params.id }, { periode: params.term });
  });

  /** Résultats d'un élève. Les familles ne voient que ce qui est publié ; aucune condition financière n'intervient. */
  route(app, 'GET', '/students/:id/grades', { roles: EVERYONE, params: { id } }, async ({ db, auth, params }) => {
    await assertStudentAccess(db, auth, params.id);
    const family = auth.role === 'parent' || auth.role === 'student';
    // Un enseignant voit le détail de ses propres cours ; le titulaire et la direction voient tout.
    const mine = auth.role === 'teacher' ? auth.userId : null;
    return {
      average: (await db.maybe(`SELECT ${averageSql('$1::uuid', 'y.id', family)} AS value FROM academic_years y WHERE y.is_current`, [params.id]))?.value ?? null,
      grades: await db.all(
        `SELECT a.id, sb.name AS subject, a.title, a.given_on, a.max_score, g.score, g.is_absent AS absent, p.label AS period
         FROM grades g JOIN assessments a ON a.id = g.assessment_id JOIN class_subjects cs ON cs.id = a.class_subject_id JOIN subjects sb ON sb.id = cs.subject_id
         JOIN classes c ON c.id = cs.class_id JOIN grading_periods p ON p.id = a.period_id JOIN academic_years y ON y.id = p.academic_year_id AND y.is_current
         WHERE g.student_id = $1 AND (g.score IS NOT NULL OR g.is_absent) ${family ? 'AND a.published_at IS NOT NULL' : ''} AND ($2::uuid IS NULL OR cs.teacher_id = $2 OR c.head_teacher_id = $2)
         ORDER BY a.given_on DESC, a.created_at DESC`, [params.id, mine]),
      reports: await db.all(
        `SELECT rp.id, rp.published_at, rc.data->>'termLabel' AS term_label, rc.data->>'year' AS year, (rc.data->>'percent')::numeric AS percent, (rc.data->>'rank')::int AS rank, (rc.data->>'classSize')::int AS class_size
         FROM report_cards rc JOIN report_publications rp ON rp.id = rc.publication_id WHERE rc.student_id = $1 ORDER BY rp.published_at DESC`, [params.id]),
    };
  });

  route(app, 'GET', '/students/:id/reports/:reportId', { roles: EVERYONE, params: { id, reportId: id } }, async ({ db, auth, params }) => {
    await assertStudentAccess(db, auth, params.id);
    const card = await db.maybe(
      `SELECT rc.data, rp.published_at, s.matricule, s.last_name, s.middle_name, s.first_name, s.gender, s.birth_date, sc.name AS school_name, sc.city AS school_city, sc.address AS school_address, sc.phone AS school_phone
       FROM report_cards rc JOIN report_publications rp ON rp.id = rc.publication_id JOIN students s ON s.id = rc.student_id JOIN schools sc ON sc.id = rc.school_id WHERE rc.publication_id = $1 AND rc.student_id = $2`, [params.reportId, params.id]);
    if (!card) throw notFound('Bulletin introuvable.');
    return card;
  });
}
