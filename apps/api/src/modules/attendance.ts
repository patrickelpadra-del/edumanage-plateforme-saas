import { z } from 'zod';
import type { Db } from '../core/db.js';
import { badRequest, conflict } from '../core/errors.js';
import { audit, day, EVERYONE, id, optionalText, route, today, type App } from '../core/http.js';
import { assertClassAccess, assertStudentAccess, teacherClassFilter } from './access.js';
import { notifyGuardians } from './notify.js';
import { studentName } from './sql.js';

const STAFF = ['admin', 'teacher'] as const;
const STATUSES = ['present', 'absent', 'late', 'excused'] as const;
/** Délai de correction pour un enseignant ; couvre aussi une synchronisation tardive. */
const TEACHER_DAYS = 7;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const frenchDay = (d: string) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

async function readSheet(db: Db, classId: string, onDay: string) {
  const sheet = await db.maybe('SELECT sh.id, sh.version, sh.updated_at, u.full_name AS taken_by FROM attendance_sheets sh JOIN users u ON u.id = sh.taken_by WHERE sh.class_id = $1 AND sh.day = $2', [classId, onDay]);
  const students = await db.all<{ id: string; name: string; matricule: string; status: string | null; note: string | null }>(
    `SELECT s.id, s.matricule, ${studentName('s')} AS name, r.status, r.note
     FROM enrollments e JOIN students s ON s.id = e.student_id LEFT JOIN attendance_records r ON r.student_id = s.id AND r.sheet_id = $2
     WHERE e.class_id = $1 AND e.status = 'active' ORDER BY s.last_name, s.middle_name, s.first_name`, [classId, sheet?.id ?? null]);
  return { classId, day: onDay, version: (sheet?.version as number) ?? 0, takenBy: sheet?.taken_by ?? null, updatedAt: sheet?.updated_at ?? null, students };
}

