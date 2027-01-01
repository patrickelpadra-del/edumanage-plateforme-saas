import { useEffect, useState } from 'preact/hooks';
import { BookOpen, CalendarCheck, ChevronRight, ClipboardList, RefreshCw } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { useApi } from '../lib/api';
import { ATTENDANCE, capital, dateTime, longDate, plural, today } from '../lib/format';
import { differences, outbox, pendingKey, sendAttendance, syncOutbox, useOutbox, type Pending, type ServerSheet } from '../lib/outbox';
import { useSession } from '../lib/session';
import type { Lesson } from '../lib/timetable';
import { Button, Empty, Load, PageHead, Panel, Pill, toast } from '../ui/kit';
import { NextLessons } from '../ui/week';

interface OverviewData { day: string; classes: Array<{ id: string; name: string; taken: boolean; taken_by: string | null; updated_at: string | null; students: number; present: number; absent: number; late: number; excused: number }> }

/** Appels en attente d'envoi : l'utilisateur voit tout et tranche les conflits lui-même. */
function PendingPanel() {
  const { me } = useSession();
  const items = useOutbox(me.user.id);
  const [busy, setBusy] = useState(false);
  if (!items.length) return null;
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  const sync = () => run(async () => {
    const n = await syncOutbox(me.user.id);
    const left = await outbox.list(me.user.id);
    toast(n ? `${plural(n, 'appel envoyé', 'appels envoyés')}.` : left.some((p) => p.state === 'pending') ? 'Pas encore de réseau. Vos appels restent enregistrés sur ce téléphone.' : 'Un choix est nécessaire ci-dessous.', n ? 'good' : 'bad');
  });
  const keepMine = (p: Pending) => run(async () => {
    const r = await sendAttendance({ ...p, baseVersion: p.server!.version });
    if (r.state === 'sent') { await outbox.remove(p.key); toast('Votre version a été enregistrée.'); }
    else if (r.state === 'conflict') await outbox.put({ ...p, server: r.server });
    else toast(r.state === 'rejected' ? r.message : 'Pas de réseau : réessayez plus tard.', 'bad');
  });
  return (
    <Panel title="Appels à envoyer" sub="Enregistrés sur ce téléphone, pas encore reçus par l’école." action={<Button class="small" icon={RefreshCw} busy={busy} onClick={() => void sync()}>Synchroniser</Button>}>
      {items.map((p) => <div class="notice" key={p.key}><div><b>{p.className}</b> <Pill tone={p.state === 'pending' ? 'warn' : 'bad'}>{p.state === 'pending' ? 'En attente' : p.state === 'conflict' ? 'Conflit' : 'Refusé'}</Pill><p>{capital(longDate(p.day))} · saisi {dateTime(p.savedAt)}</p>
        {p.state === 'conflict' && p.server && <><p class="alert warn">{p.server.takenBy ?? 'Une autre personne'} a modifié cet appel entre-temps. Choisissez la version à garder.</p>
          {differences(p).length > 0 && <table><thead><tr><th>Élève</th><th>Votre version</th><th>Version de l’école</th></tr></thead><tbody>{differences(p).map((d) => <tr key={d.id}><td>{d.name}</td><td>{ATTENDANCE[d.mine]!.label}</td><td>{d.theirs ? ATTENDANCE[d.theirs]!.label : '—'}</td></tr>)}</tbody></table>}
          <div class="toolbar" style={{ marginTop: '10px' }}><Button class="small" busy={busy} onClick={() => void keepMine(p)}>Garder ma version</Button><Button class="small" variant="secondary" onClick={() => void outbox.remove(p.key).then(() => toast('Version de l’école conservée.'))}>Garder celle de l’école</Button></div></>}
        {p.state === 'rejected' && <><p class="alert bad">{p.message}</p><Button class="small" variant="danger" onClick={() => { if (confirm('Supprimer cet appel non envoyé ?')) void outbox.remove(p.key); }}>Supprimer</Button></>}
      </div></div>)}
    </Panel>
  );
}

