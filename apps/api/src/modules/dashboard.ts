import { EVERYONE, route, today, type App } from '../core/http.js';
import { countUnreadConversations, listAnnouncements, listEvents } from './communication.js';
import { financeTotals } from './finance.js';
import { averageSql, balanceSql, studentName } from './sql.js';

const RATE = "round(100.0 * count(*) FILTER (WHERE r.status IN ('present', 'late')) / nullif(count(*), 0), 1)";

export function dashboardModule(app: App): void {
  route(app, 'GET', '/dashboard', { roles: ['admin'] }, async ({ db, auth }) => {
    const now = today(auth.timezone);
    const year = await db.maybe('SELECT id FROM academic_years WHERE is_current');
    const yearId = year?.id ?? null;
    const setup = await db.one(
      `SELECT EXISTS (SELECT 1 FROM academic_years WHERE is_current) AS year, EXISTS (SELECT 1 FROM classes WHERE academic_year_id = $1) AS classes, EXISTS (SELECT 1 FROM user_roles WHERE role = 'teacher') AS teachers, EXISTS (SELECT 1 FROM students) AS students, EXISTS (SELECT 1 FROM fees WHERE academic_year_id = $1) AS fees`, [yearId]);
    return {
      setup,
      students: await db.one("SELECT count(*) AS total, count(*) FILTER (WHERE created_at > now() - interval '30 days') AS recent FROM students WHERE status = 'active'"),
      growth: await db.all(
        `SELECT to_char(m, 'YYYY-MM') AS month, (SELECT count(DISTINCT e.student_id) FROM enrollments e WHERE e.enrolled_on < m + interval '1 month' AND (e.left_on IS NULL OR e.left_on >= m)) AS students
         FROM generate_series(date_trunc('month', $1::date) - interval '5 months', date_trunc('month', $1::date), interval '1 month') m`, [now]),
      teachers: await db.one("SELECT count(*) AS total, count(*) FILTER (WHERE t.on_leave) AS on_leave FROM user_roles r JOIN users u ON u.id = r.user_id AND u.status <> 'disabled' LEFT JOIN teachers t ON t.user_id = u.id WHERE r.role = 'teacher'"),
      attendance: await db.one(
        `SELECT (SELECT ${RATE} FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id WHERE sh.day = $1) AS today,
                (SELECT ${RATE} FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id WHERE sh.day BETWEEN $1::date - 6 AND $1::date) AS week,
                (SELECT count(*) FROM classes WHERE academic_year_id = $2) AS classes, (SELECT count(*) FROM attendance_sheets WHERE day = $1) AS taken`, [now, yearId]),
      trend: await db.all(
        `SELECT to_char(date_trunc('month', sh.day), 'YYYY-MM') AS month, ${RATE} AS rate FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id JOIN classes c ON c.id = sh.class_id
         WHERE c.academic_year_id = $1 GROUP BY 1 ORDER BY 1`, [yearId]),
      weeks: await db.all(
        `SELECT to_char(date_trunc('week', sh.day), 'YYYY-MM-DD') AS week, ${RATE} AS rate FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id WHERE sh.day > $1::date - 35 GROUP BY 1 ORDER BY 1`, [now]),
      finance: await financeTotals(db, now),
      recent: await db.all(
        `SELECT s.id, s.matricule, ${studentName('s')} AS name, c.name AS class_name, ${averageSql('s.id', '$1', false)} AS average, ${balanceSql('s.id')} AS balance,
                (SELECT r.status FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id WHERE r.student_id = s.id AND sh.day = $2) AS today
         FROM students s LEFT JOIN enrollments e ON e.student_id = s.id AND e.academic_year_id = $1 AND e.status = 'active' LEFT JOIN classes c ON c.id = e.class_id WHERE s.status = 'active' ORDER BY s.created_at DESC, s.matricule LIMIT 5`, [yearId, now]),
      pendingGuardians: (await db.one("SELECT count(*) AS n FROM student_guardians WHERE status = 'pending'")).n,
    };
  });

  /** Enfants du parent, ou l'élève lui-même. Le solde n'est jamais transmis à l'espace élève. */
  route(app, 'GET', '/family', { roles: ['parent', 'student'] }, async ({ db, auth }) => {
    const parent = auth.role === 'parent';
    const children = await db.all(
      `SELECT s.id, s.matricule, ${studentName('s')} AS name, s.first_name, c.name AS class_name, h.full_name AS head_teacher, ${averageSql('s.id', 'y.id', true)} AS average,
              a.rate AS attendance_rate, coalesce(a.absences, 0) AS absences ${parent ? `, ${balanceSql('s.id')} AS balance` : ''}
       FROM students s LEFT JOIN academic_years y ON y.is_current LEFT JOIN enrollments e ON e.student_id = s.id AND e.academic_year_id = y.id AND e.status = 'active' LEFT JOIN classes c ON c.id = e.class_id LEFT JOIN users h ON h.id = c.head_teacher_id
       LEFT JOIN LATERAL (SELECT ${RATE} AS rate, count(*) FILTER (WHERE r.status = 'absent') AS absences FROM attendance_records r JOIN attendance_sheets sh ON sh.id = r.sheet_id JOIN classes k ON k.id = sh.class_id AND k.academic_year_id = y.id WHERE r.student_id = s.id) a ON true
       WHERE s.status = 'active' AND ${parent ? "s.id IN (SELECT student_id FROM student_guardians WHERE parent_id = $1 AND status = 'verified')" : 's.user_id = $1'} ORDER BY s.birth_date NULLS LAST, s.first_name`, [auth.userId]);
    return {
      children,
      pending: parent ? (await db.one("SELECT count(*) AS n FROM student_guardians WHERE parent_id = $1 AND status = 'pending'", [auth.userId])).n : 0,
      announcements: await listAnnouncements(db, auth, 5),
      events: await listEvents(db, auth, 5),
    };
  });

  /** Compteurs du menu : réponse volontairement minuscule, interrogée régulièrement. */
  route(app, 'GET', '/badges', { roles: EVERYONE }, async ({ db, auth }) => ({
    notifications: (await db.one('SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND role = $2 AND read_at IS NULL', [auth.userId, auth.role])).n,
    messages: auth.role === 'student' ? 0 : await countUnreadConversations(db, auth),
    guardians: auth.role === 'admin' ? (await db.one("SELECT count(*) AS n FROM student_guardians WHERE status = 'pending'")).n : 0,
  }));
}
