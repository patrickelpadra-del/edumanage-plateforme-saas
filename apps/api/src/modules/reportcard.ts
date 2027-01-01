// Calcul des bulletins, sans accès à la base : facile à vérifier et à tester.

export interface CourseInput { id: string; subject: string; maxPoints: number }
export interface PeriodInput { id: string; label: string; kind: string; weight: number }
export interface ScoreInput { studentId: string; courseId: string; periodId: string; score: number; max: number }

export interface ReportLine { subject: string; maxPoints: number; cells: Array<number | null>; total: number | null; max: number }
export interface StudentReport { studentId: string; lines: ReportLine[]; total: number; max: number; percent: number | null; rank: number | null; missing: number }

const round1 = (n: number) => Math.round((n + Number.EPSILON) * 10) / 10;

/**
 * Pour chaque cours et période : (somme des points obtenus / somme des maxima des évaluations) × maximum du cours × poids.
 * Une case sans note reste vide et son maximum n'entre pas dans le total : elle ne pénalise pas l'élève.
 * La place suit le pourcentage ; les ex æquo partagent la même place.
 */
export function computeReports(studentIds: string[], courses: CourseInput[], periods: PeriodInput[], scores: ScoreInput[]): StudentReport[] {
  const sums = new Map<string, { score: number; max: number }>();
  for (const s of scores) {
    const key = `${s.studentId}|${s.courseId}|${s.periodId}`;
    const acc = sums.get(key) ?? { score: 0, max: 0 };
    sums.set(key, { score: acc.score + s.score, max: acc.max + s.max });
  }
  const reports = studentIds.map((studentId): StudentReport => {
    let missing = 0;
    const lines = courses.map((course): ReportLine => {
      let total = 0, max = 0;
      const cells = periods.map((p) => {
        const sum = sums.get(`${studentId}|${course.id}|${p.id}`);
        if (!sum) { missing++; return null; }
        const points = round1((sum.score / sum.max) * course.maxPoints * p.weight);
        total += points;
        max += course.maxPoints * p.weight;
        return points;
      });
      return { subject: course.subject, maxPoints: course.maxPoints, cells, total: max ? round1(total) : null, max };
    });
    const total = round1(lines.reduce((n, l) => n + (l.total ?? 0), 0));
    const max = lines.reduce((n, l) => n + l.max, 0);
    return { studentId, lines, total, max, percent: max ? round1((total / max) * 100) : null, rank: null, missing };
  });
  const ranked = reports.filter((r) => r.percent !== null);
  for (const r of ranked) r.rank = 1 + ranked.filter((o) => o.percent! > r.percent!).length;
  return reports;
}
