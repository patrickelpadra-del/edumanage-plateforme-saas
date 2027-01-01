import { useState } from 'preact/hooks';
import { CalendarClock, Plus, X } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { api, post, useApi } from '../lib/api';
import { CYCLES, date, plural } from '../lib/format';
import { useSession } from '../lib/session';
import { DAYS, followingSlot, hour, overlap, proposeDay, span, type ClassWeek, type Draft, type Lesson, type Row, type Slot } from '../lib/timetable';
import { attempt, Button, Empty, Form, Input, Load, Modal, orNull, PageHead, Panel, Pill, Select, toast } from '../ui/kit';
import { PrintButton, Week } from '../ui/week';

interface ClassState { id: string; name: string; cycle: string; published_at: string | null; changed_at: string | null; lessons: number; courses: number; unplaced: number }
type SchoolSlot = Slot & { cycle: string; lessons: number };
interface Overview { classes: ClassState[]; slots: SchoolSlot[] }
interface Course { id: string; subject: string; teacher_id: string | null; teacher: string | null }
type Editable = ClassWeek & { changed_at?: string | null; courses?: Course[]; busy?: Array<{ teacher_id: string; day: number; starts_at: string; ends_at: string; class_name: string }> };

const State = ({ c }: { c: { published_at: string | null; changed_at?: string | null } }) => (c.published_at ? c.changed_at ? <Pill tone="warn">Modifié, non annoncé</Pill> : <Pill tone="good">Publié</Pill> : <Pill tone="">Brouillon</Pill>);

/** Heures d'un cycle : une proposition à ajuster, plutôt qu'une longue saisie sur téléphone. */
function HoursForm({ cycle, slots, onClose, onSaved }: { cycle: string; slots: SchoolSlot[]; onClose: () => void; onSaved: () => void }) {
  const [day, setDay] = useState<Draft[]>(() => slots.map((s) => ({ id: s.id, startsAt: s.starts_at, endsAt: s.ends_at, kind: s.kind })));
  const title = `Heures · ${CYCLES[cycle]}`;
  if (!day.length) return <Modal title={title} onClose={onClose}><Form submit="Proposer une journée" onCancel={onClose} onSubmit={async (v) => {
    const proposal = proposeDay({ start: v.start!, length: Number(v.length), count: Number(v.count), breakAfter: Number(v.after), breakLength: Number(v.pause) });
    if (!proposal) throw new Error('Cette journée dépasse minuit. Réduisez le nombre ou la durée des cours.');
    setDay(proposal);
  }}>
    <p>Indiquez le rythme habituel. Vous pourrez ajuster chaque heure ensuite.</p>
    <div class="row"><Input label="Début des cours" name="start" type="time" required defaultValue="07:30" /><Input label="Nombre de cours par jour" name="count" type="number" required min={1} max={12} defaultValue={6} /></div>
    <Input label="Durée d’un cours (minutes)" name="length" type="number" required min={15} max={180} defaultValue={cycle === 'secondaire' ? 50 : 45} />
    <div class="row"><Input label="Pause après le cours n°" name="after" type="number" required min={0} max={11} defaultValue={3} hint="0 : pas de pause." /><Input label="Durée de la pause (minutes)" name="pause" type="number" required min={5} max={120} defaultValue={20} /></div>
  </Form></Modal>;
  const set = (i: number, change: Partial<Draft>) => setDay(day.map((s, n) => (n === i ? { ...s, ...change } : s)));
  const next = followingSlot(day);
  return <Modal title={title} onClose={onClose}><Form submit="Enregistrer les heures" onCancel={onClose} onSubmit={async () => { await api('PUT', '/timetable/slots', { cycle, slots: day }); toast('Heures enregistrées.'); onSaved(); }}>
    <p>Les cours déjà placés suivent leur heure. Retirez-les de la semaine avant de supprimer une heure.</p>
    <ol class="hours-list">{day.map((s, i) => { const n = `ligne ${i + 1}`; return <li key={s.id ?? i}>
      <input type="time" required value={s.startsAt} aria-label={`Début, ${n}`} onInput={(e) => set(i, { startsAt: e.currentTarget.value })} />
      <input type="time" required value={s.endsAt} aria-label={`Fin, ${n}`} onInput={(e) => set(i, { endsAt: e.currentTarget.value })} />
      <select aria-label={`Type, ${n}`} value={s.kind} onChange={(e) => set(i, { kind: e.currentTarget.value as Draft['kind'] })}><option value="cours">Cours</option><option value="pause">Pause</option></select>
      <button type="button" class="icon-btn" aria-label={`Supprimer, ${n}`} disabled={day.length === 1} onClick={() => setDay(day.filter((_, k) => k !== i))}><X size={18} /></button>
    </li>; })}</ol>
    {next && day.length < 20 && <Button variant="secondary" class="small" icon={Plus} onClick={() => setDay([...day, next])}>Ajouter une heure</Button>}
  </Form></Modal>;
}

