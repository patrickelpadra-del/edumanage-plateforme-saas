import type { Db } from '../core/db.js';
import { conflict } from '../core/errors.js';
import type { Currency } from './money.js';

/** Solde dû par l'élève dans une monnaie : factures non annulées, remises déduites, moins les paiements confirmés portés à ce compte. */
export const dueSql = (student: string, currency: Currency) => `(
  (SELECT coalesce(sum(amount - discount), 0) FROM invoices WHERE student_id = ${student} AND currency = '${currency}' AND cancelled_at IS NULL)
  - (SELECT coalesce(sum(credited_amount), 0) FROM payments WHERE student_id = ${student} AND credited_currency = '${currency}' AND status = 'confirme'))::bigint`;
/** Les deux soldes, jamais additionnés : {"CDF": …, "USD": …}. */
export const balanceSql = (student: string) => `jsonb_build_object('CDF', ${dueSql(student, 'CDF')}, 'USD', ${dueSql(student, 'USD')})`;

/**
 * Moyenne générale sur 20 pour une année : réussite par cours, pondérée par les maxima du cours.
 * Une absence non rattrapée ne compte pas ; la direction ou l'enseignant peut encoder zéro explicitement.
 */
export const averageSql = (student: string, year: string, publishedOnly: boolean) => `(
  SELECT round(sum(ratio * max_points) / nullif(sum(max_points), 0) * 20, 1) FROM (
    SELECT cs.max_points, sum(g.score) / sum(a.max_score) AS ratio
    FROM grades g JOIN assessments a ON a.id = g.assessment_id
    JOIN class_subjects cs ON cs.id = a.class_subject_id JOIN grading_periods p ON p.id = a.period_id
    WHERE g.student_id = ${student} AND p.academic_year_id = ${year} AND g.score IS NOT NULL ${publishedOnly ? 'AND a.published_at IS NOT NULL' : ''}
    GROUP BY cs.id, cs.max_points) per_course)`;

export const studentName = (s: string) => `concat_ws(' ', ${s}.first_name, ${s}.last_name, ${s}.middle_name)`;
/** Recherche insensible à la casse et aux accents. */
export const matches = (expr: string, param: string) => `lower(unaccent(${expr})) LIKE '%' || lower(unaccent(${param})) || '%'`;
export const escapeLike = (v: string) => v.replace(/[\\%_]/g, '\\$&');

export async function currentYear(db: Db): Promise<{ id: string; label: string; starts_on: string; ends_on: string }> {
  const year = await db.maybe('SELECT id, label, starts_on, ends_on FROM academic_years WHERE is_current');
  if (!year) throw conflict("Créez d'abord l'année scolaire dans les paramètres.", undefined, 'annee_manquante');
  return year as never;
}

export async function nextCounter(db: Db, name: string): Promise<number> {
  return (await db.one<{ value: number }>(
    'INSERT INTO counters (school_id, name, value) VALUES ($1, $2, 1) ON CONFLICT (school_id, name) DO UPDATE SET value = counters.value + 1 RETURNING value', [db.schoolId, name])).value;
}
