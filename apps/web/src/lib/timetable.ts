export interface Slot { id: string; starts_at: string; ends_at: string; kind: 'cours' | 'pause' }
export interface Lesson { id: string; day: number; starts_at: string; ends_at: string; slot_id: string; room: string | null; class_id: string; class_name: string; course_id: string; subject: string; teacher_id: string | null; teacher: string | null }
export interface ClassWeek { id: string | null; name: string | null; published_at: string | null; slots: Slot[]; lessons: Lesson[] }
export interface Row { key: string; starts_at: string; ends_at: string; kind: 'cours' | 'pause'; slot?: string }

export const DAYS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'] as const;
export const hour = (t: string) => t.replace(/^0/, '').replace(':', 'h');
export const span = (x: { starts_at: string; ends_at: string }) => `${hour(x.starts_at)} – ${hour(x.ends_at)}`;
export const overlap = (a: { starts_at: string; ends_at: string }, b: { starts_at: string; ends_at: string }) => a.starts_at < b.ends_at && b.starts_at < a.ends_at;

const weekday = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();
/** Jour affiché à l'ouverture : aujourd'hui, ou lundi si nous sommes dimanche. */
export const openingDay = (iso: string) => weekday(iso) || 1;
export const clock = (timeZone: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date());

/** Lignes de la semaine : les heures de l'école, ou celles des cours quand un enseignant change de cycle. */
export function rowsOf(lessons: Lesson[], slots?: Slot[]): Row[] {
  if (slots) return slots.map((s) => ({ key: s.id, starts_at: s.starts_at, ends_at: s.ends_at, kind: s.kind, slot: s.id }));
  const seen = new Map(lessons.map((l) => [`${l.starts_at}-${l.ends_at}`, l]));
  return [...seen].sort(([a], [b]) => a.localeCompare(b)).map(([key, l]) => ({ key, starts_at: l.starts_at, ends_at: l.ends_at, kind: 'cours' }));
}
export const lessonAt = (lessons: Lesson[], day: number, row: Row) => lessons.find((l) => l.day === day && (row.slot ? l.slot_id === row.slot : l.starts_at === row.starts_at && l.ends_at === row.ends_at));

/** Lignes utiles d'un jour, du premier au dernier cours. */
export function rowsOfDay(rows: Row[], lessons: Lesson[], day: number): Row[] {
  const busy = rows.map((r) => Boolean(lessonAt(lessons, day, r)));
  return busy.includes(true) ? rows.slice(busy.indexOf(true), busy.lastIndexOf(true) + 1) : [];
}

/** Prochaine journée de cours : aujourd'hui tant qu'un cours n'est pas terminé, sinon le jour suivant qui en compte. */
export function nextDay(lessons: Lesson[], iso: string, now: string): { title: string; lessons: Lesson[] } | null {
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = (weekday(iso) + ahead) % 7;
    const list = lessons.filter((l) => l.day === day && (ahead > 0 || l.ends_at > now)).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    if (list.length) return { title: ahead === 0 ? 'Aujourd’hui' : ahead === 1 ? 'Demain' : DAYS[day]!, lessons: list };
  }
  return null;
}

export interface Draft { id?: string; startsAt: string; endsAt: string; kind: 'cours' | 'pause' }
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
export const addMinutes = (t: string, n: number) => { const m = minutes(t) + n; return m < 24 * 60 ? `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` : null; };

/** Propose une journée complète. Renvoie null si elle dépasse minuit. */
export function proposeDay(o: { start: string; length: number; count: number; breakAfter: number; breakLength: number }): Draft[] | null {
  const day: Draft[] = [];
  let at = o.start;
  for (let i = 1; i <= o.count; i++) {
    for (const [kind, length] of [['cours', o.length], ...(i === o.breakAfter && i < o.count ? [['pause', o.breakLength]] : [])] as Array<['cours' | 'pause', number]>) {
      const end = addMinutes(at, length);
      if (!end) return null;
      day.push({ startsAt: at, endsAt: end, kind }); at = end;
    }
  }
  return day;
}
/** L'heure suivante, de même durée que le dernier cours. */
export function followingSlot(day: Draft[]): Draft | null {
  const last = day[day.length - 1];
  if (!last) return { startsAt: '07:30', endsAt: '08:20', kind: 'cours' };
  const model = [...day].reverse().find((s) => s.kind === 'cours' && s.endsAt > s.startsAt);
  const end = last.endsAt && addMinutes(last.endsAt, model ? minutes(model.endsAt) - minutes(model.startsAt) : 50);
  return end ? { startsAt: last.endsAt, endsAt: end, kind: 'cours' } : null;
}