function SchoolTimetable() {
  const data = useApi<Overview>('/timetable');
  const [cycle, setCycle] = useState('');
  return <>
    <PageHead eyebrow="Organisation" title="Emploi du temps">Fixez les heures de cours, composez la semaine de chaque classe, puis publiez-la.</PageHead>
    <Load from={data}>{(d) => { const cycles = Object.keys(CYCLES).filter((c) => d.classes.some((x) => x.cycle === c)); return !d.classes.length ? <Panel><Empty title="Aucune classe cette année" icon={CalendarClock}>Créez d’abord l’année scolaire dans <Link href="/parametres">Paramètres</Link>, puis vos <Link href="/classes">classes</Link> et leurs cours.</Empty></Panel> : <>
      <Panel title="1. Heures de cours" sub="Elles peuvent différer d’un cycle à l’autre.">{cycles.map((c) => { const s = d.slots.filter((x) => x.cycle === c); const lessons = s.filter((x) => x.kind === 'cours').length; return <div class="notice" key={c}>
        <div><b>{CYCLES[c]}</b><p>{s.length ? `De ${hour(s[0]!.starts_at)} à ${hour(s[s.length - 1]!.ends_at)} · ${plural(lessons, 'cours', 'cours')} par jour` : 'Heures à définir'}</p></div>
        <Button variant={s.length ? 'secondary' : 'primary'} class="small" onClick={() => setCycle(c)}>{s.length ? 'Modifier' : 'Définir'}<span class="sr-only"> les heures · {CYCLES[c]}</span></Button></div>; })}</Panel>
      <Panel title="2. Semaine de chaque classe"><div class="table-wrap cards"><table><thead><tr><th>Classe</th><th>État</th><th class="num">Heures placées</th><th>À placer</th><th /></tr></thead><tbody>{d.classes.map((c) => <tr key={c.id}>
        <td><Link href={`/emploi-du-temps/${c.id}`}><b>{c.name}</b></Link></td><td data-label="État"><State c={c} /></td><td class="num" data-label="Heures placées">{c.lessons}</td>
        <td data-label="À placer">{!c.courses ? 'Aucun cours dans cette classe' : c.unplaced ? `${c.unplaced} cours sans heure` : 'Tous les cours ont une heure'}</td>
        <td class="actions"><Link class={`btn small ${c.lessons ? 'secondary' : 'primary'}`} href={`/emploi-du-temps/${c.id}`}>{c.lessons ? 'Ouvrir' : 'Composer'}</Link></td></tr>)}</tbody></table></div></Panel>
      {cycle && <HoursForm cycle={cycle} slots={d.slots.filter((s) => s.cycle === cycle)} onClose={() => setCycle('')} onSaved={() => { setCycle(''); void data.reload(); }} />}
    </>; }}</Load>
  </>;
}

function MyTimetable() {
  const mine = useApi<{ lessons: Lesson[] }>('/timetable/mine', { offline: true });
  const classes = useApi<Array<{ id: string; name: string }>>('/classes', { offline: true });
  return <>
    <PageHead eyebrow="Espace enseignant" title="Emploi du temps">Vos cours de la semaine, toutes classes réunies.</PageHead>
    <Load from={mine}>{(d) => <Panel title="Ma semaine" sub={d.lessons.length ? plural(d.lessons.length, 'heure') + ' de cours' : undefined} action={d.lessons.length > 0 && <PrintButton />}>{d.lessons.length ? <Week lessons={d.lessons} show="class_name" title="Mon emploi du temps" /> : <Empty title="Aucun cours publié" icon={CalendarClock}>Vos heures apparaîtront ici quand la direction publiera l’emploi du temps de vos classes.</Empty>}</Panel>}</Load>
    {classes.data && classes.data.length > 0 && <Panel title="Par classe" class="no-print"><div class="toolbar" style={{ margin: 0 }}>{classes.data.map((c) => <Link key={c.id} class="btn secondary small" href={`/emploi-du-temps/${c.id}`}>{c.name}</Link>)}</div></Panel>}
  </>;
}

export const Timetable = () => (useSession().me.user.role === 'admin' ? <SchoolTimetable /> : <MyTimetable />);