export function Overview() {
  const { me } = useSession();
  const now = today(me.school.timezone);
  const [day, setDay] = useState(now);
  const data = useApi<OverviewData>(`/attendance/overview?day=${day}`, { offline: true });
  return <>
    <PageHead eyebrow={capital(longDate(day))} title="Présences et absences">Suivez chaque jour la présence des élèves.</PageHead>
    <PendingPanel />
    <Panel>
      <div class="toolbar"><label class="muted" for="jour">Jour</label><input id="jour" type="date" value={day} max={now} onChange={(e) => { if (e.currentTarget.value) setDay(e.currentTarget.value); }} /></div>
      <Load from={data}>{(d) => d.classes.length ? <div class="table-wrap cards"><table><thead><tr><th>Classe</th><th>Appel</th><th class="num">Présents</th><th class="num">Absents</th><th class="num">Retards</th><th class="num">Excusés</th><th /></tr></thead><tbody>{d.classes.map((c) => <tr key={c.id}>
        <td><Link href={`/presences/${c.id}?jour=${day}`}><b>{c.name}</b></Link> <span class="muted">{plural(c.students, 'élève')}</span></td><td data-label="Appel">{c.taken ? <><Pill tone="good">Fait</Pill> <span class="muted">{c.taken_by}</span></> : <Pill tone="warn">À faire</Pill>}</td>
        <td class="num" data-label="Présents">{c.taken ? c.present : '—'}</td><td class="num" data-label="Absents">{c.taken ? c.absent : '—'}</td><td class="num" data-label="Retards">{c.taken ? c.late : '—'}</td><td class="num" data-label="Excusés">{c.taken ? c.excused : '—'}</td>
        <td class="actions"><Link class={`btn small ${c.taken ? 'secondary' : 'primary'}`} href={`/presences/${c.id}?jour=${day}`}>{c.taken ? 'Modifier' : 'Faire l’appel'}</Link></td></tr>)}</tbody></table></div> : <Empty title="Aucune classe" />}</Load>
    </Panel>
  </>;
}

type Marks = Record<string, { status: string; note: string }>;

export function RollCall({ params }: { params: { id: string } }) {
  const { me } = useSession();
  const day = new URLSearchParams(location.search).get('jour') ?? today(me.school.timezone);
  const key = pendingKey(me.user.id, params.id, day);
  const sheet = useApi<ServerSheet & { className: string }>(`/classes/${params.id}/attendance?day=${day}`, { offline: true });
  const [marks, setMarks] = useState<Marks | null>(null);
  const [base, setBase] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const data = sheet.data;

  // Une saisie en cours n'est jamais remplacée par une réponse tardive du réseau.
  useEffect(() => {
    if (!data || dirty) return;
    void outbox.get(key).then((saved) => {
      const local = new Map(saved?.records.map((r) => [r.studentId, r]));
      setConflict(saved?.state === 'conflict');
      setBase(saved?.baseVersion ?? data.version);
      setMarks((current) => (dirty ? current : Object.fromEntries(data.students.map((s) => [s.id, { status: local.get(s.id)?.status ?? s.status ?? '', note: local.get(s.id)?.note ?? s.note ?? '' }]))));
    });
  }, [data, dirty, key]);

  const mark = (id: string, change: Partial<{ status: string; note: string }>) => { setDirty(true); setMarks((m) => ({ ...m, [id]: { ...m![id]!, ...change } })); };
  const missing = marks ? Object.values(marks).filter((m) => !m.status).length : 0;

  const save = async () => {
    if (!data || !marks) return;
    setBusy(true);
    const records = Object.entries(marks).map(([studentId, m]) => ({ studentId, status: m.status, note: m.note.trim() || null }));
    const draft = { key, userId: me.user.id, classId: params.id, className: data.className, day, baseVersion: base, records, savedAt: Date.now() };
    const r = await sendAttendance(draft);
    try {
      if (r.state === 'sent') {
        await outbox.remove(key).catch(() => undefined);
        setDirty(false); toast('Appel enregistré.'); await sheet.reload();
      } else if (r.state === 'offline') {
        await outbox.put({ ...draft, state: 'pending' });
        setDirty(false); toast('Pas de réseau : appel gardé sur ce téléphone, à synchroniser.', 'bad');
      } else if (r.state === 'conflict') {
        await outbox.put({ ...draft, state: 'conflict', server: r.server });
        setConflict(true); setDirty(false);
      } else toast(r.message, 'bad');
    } catch { toast('Ce téléphone refuse l’enregistrement hors connexion. Gardez cette page ouverte et réessayez.', 'bad'); }
    setBusy(false);
  };

  return <Load from={sheet}>{(d) => <>
    <PageHead back="/presences" eyebrow={capital(longDate(day))} title={`Appel · ${d.className}`} action={marks && missing > 0 && d.students.length > 0 && <Button variant="secondary" onClick={() => { setDirty(true); setMarks(Object.fromEntries(Object.entries(marks).map(([k, m]) => [k, m.status ? m : { ...m, status: 'present' }]))); }}>Marquer les autres présents</Button>}>{d.takenBy ? `Dernier enregistrement par ${d.takenBy}.` : 'L’appel n’a pas encore été fait.'}</PageHead>
    {conflict && <PendingPanel />}
    <Panel>{!d.students.length ? <Empty title="Aucun élève inscrit dans cette classe" /> : marks && <>
      <ul class="roll">{d.students.map((s) => { const m = marks[s.id] ?? { status: '', note: '' }; return <li key={s.id}>
        <span class="person"><b>{s.name}</b></span>
        <div style={{ display: 'grid', gap: '6px' }}><div class="seg" role="radiogroup" aria-label={`Présence de ${s.name}`}>{Object.entries(ATTENDANCE).map(([k, v]) => <label key={k}><input type="radio" name={s.id} class={k} checked={m.status === k} onChange={() => mark(s.id, { status: k })} /><span>{v.label}</span></label>)}</div>
          {['absent', 'late', 'excused'].includes(m.status) && <input class="score" style={{ width: '100%', textAlign: 'left' }} aria-label={`Motif pour ${s.name}`} placeholder="Motif (facultatif)" maxLength={200} value={m.note} onInput={(e) => mark(s.id, { note: e.currentTarget.value })} />}</div>
      </li>; })}</ul>
      <div class="save-bar"><span class="muted">{missing ? `${plural(missing, 'élève')} sans statut` : dirty ? 'Modifications non enregistrées' : 'Appel complet'}</span><Button busy={busy} disabled={missing > 0 || !dirty} onClick={() => void save()}>Enregistrer l’appel</Button></div></>}</Panel>
  </>}</Load>;
}