export function attendanceModule(app: App): void {
  route(app, 'GET', '/classes/:id/attendance', { roles: STAFF, params: { id }, query: { day: day.optional() } }, async ({ db, auth, params, query }) => {
    const c = await assertClassAccess(db, auth, params.id);
    return { className: c.name, ...(await readSheet(db, c.id, query.day ?? today(auth.timezone))) };
  });

  route(app, 'PUT', '/classes/:id/attendance', {
    roles: STAFF, params: { id },
    body: { day, baseVersion: z.number().int().min(0), records: z.array(z.object({ studentId: id, status: z.enum(STATUSES), note: optionalText(200) })).min(1).max(300) },
  }, async ({ db, auth, params, body }) => {
    const c = await assertClassAccess(db, auth, params.id);
    const now = today(auth.timezone);
    if (body.day > now) throw badRequest("L'appel ne peut pas être fait pour une date future.");
    if (auth.role === 'teacher' && daysBetween(body.day, now) > TEACHER_DAYS) throw badRequest(`Au-delà de ${TEACHER_DAYS} jours, seule la direction peut modifier un appel.`);
    const year = await db.one('SELECT starts_on, ends_on FROM academic_years WHERE id = $1', [c.academic_year_id]);
    if (body.day < year.starts_on || body.day > year.ends_on) throw badRequest("Cette date est en dehors de l'année scolaire.");

    // Le verrou sur la classe sérialise deux envois simultanés du même appel.
    await db.run('SELECT 1 FROM classes WHERE id = $1 FOR NO KEY UPDATE', [c.id]);
    const current = await readSheet(db, c.id, body.day);
    const roster = new Map(current.students.map((s) => [s.id, s]));
    const records = body.records.filter((r) => roster.has(r.studentId));
    // Élève parti de la classe pendant que l'appareil était hors ligne : signalé, pas enregistré.
    const ignored = body.records.filter((r) => !roster.has(r.studentId)).map((r) => r.studentId);
    if (!records.length) throw badRequest("Aucun de ces élèves n'est inscrit dans cette classe.");

    const changes = records.filter((r) => roster.get(r.studentId)!.status !== r.status || (roster.get(r.studentId)!.note ?? null) !== (r.note ?? null));
    if (!changes.length && current.version > 0) return { version: current.version, ignored }; // renvoi du même appel après une coupure
    if (current.version !== body.baseVersion) throw conflict('Cet appel a été modifié entre-temps par une autre personne.', current, 'conflit_version');

    const sheet = await db.one(
      `INSERT INTO attendance_sheets (school_id, class_id, day, taken_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (class_id, day) DO UPDATE SET version = attendance_sheets.version + 1, taken_by = excluded.taken_by, updated_at = now() RETURNING id, version`,
      [auth.schoolId, c.id, body.day, auth.userId]);
    await db.run(
      `INSERT INTO attendance_records (school_id, sheet_id, student_id, status, note)
       SELECT $1, $2, * FROM unnest($3::uuid[], $4::text[], $5::text[])
       ON CONFLICT (sheet_id, student_id) DO UPDATE SET status = excluded.status, note = excluded.note`,
      [auth.schoolId, sheet.id, changes.map((r) => r.studentId), changes.map((r) => r.status), changes.map((r) => r.note ?? null)]);
    if (sheet.version > 1) await audit(db, auth, 'appel.modification', { type: 'class', id: c.id }, { jour: body.day, modifications: changes.length });

    for (const r of changes) {
      const before = roster.get(r.studentId)!;
      if (before.status === r.status) continue;
      const when = body.day === now ? "aujourd'hui" : `le ${frenchDay(body.day)}`;
      const link = `/enfant/${r.studentId}/presences`;
      if (r.status === 'absent') await notifyGuardians(app, db, r.studentId, { kind: 'absence', title: 'Absence signalée', body: `${before.name} est noté(e) absent(e) ${when}.`, link });
      else if (r.status === 'late') await notifyGuardians(app, db, r.studentId, { kind: 'retard', title: 'Retard signalé', body: `${before.name} est arrivé(e) en retard ${when}.`, link });
      else if (before.status === 'absent') await notifyGuardians(app, db, r.studentId, { kind: 'presence', title: 'Présence corrigée', body: `${before.name} : absence corrigée en « ${r.status === 'present' ? 'présent' : 'excusé'} » (${frenchDay(body.day)}).`, link });
    }
    return { version: sheet.version, ignored };
  });

  route(app, 'GET', '/attendance/overview', { roles: STAFF, query: { day: day.optional() } }, async ({ db, auth, query }) => {
    const on = query.day ?? today(auth.timezone);
    const mine = auth.role === 'teacher';
    const classes = await db.all(
      `SELECT c.id, c.name, sh.version IS NOT NULL AS taken, sh.updated_at, u.full_name AS taken_by,
              (SELECT count(*) FROM enrollments e WHERE e.class_id = c.id AND e.status = 'active') AS students,
              count(r.*) FILTER (WHERE r.status = 'present') AS present, count(r.*) FILTER (WHERE r.status = 'absent') AS absent,
              count(r.*) FILTER (WHERE r.status = 'late') AS late, count(r.*) FILTER (WHERE r.status = 'excused') AS excused
       FROM classes c JOIN academic_years y ON y.id = c.academic_year_id AND y.is_current
       LEFT JOIN attendance_sheets sh ON sh.class_id = c.id AND sh.day = $1 LEFT JOIN users u ON u.id = sh.taken_by LEFT JOIN attendance_records r ON r.sheet_id = sh.id
       ${mine ? `WHERE ${teacherClassFilter('c', '$2')}` : ''} GROUP BY c.id, sh.id, u.full_name ORDER BY c.cycle, c.name`, mine ? [on, auth.userId] : [on]);
    return { day: on, classes };
  });

  route(app, 'GET', '/students/:id/attendance', { roles: EVERYONE, params: { id } }, async ({ db, auth, params }) => {
    await assertStudentAccess(db, auth, params.id);
    const rows = await db.all<{ day: string; status: string; note: string | null }>(
      `SELECT sh.day, r.status, r.note FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id
       JOIN classes c ON c.id = sh.class_id JOIN academic_years y ON y.id = c.academic_year_id AND y.is_current WHERE r.student_id = $1 ORDER BY sh.day DESC`, [params.id]);
    const count = (s: string) => rows.filter((r) => r.status === s).length;
    const attended = count('present') + count('late');
    return {
      summary: { days: rows.length, present: count('present'), late: count('late'), absent: count('absent'), excused: count('excused'), rate: rows.length ? Math.round((attended / rows.length) * 1000) / 10 : null },
      incidents: rows.filter((r) => r.status !== 'present'),
    };
  });
}