function LessonForm({ week, at, onClose, onSaved }: { week: Editable; at: { day: number; row: Row; lesson?: Lesson }; onClose: () => void; onSaved: () => void }) {
  const { day, row, lesson } = at;
  const elsewhere = (c: Course) => week.busy!.find((b) => b.teacher_id === c.teacher_id && b.day === day && overlap(b, row))?.class_name;
  return <Modal title={`${DAYS[day]}, ${span(row)}`} onClose={onClose}>
    {!week.courses!.length ? <Empty title="Aucun cours dans cette classe">Ajoutez d’abord les matières et leurs enseignants dans <Link href={`/classes/${week.id}`}>la fiche de la classe</Link>.</Empty> : <Form submit="Enregistrer" onCancel={onClose} onSubmit={async (v) => {
      const body = { courseId: v.course, room: orNull(v.room) };
      const { warning } = await (lesson ? api<{ warning: string | null }>('PATCH', `/lessons/${lesson.id}`, body) : post<{ warning: string | null }>(`/classes/${week.id}/lessons`, { ...body, slotId: row.slot, day }));
      toast(warning ?? 'Cours enregistré.', warning ? 'bad' : 'good'); onSaved();
    }}>
      <Select label="Cours" name="course" required hint="Un enseignant déjà pris à cette heure ne peut pas être choisi."><option value="">Choisir…</option>{week.courses!.map((c) => { const taken = elsewhere(c); return <option key={c.id} value={c.id} selected={c.id === lesson?.course_id} disabled={Boolean(taken)}>{c.subject} · {c.teacher ?? 'enseignant à désigner'}{taken && ` (pris en ${taken})`}</option>; })}</Select>
      <Input label="Salle (facultatif)" name="room" maxLength={40} defaultValue={lesson?.room ?? ''} />
      {lesson && <Button variant="danger" class="small" onClick={() => void attempt(() => api('DELETE', `/lessons/${lesson.id}`), 'Cours retiré de la semaine.').then((ok) => { if (ok) onSaved(); })}>Retirer de la semaine</Button>}
    </Form>}
  </Modal>;
}

export function ClassTimetable({ params }: { params: { id: string } }) {
  const { me } = useSession();
  const admin = me.user.role === 'admin';
  const data = useApi<Editable>(`/classes/${params.id}/timetable`, { offline: !admin });
  const [at, setAt] = useState<{ day: number; row: Row; lesson?: Lesson } | null>(null);
  const [busy, setBusy] = useState(false);
  const publish = async (published: boolean, success: string) => {
    setBusy(true);
    if (await attempt(() => post(`/classes/${params.id}/timetable/publish`, { published }), success)) await data.reload();
    setBusy(false);
  };
  return <Load from={data}>{(d) => <>
    <PageHead back="/emploi-du-temps" eyebrow="Emploi du temps" title={d.name!} action={admin && <Link class="btn secondary" href={`/classes/${d.id}`}>Fiche de la classe</Link>}>{d.published_at ? `Publié le ${date(d.published_at)}.` : admin ? 'Touchez une case pour y placer un cours.' : undefined}</PageHead>
    {admin && d.lessons.length > 0 && <Panel class="no-print"><div class="publish"><div><State c={d} /><p>{!d.published_at ? 'Vous seul voyez cette semaine. À la publication, les familles, les élèves et les enseignants concernés sont prévenus dans l’application.' : d.changed_at ? 'Les changements sont déjà visibles, mais personne n’a encore été prévenu.' : 'Visible par les familles, les élèves et les enseignants de la classe.'}</p></div>
      <div class="toolbar" style={{ margin: 0 }}>{d.published_at && <Button variant="ghost" class="small" disabled={busy} onClick={() => { if (confirm('Retirer cet emploi du temps ? Les familles et les enseignants ne le verront plus.')) void publish(false, 'Emploi du temps retiré.'); }}>Retirer la publication</Button>}{!d.published_at ? <Button busy={busy} onClick={() => void publish(true, 'Emploi du temps publié.')}>Publier</Button> : d.changed_at && <Button busy={busy} onClick={() => void publish(true, 'Changements annoncés.')}>Annoncer les changements</Button>}</div></div></Panel>}
    <Panel title="Semaine" action={d.lessons.length > 0 && <PrintButton />}>
      {admin && !d.slots.length ? <Empty title="Heures à définir" icon={CalendarClock}>Commencez par les heures de cours de ce cycle dans <Link href="/emploi-du-temps">Emploi du temps</Link>.</Empty>
        : !admin && !d.lessons.length ? <Empty title="Pas encore publié" icon={CalendarClock}>La direction n’a pas encore publié l’emploi du temps de cette classe.</Empty>
          : <Week lessons={d.lessons} slots={d.slots} show="teacher" title={`Emploi du temps · ${d.name}`} onPick={admin ? (day, row, lesson) => setAt({ day, row, ...(lesson ? { lesson } : {}) }) : undefined} />}
    </Panel>
    {admin && d.courses!.length > 0 && <Panel title="Heures par semaine" class="no-print">{d.courses!.map((c) => { const n = d.lessons.filter((l) => l.course_id === c.id).length; return <div class="notice" key={c.id}><div><b>{c.subject}</b> <span class="muted">{c.teacher ?? 'Enseignant à désigner'}</span></div>{n ? <span class="muted">{plural(n, 'heure')}</span> : <Pill tone="warn">À placer</Pill>}</div>; })}</Panel>}
    {at && <LessonForm week={d} at={at} onClose={() => setAt(null)} onSaved={() => { setAt(null); void data.reload(); }} />}
  </>}</Load>;
}