export function TeacherHome() {
  const { me } = useSession();
  const data = useApi<OverviewData>('/attendance/overview', { offline: true });
  const courses = useApi<Array<{ id: string; class_name: string; subject: string; drafts: number }>>('/courses');
  const events = useApi<Array<{ id: string; title: string; starts_at: string; location: string | null }>>('/events', { offline: true });
  const week = useApi<{ lessons: Lesson[] }>('/timetable/mine', { offline: true });
  return <>
    <PageHead eyebrow={capital(longDate(Date.now(), me.school.timezone))} title={`Bonjour, ${me.user.fullName}`}>Votre journée en un coup d’œil.</PageHead>
    <PendingPanel />
    <div class="grid-main">
      <Panel title="Appel du jour"><Load from={data}>{(d) => d.classes.length ? d.classes.map((c) => <Link key={c.id} href={`/presences/${c.id}`} class="quick"><span class={`tile ${c.taken ? 'green' : 'orange'}`}><CalendarCheck size={17} /></span><span><b>{c.name}</b><small>{c.taken ? `Fait : ${plural(c.absent, 'absent')}, ${plural(c.late, 'retard')}` : `À faire · ${plural(c.students, 'élève')}`}</small></span><ChevronRight size={18} /></Link>) : <Empty title="Aucune classe attribuée" icon={BookOpen}>La direction doit vous attribuer un cours ou une classe.</Empty>}</Load></Panel>
      <div>
        {week.data && <NextLessons lessons={week.data.lessons} show="class_name" action={<Link href="/emploi-du-temps">Semaine</Link>} />}
        <Panel title="Mes cours"><Load from={courses}>{(l) => l.length ? l.map((c) => <Link key={c.id} href={`/notes/cours/${c.id}`} class="quick"><span class="tile purple"><ClipboardList size={17} /></span><span><b>{c.subject}</b><small>{c.class_name}{c.drafts > 0 && ` · ${c.drafts} évaluation(s) non publiée(s)`}</small></span><ChevronRight size={18} /></Link>) : <p class="muted">Aucun cours.</p>}</Load></Panel>
        {events.data && events.data.length > 0 && <Panel title="Prochains rendez-vous">{events.data.slice(0, 4).map((e) => <p key={e.id} style={{ padding: '6px 0' }}><b>{e.title}</b><br /><span class="muted">{dateTime(e.starts_at, me.school.timezone)}{e.location && ` · ${e.location}`}</span></p>)}</Panel>}
      </div>
    </div>
  </>;
}
