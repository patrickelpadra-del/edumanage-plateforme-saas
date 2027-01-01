import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { Plus, Printer } from 'lucide-preact';
import { today } from '../lib/format';
import { useSession } from '../lib/session';
import { clock, DAYS, hour, lessonAt, nextDay, openingDay, rowsOf, rowsOfDay, type Lesson, type Row, type Slot } from '../lib/timetable';
import { Button, Panel } from './kit';

type Show = 'teacher' | 'class_name';
const who = (l: Lesson, show: Show) => (show === 'teacher' ? (l.teacher ?? 'Enseignant à désigner') : l.class_name);
const Body = ({ l, show }: { l: Lesson; show: Show }) => <><b>{l.subject}</b><small>{who(l, show)}</small>{l.room && <small>{l.room}</small>}</>;

/** Semaine complète sur ordinateur et sur papier, un jour à la fois sur téléphone. `onPick` rend chaque case modifiable. */
export function Week({ lessons, slots, show, title, onPick }: { lessons: Lesson[]; slots?: Slot[]; show: Show; title: string; onPick?: (day: number, row: Row, lesson?: Lesson) => void }) {
  const { me } = useSession();
  const [day, setDay] = useState(() => openingDay(today(me.school.timezone)));
  const rows = rowsOf(lessons, slots);
  const days = [1, 2, 3, 4, 5, 6].filter((d) => d < 6 || onPick || lessons.some((l) => l.day === 6));
  const chosen = days.includes(day) ? day : 1;
  const cell = (d: number, r: Row, empty: ComponentChildren) => {
    const l = lessonAt(lessons, d, r);
    if (!onPick) return l ? <div class="lesson"><Body l={l} show={show} /></div> : empty;
    return l ? <button type="button" class="lesson" onClick={() => onPick(d, r, l)}><span class="sr-only">Modifier, {DAYS[d]!.toLowerCase()} à {hour(r.starts_at)} : </span><Body l={l} show={show} /></button>
      : <button type="button" class="lesson add" aria-label={`Ajouter un cours, ${DAYS[d]!.toLowerCase()} à ${hour(r.starts_at)}`} onClick={() => onPick(d, r)}><Plus size={17} aria-hidden /></button>;
  };
  const list = onPick ? rows : rowsOfDay(rows, lessons, chosen);
  return <div class="timetable">
    <h2 class="print-only">{me.school.name} · {title}</h2>
    <table class="week"><caption class="sr-only">{title}</caption><thead><tr><th scope="col">Heure</th>{days.map((d) => <th scope="col" key={d}>{DAYS[d]}</th>)}</tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key} class={r.kind}><th scope="row">{hour(r.starts_at)}<small>{hour(r.ends_at)}</small></th>{r.kind === 'pause' ? <td colSpan={days.length}>Pause</td> : days.map((d) => <td key={d}>{cell(d, r, <span class="sr-only">Libre</span>)}</td>)}</tr>)}</tbody></table>
    <div class="day-view">
      <div class="tabs days" role="group" aria-label="Jour de la semaine">{days.map((d) => <button type="button" key={d} class={d === chosen ? 'active' : ''} aria-pressed={d === chosen} title={DAYS[d]} onClick={() => setDay(d)}>{DAYS[d]!.slice(0, 3)}</button>)}</div>
      {list.length ? <ul>{list.map((r) => <li key={r.key} class={r.kind}><span class="hours">{hour(r.starts_at)}<small>{hour(r.ends_at)}</small></span>{r.kind === 'pause' ? <span class="muted">Pause</span> : cell(chosen, r, <span class="muted">Libre</span>)}</li>)}</ul> : <p class="muted">Pas de cours le {DAYS[chosen]!.toLowerCase()}.</p>}
    </div>
  </div>;
}

export const PrintButton = () => <Button variant="secondary" class="small no-print" icon={Printer} onClick={() => window.print()}>Imprimer</Button>;

/** Aperçu de la prochaine journée de cours, sur les pages d'accueil. */
export function NextLessons({ lessons, show, action }: { lessons: Lesson[]; show: Show; action: ComponentChildren }) {
  const { me } = useSession();
  const next = nextDay(lessons, today(me.school.timezone), clock(me.school.timezone));
  if (!next) return null;
  return <Panel title={`Cours · ${next.title}`} sub="Semaine habituelle, hors congés." action={action}>{next.lessons.map((l) => <div class="next-lesson" key={l.id}><span class="hours">{hour(l.starts_at)}<small>{hour(l.ends_at)}</small></span><span><b>{l.subject}</b><small>{who(l, show)}{l.room && ` · ${l.room}`}</small></span></div>)}</Panel>;
}
