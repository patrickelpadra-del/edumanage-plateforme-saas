import { z } from 'zod';
import type { Db, Row } from '../core/db.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { audit, id, optionalText, route, type App } from '../core/http.js';
import { assertClassAccess, assertStudentAccess } from './access.js';
import { notifyGuardians, notifyStudent, notifyUsers } from './notify.js';
import { currentYear } from './sql.js';

const ADMIN = ['admin'] as const;
const DAYS = ['', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const OVERLAPS = 'timetable_slots_overlap, lessons_class_overlap, lessons_teacher_overlap';
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure invalide.');
const hour = (t: string) => t.replace(/^0/, '').replace(':', 'h');

const LESSONS = `SELECT l.id, l.day, l.starts_at, l.ends_at, l.slot_id, l.room, l.class_id, c.name AS class_name, l.class_subject_id AS course_id, sb.name AS subject, l.teacher_id, t.full_name AS teacher
  FROM lessons l JOIN classes c ON c.id = l.class_id JOIN class_subjects cs ON cs.id = l.class_subject_id JOIN subjects sb ON sb.id = cs.subject_id LEFT JOIN users t ON t.id = l.teacher_id`;
const ORDER = 'ORDER BY l.day, l.starts_at';

/**
 * Applique un changement, puis cherche les cours simultanés pour pouvoir nommer le problème.
 * Les contraintes de la base gardent le dernier mot si deux personnes modifient en même temps.
 */
export async function withoutOverlap<T>(db: Db, yearId: string, change: () => Promise<T>): Promise<T> {
  await db.run(`SET CONSTRAINTS ${OVERLAPS} DEFERRED`);
  const result = await change();
  const clash = await db.maybe(
    `SELECT a.day, greatest(a.starts_at, b.starts_at) AS at, ca.name AS class_a, cb.name AS class_b, a.class_id = b.class_id AS same_class, t.full_name AS teacher
     FROM lessons a JOIN lessons b ON b.academic_year_id = a.academic_year_id AND b.day = a.day AND b.id > a.id AND a.starts_at < b.ends_at AND b.starts_at < a.ends_at AND (b.class_id = a.class_id OR b.teacher_id = a.teacher_id)
     JOIN classes ca ON ca.id = a.class_id JOIN classes cb ON cb.id = b.class_id LEFT JOIN users t ON t.id = a.teacher_id
     WHERE a.academic_year_id = $1 ORDER BY same_class DESC, a.day, at LIMIT 1`, [yearId]);
  if (clash) {
    const when = `en même temps le ${DAYS[clash.day]} à ${hour(clash.at)}`;
    throw conflict(clash.same_class ? `${clash.class_a} aurait deux cours ${when}.` : `${clash.teacher} aurait deux cours ${when} : ${[clash.class_a, clash.class_b].sort().join(' et ')}.`, undefined, 'horaire_conflit');
  }
  await db.run(`SET CONSTRAINTS ${OVERLAPS} IMMEDIATE`);
  return result;
}

/** Signale qu'un emploi du temps déjà publié a changé. L'annonce aux familles reste une décision de la direction. */
export const markChanged = (db: Db, classIds: string[]) => db.run('UPDATE classes SET timetable_changed_at = now() WHERE id = ANY($1::uuid[]) AND timetable_published_at IS NOT NULL', [classIds]);

/** Reprend les heures et les cours d'une année dans la suivante. Les classes copiées restent en brouillon. */
export async function copyTimetable(db: Db, from: string, to: string): Promise<void> {
  await db.run('INSERT INTO timetable_slots (school_id, academic_year_id, cycle, starts_at, ends_at, kind) SELECT school_id, $2, cycle, starts_at, ends_at, kind FROM timetable_slots WHERE academic_year_id = $1', [from, to]);
  await db.run(
    `INSERT INTO lessons (school_id, academic_year_id, class_id, class_subject_id, teacher_id, slot_id, day, starts_at, ends_at, room)
     SELECT l.school_id, $2, nc.id, ncs.id, ncs.teacher_id, ns.id, l.day, ns.starts_at, ns.ends_at, l.room
     FROM lessons l JOIN classes c ON c.id = l.class_id JOIN class_subjects cs ON cs.id = l.class_subject_id JOIN timetable_slots s ON s.id = l.slot_id
     JOIN classes nc ON nc.academic_year_id = $2 AND nc.name = c.name JOIN class_subjects ncs ON ncs.class_id = nc.id AND ncs.subject_id = cs.subject_id
     JOIN timetable_slots ns ON ns.academic_year_id = $2 AND ns.cycle = s.cycle AND ns.starts_at = s.starts_at WHERE l.academic_year_id = $1`, [from, to]);
}

/** Emploi du temps d'une classe. Un brouillon n'est montré qu'à la direction. */
async function week(db: Db, classId: string, drafts: boolean): Promise<Row> {
  const c = await db.one('SELECT id, name, cycle, academic_year_id, timetable_published_at AS published_at, timetable_changed_at AS changed_at FROM classes WHERE id = $1', [classId]);
  const visible = drafts || c.published_at !== null;
  return {
    id: c.id, name: c.name, published_at: c.published_at, ...(drafts ? { changed_at: c.changed_at } : {}),
    slots: visible ? await db.all('SELECT id, starts_at, ends_at, kind FROM timetable_slots WHERE academic_year_id = $1 AND cycle = $2 ORDER BY starts_at', [c.academic_year_id, c.cycle]) : [],
    lessons: visible ? await db.all(`${LESSONS} WHERE l.class_id = $1 ${ORDER}`, [classId]) : [],
  };
}

export function timetableModule(app: App): void {
  /** Vue d'ensemble de la direction : l'état de chaque classe et les heures de chaque cycle. */
  route(app, 'GET', '/timetable', { roles: ADMIN }, async ({ db }) => ({
    classes: await db.all(
      `SELECT c.id, c.name, c.cycle, c.timetable_published_at AS published_at, c.timetable_changed_at AS changed_at, (SELECT count(*) FROM lessons l WHERE l.class_id = c.id) AS lessons,
              (SELECT count(*) FROM class_subjects cs WHERE cs.class_id = c.id) AS courses,
              (SELECT count(*) FROM class_subjects cs WHERE cs.class_id = c.id AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.class_subject_id = cs.id)) AS unplaced
       FROM classes c JOIN academic_years y ON y.id = c.academic_year_id AND y.is_current ORDER BY c.cycle, c.name`),
    slots: await db.all('SELECT s.id, s.cycle, s.starts_at, s.ends_at, s.kind, (SELECT count(*) FROM lessons l WHERE l.slot_id = s.id) AS lessons FROM timetable_slots s JOIN academic_years y ON y.id = s.academic_year_id AND y.is_current ORDER BY s.cycle, s.starts_at'),
  }));

  /** Remplace les heures d'un cycle. Les cours déjà placés suivent leur heure ; une heure occupée ne peut pas disparaître. */
  route(app, 'PUT', '/timetable/slots', {
    roles: ADMIN,
    body: { cycle: z.enum(['maternelle', 'primaire', 'secondaire']), slots: z.array(z.strictObject({ id: id.optional(), startsAt: time, endsAt: time, kind: z.enum(['cours', 'pause']) })).max(20) },
  }, async ({ db, auth, body }) => {
    const year = await currentYear(db);
    const slots = [...body.slots].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    for (const [i, s] of slots.entries()) {
      if (s.endsAt <= s.startsAt) throw badRequest(`L'heure de fin doit venir après ${hour(s.startsAt)}.`);
      if (i && s.startsAt < slots[i - 1]!.endsAt) throw badRequest(`Deux heures se chevauchent à ${hour(s.startsAt)}.`);
    }
    const existing = await db.all('SELECT s.id, s.starts_at, s.ends_at, (SELECT count(*) FROM lessons l WHERE l.slot_id = s.id) AS lessons FROM timetable_slots s WHERE s.academic_year_id = $1 AND s.cycle = $2 FOR UPDATE', [year.id, body.cycle]);
    const kept = new Map(slots.filter((s) => s.id).map((s) => [s.id!, s]));
    if (kept.size !== slots.filter((s) => s.id).length || [...kept.keys()].some((k) => !existing.some((e) => e.id === k))) throw notFound('Ces heures ont changé entre-temps. Rechargez la page.');
    const lost = existing.find((e) => e.lessons > 0 && kept.get(e.id)?.kind !== 'cours');
    if (lost) throw conflict(`Des cours sont placés à ${hour(lost.starts_at)}. Retirez-les d'abord des emplois du temps.`);
    const moved = existing.filter((e) => kept.has(e.id) && (kept.get(e.id)!.startsAt !== e.starts_at || kept.get(e.id)!.endsAt !== e.ends_at)).map((e) => e.id as string);

    await withoutOverlap(db, year.id, async () => {
      await db.run('DELETE FROM timetable_slots WHERE academic_year_id = $1 AND cycle = $2 AND NOT (id = ANY($3::uuid[]))', [year.id, body.cycle, [...kept.keys()]]);
      for (const s of slots) {
        if (s.id) await db.run('UPDATE timetable_slots SET starts_at = $2, ends_at = $3, kind = $4 WHERE id = $1', [s.id, s.startsAt, s.endsAt, s.kind]);
        else await db.run('INSERT INTO timetable_slots (school_id, academic_year_id, cycle, starts_at, ends_at, kind) VALUES ($1,$2,$3,$4,$5,$6)', [auth.schoolId, year.id, body.cycle, s.startsAt, s.endsAt, s.kind]);
      }
    });
    await markChanged(db, (await db.all('SELECT DISTINCT class_id FROM lessons WHERE slot_id = ANY($1::uuid[])', [moved])).map((r) => r.class_id));
    await audit(db, auth, 'horaire.heures', undefined, { cycle: body.cycle, nombre: slots.length });
  });

  route(app, 'GET', '/timetable/mine', { roles: ['teacher'] }, async ({ db, auth }) => ({
    lessons: await db.all(`${LESSONS} JOIN academic_years y ON y.id = l.academic_year_id AND y.is_current WHERE l.teacher_id = $1 AND c.timetable_published_at IS NOT NULL ${ORDER}`, [auth.userId]),
  }));

  route(app, 'GET', '/classes/:id/timetable', { roles: ['admin', 'teacher'], params: { id } }, async ({ db, auth, params }) => {
    const c = await assertClassAccess(db, auth, params.id);
    const admin = auth.role === 'admin';
    return {
      ...(await week(db, c.id, admin)),
      ...(admin ? {
        courses: await db.all('SELECT cs.id, sb.name AS subject, cs.teacher_id, t.full_name AS teacher FROM class_subjects cs JOIN subjects sb ON sb.id = cs.subject_id LEFT JOIN users t ON t.id = cs.teacher_id WHERE cs.class_id = $1 ORDER BY sb.name', [c.id]),
        // Heures où les enseignants de cette classe sont pris ailleurs.
        busy: await db.all(
          `SELECT l.teacher_id, l.day, l.starts_at, l.ends_at, o.name AS class_name FROM lessons l JOIN classes o ON o.id = l.class_id
           WHERE l.academic_year_id = $2 AND l.class_id <> $1 AND l.teacher_id IN (SELECT teacher_id FROM class_subjects WHERE class_id = $1)`, [c.id, c.academic_year_id]),
      } : {}),
    };
  });

  route(app, 'GET', '/students/:id/timetable', { roles: ['parent', 'student'], params: { id } }, async ({ db, auth, params }) => {
    await assertStudentAccess(db, auth, params.id);
    const e = await db.maybe("SELECT e.class_id FROM enrollments e JOIN academic_years y ON y.id = e.academic_year_id AND y.is_current WHERE e.student_id = $1 AND e.status = 'active'", [params.id]);
    return e ? week(db, e.class_id, false) : { id: null, name: null, published_at: null, slots: [], lessons: [] };
  });

  const findCourse = async (db: Db, courseId: string, classId: string) => {
    const course = await db.maybe<{ id: string; teacher_id: string | null }>('SELECT id, teacher_id FROM class_subjects WHERE id = $1 AND class_id = $2', [courseId, classId]);
    if (!course) throw notFound('Cours introuvable dans cette classe.');
    return course;
  };
  /** Une salle partagée n'est pas forcément une erreur (terrain de sport) : on prévient sans bloquer. */
  const roomWarning = async (db: Db, lessonId: string) => {
    const other = await db.maybe(
      `SELECT c.name FROM lessons a JOIN lessons b ON b.academic_year_id = a.academic_year_id AND b.day = a.day AND b.id <> a.id AND lower(b.room) = lower(a.room) AND a.starts_at < b.ends_at AND b.starts_at < a.ends_at
       JOIN classes c ON c.id = b.class_id WHERE a.id = $1 LIMIT 1`, [lessonId]);
    return other ? `Attention : ${other.name} utilise cette salle à la même heure.` : null;
  };

  route(app, 'POST', '/classes/:id/lessons', { roles: ADMIN, params: { id }, body: { slotId: id, day: z.number().int().min(1).max(6), courseId: id, room: optionalText(40) } }, async ({ db, auth, params, body }) => {
    const c = await assertClassAccess(db, auth, params.id);
    const course = await findCourse(db, body.courseId, c.id);
    const slot = await db.maybe("SELECT id, starts_at, ends_at FROM timetable_slots WHERE id = $1 AND academic_year_id = $2 AND cycle = $3 AND kind = 'cours'", [body.slotId, c.academic_year_id, c.cycle]);
    if (!slot) throw notFound('Cette heure de cours n’existe plus. Rechargez la page.');
    const lesson = await withoutOverlap(db, c.academic_year_id, () => db.one<{ id: string }>(
      'INSERT INTO lessons (school_id, academic_year_id, class_id, class_subject_id, teacher_id, slot_id, day, starts_at, ends_at, room) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
      [auth.schoolId, c.academic_year_id, c.id, course.id, course.teacher_id, slot.id, body.day, slot.starts_at, slot.ends_at, body.room ?? null]));
    await markChanged(db, [c.id]);
    return { id: lesson.id, warning: await roomWarning(db, lesson.id) };
  });

  route(app, 'PATCH', '/lessons/:id', { roles: ADMIN, params: { id }, body: { courseId: id, room: optionalText(40) } }, async ({ db, params, body }) => {
    const lesson = await db.maybe('SELECT id, class_id, academic_year_id, room FROM lessons WHERE id = $1', [params.id]);
    if (!lesson) throw notFound('Ce cours n’est plus dans l’emploi du temps.');
    const course = await findCourse(db, body.courseId, lesson.class_id);
    await withoutOverlap(db, lesson.academic_year_id, () => db.run('UPDATE lessons SET class_subject_id = $2, teacher_id = $3, room = $4 WHERE id = $1', [lesson.id, course.id, course.teacher_id, body.room === undefined ? lesson.room : body.room]));
    await markChanged(db, [lesson.class_id]);
    return { warning: await roomWarning(db, lesson.id) };
  });

  route(app, 'DELETE', '/lessons/:id', { roles: ADMIN, params: { id } }, async ({ db, params }) => {
    const lesson = await db.maybe('DELETE FROM lessons WHERE id = $1 RETURNING class_id', [params.id]);
    if (!lesson) throw notFound('Ce cours n’est plus dans l’emploi du temps.');
    await markChanged(db, [lesson.class_id]);
  });

  /** Publie, ou annonce les changements depuis la dernière publication. Sans changement, personne n'est dérangé. */
  route(app, 'POST', '/classes/:id/timetable/publish', { roles: ADMIN, params: { id }, body: { published: z.boolean() } }, async ({ db, auth, params, body }) => {
    const c = await db.maybe('SELECT id, name, timetable_published_at AS published_at, timetable_changed_at AS changed_at FROM classes WHERE id = $1 FOR UPDATE', [params.id]);
    if (!c) throw notFound('Classe introuvable.');
    if (!body.published) {
      await db.run('UPDATE classes SET timetable_published_at = NULL, timetable_changed_at = NULL WHERE id = $1', [c.id]);
      if (c.published_at) await audit(db, auth, 'horaire.retrait', { type: 'class', id: c.id }, { nom: c.name });
      return { notified: false };
    }
    if (c.published_at && !c.changed_at) return { notified: false };
    if (!(await db.maybe('SELECT 1 FROM lessons WHERE class_id = $1 LIMIT 1', [c.id]))) throw conflict('Placez au moins un cours avant de publier.');
    await db.run('UPDATE classes SET timetable_published_at = now(), timetable_changed_at = NULL WHERE id = $1', [c.id]);
    const notice = { kind: 'horaire', title: c.published_at ? 'Emploi du temps modifié' : 'Emploi du temps disponible', body: `L'emploi du temps de ${c.name} ${c.published_at ? 'a changé' : 'est disponible'}.` };
    for (const { student_id } of await db.all("SELECT student_id FROM enrollments WHERE class_id = $1 AND status = 'active'", [c.id])) {
      await notifyGuardians(app, db, student_id, { ...notice, link: `/enfant/${student_id}/horaire` });
      await notifyStudent(app, db, student_id, { ...notice, link: `/enfant/${student_id}/horaire` });
    }
    const teachers = await db.all('SELECT DISTINCT teacher_id FROM lessons WHERE class_id = $1 AND teacher_id IS NOT NULL', [c.id]);
    await notifyUsers(app, db, teachers.map((t) => t.teacher_id), 'teacher', { ...notice, link: `/emploi-du-temps/${c.id}` });
    await audit(db, auth, 'horaire.publication', { type: 'class', id: c.id }, { nom: c.name });
    return { notified: true };
  });
}
