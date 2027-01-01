import { useEffect, useState } from 'preact/hooks';
import { Plus } from 'lucide-preact';
import { Link, useLocation } from 'wouter-preact';
import { api, ApiError, post, useApi } from '../lib/api';
import { date, num, plural, readNumber, today } from '../lib/format';
import { useSession } from '../lib/session';
import { attempt, Button, Empty, Form, Input, Load, Modal, PageHead, Panel, Pill, Select, toast } from '../ui/kit';

interface Course { id: string; class_id: string; class_name: string; subject: string; teacher: string | null; assessments: number; drafts: number }
export function Courses() {
  const { me } = useSession();
  const courses = useApi<Course[]>('/courses');
  const classes = useApi<Array<{ id: string; name: string }>>('/classes');
  const [classId, setClassId] = useState('');
  return <>
    <PageHead eyebrow="Évaluation" title="Notes & bulletins">Encodez les notes par cours, puis consultez les résultats par classe.</PageHead>
    <Panel title="Résultats et bulletins par classe"><Load from={classes}>{(l) => l.length ? <div class="toolbar" style={{ margin: 0 }}>{l.map((c) => <Link key={c.id} class="btn secondary" href={`/notes/bulletins/${c.id}`}>{c.name}</Link>)}</div> : <p class="muted">Aucune classe.</p>}</Load></Panel>
    <Panel title={me.user.role === 'admin' ? 'Cours' : 'Mes cours'} action={classes.data && classes.data.length > 1 && <select class="btn secondary small" aria-label="Filtrer par classe" value={classId} onChange={(e) => setClassId(e.currentTarget.value)}><option value="">Toutes les classes</option>{classes.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}>
      <Load from={courses}>{(all) => { const l = all.filter((c) => !classId || c.class_id === classId); return l.length ? <div class="table-wrap cards"><table><thead><tr><th>Cours</th><th>Classe</th><th>Enseignant</th><th class="num">Évaluations</th><th /></tr></thead><tbody>{l.map((c) => <tr key={c.id}><td><Link href={`/notes/cours/${c.id}`}><b>{c.subject}</b></Link></td><td data-label="Classe">{c.class_name}</td><td data-label="Enseignant">{c.teacher ?? '—'}</td><td class="num" data-label="Évaluations">{c.assessments}</td><td class="actions">{c.drafts > 0 && <Pill tone="warn">{c.drafts} à publier</Pill>}</td></tr>)}</tbody></table></div> : <Empty title="Aucun cours">Les cours se programment dans chaque classe.</Empty>; }}</Load>
    </Panel>
  </>;
}

interface CourseData { id: string; classId: string; className: string; subject: string; maxPoints: number; periods: Array<{ id: string; label: string; term_label: string; locked: boolean }>; assessments: Array<{ id: string; title: string; period_id: string; max_score: number; given_on: string; published_at: string | null; graded: number; average: number | null }> }
export function CoursePage({ params }: { params: { id: string } }) {
  const { me } = useSession();
  const [, go] = useLocation();
  const c = useApi<CourseData>(`/courses/${params.id}`);
  const [adding, setAdding] = useState(false);
  return <Load from={c}>{(d) => { const open = d.periods.filter((p) => !p.locked); return <>
    <PageHead back="/notes" eyebrow={d.className} title={d.subject} action={open.length > 0 && <Button icon={Plus} onClick={() => setAdding(true)}>Nouvelle évaluation</Button>}>Maximum par période : {d.maxPoints} points.</PageHead>
    {d.assessments.length ? d.periods.filter((p) => d.assessments.some((a) => a.period_id === p.id)).map((p) => <Panel key={p.id} title={p.label} sub={p.term_label} action={p.locked && <Pill tone="info">Bulletin publié, notes verrouillées</Pill>}><div class="table-wrap cards"><table><thead><tr><th>Évaluation</th><th>Date</th><th class="num">Notes</th><th class="num">Moyenne</th><th>État</th></tr></thead><tbody>{d.assessments.filter((a) => a.period_id === p.id).map((a) => <tr key={a.id}><td><Link href={`/notes/evaluation/${a.id}`}><b>{a.title}</b></Link> <span class="muted">/{num(a.max_score, 2)}</span></td><td data-label="Date">{date(a.given_on)}</td><td class="num" data-label="Notes">{a.graded}</td><td class="num" data-label="Moyenne">{a.average === null ? '—' : `${num(a.average)}/20`}</td><td data-label="État"><Pill tone={a.published_at ? 'good' : 'warn'}>{a.published_at ? 'Publiée' : 'Brouillon'}</Pill></td></tr>)}</tbody></table></div></Panel>) : <Panel><Empty title="Aucune évaluation">Créez une interrogation, un devoir ou un examen pour commencer.</Empty></Panel>}
    {adding && <Modal title="Nouvelle évaluation" onClose={() => setAdding(false)}><Form submit="Créer et encoder" onCancel={() => setAdding(false)} onSubmit={async (v) => { const r = await post<{ id: string }>(`/courses/${d.id}/assessments`, { periodId: v.period, title: v.title, maxScore: readNumber(v.max!), givenOn: v.date }); go(`/notes/evaluation/${r.id}`); }}>
      <Input label="Titre" name="title" required minLength={2} maxLength={100} placeholder="ex. Interrogation 2" /><Select label="Période" name="period">{open.map((p) => <option key={p.id} value={p.id}>{p.label} ({p.term_label})</option>)}</Select><div class="row"><Input label="Notée sur" name="max" required inputMode="decimal" defaultValue="20" /><Input label="Date" name="date" type="date" required defaultValue={today(me.school.timezone)} /></div></Form></Modal>}
  </>; }}</Load>;
}

interface Assessment { id: string; courseId: string; title: string; maxScore: number; givenOn: string; publishedAt: string | null; version: number; locked: boolean; subject: string; className: string; periodLabel: string; students: Array<{ id: string; name: string; score: number | null; absent: boolean }> }
export function AssessmentPage({ params }: { params: { id: string } }) {
  const [, go] = useLocation();
  const a = useApi<Assessment>(`/assessments/${params.id}`);
  const [rows, setRows] = useState<Record<string, { score: string; absent: boolean }>>({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const data = a.data;
  useEffect(() => { if (data) { setRows(Object.fromEntries(data.students.map((s) => [s.id, { score: s.score === null ? '' : String(s.score).replace('.', ','), absent: s.absent }]))); setDirty(false); } }, [data]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const invalid = (v: string) => { const n = readNumber(v); return n !== null && (Number.isNaN(n) || n > (data?.maxScore ?? 0)); };
  const change = (id: string, c: Partial<{ score: string; absent: boolean }>) => { setDirty(true); setRows((r) => ({ ...r, [id]: { ...r[id]!, ...c } })); };
  const save = async () => {
    setBusy(true);
    const ok = await attempt(() => api('PUT', `/assessments/${params.id}/grades`, { baseVersion: data!.version, grades: Object.entries(rows).map(([studentId, r]) => ({ studentId, score: r.absent ? null : readNumber(r.score), absent: r.absent })) }), 'Notes enregistrées.');
    if (ok) await a.reload();
    setBusy(false);
  };
  const publish = (published: boolean) => void attempt(() => post(`/assessments/${params.id}/publish`, { published }), published ? 'Publié. Les familles sont prévenues dans l’application.' : 'Publication retirée.').then(() => a.reload());
  return <Load from={a}>{(d) => { const bad = Object.values(rows).filter((r) => !r.absent && invalid(r.score)).length; const filled = Object.values(rows).filter((r) => r.absent || r.score.trim()).length; return <>
    <PageHead back={`/notes/cours/${d.courseId}`} eyebrow={`${d.subject} · ${d.className} · ${d.periodLabel}`} title={d.title} action={!d.locked && <>{!d.publishedAt && <Button variant="danger" onClick={() => { if (confirm('Supprimer cette évaluation et ses notes ?')) void attempt(() => api('DELETE', `/assessments/${d.id}`), 'Évaluation supprimée.').then((ok) => { if (ok) go(`/notes/cours/${d.courseId}`); }); }}>Supprimer</Button>}<Button variant={d.publishedAt ? 'secondary' : 'primary'} disabled={dirty} onClick={() => publish(!d.publishedAt)}>{d.publishedAt ? 'Retirer la publication' : 'Publier aux familles'}</Button></>}>Notée sur {num(d.maxScore, 2)} · {date(d.givenOn)}</PageHead>
    {d.locked && <p class="alert info">Le bulletin de cette période est publié : les notes sont verrouillées.</p>}
    {d.publishedAt && !d.locked && <p class="alert warn">Notes déjà visibles par les familles. Toute modification est inscrite au journal.</p>}
    <Panel>{d.students.length ? <><ul class="roll">{d.students.map((s) => { const r = rows[s.id] ?? { score: '', absent: false }; return <li key={s.id} style={{ flexDirection: 'row', alignItems: 'center' }}><b style={{ flex: 1, minWidth: '140px' }}>{s.name}</b><label class="check" style={{ margin: 0 }}><input type="checkbox" checked={r.absent} disabled={d.locked} onChange={(e) => change(s.id, { absent: e.currentTarget.checked, ...(e.currentTarget.checked ? { score: '' } : {}) })} /><span>Absent</span></label><input class="score" inputMode="decimal" aria-label={`Note de ${s.name} sur ${d.maxScore}`} aria-invalid={!r.absent && invalid(r.score)} disabled={r.absent || d.locked} value={r.score} onInput={(e) => change(s.id, { score: e.currentTarget.value })} /></li>; })}</ul>
      {!d.locked && <div class="save-bar"><span class={bad ? 'error-text' : 'muted'}>{bad ? `${plural(bad, 'note')} invalide(s) : maximum ${num(d.maxScore, 2)}` : `${filled} sur ${d.students.length} renseignées${dirty ? ', non enregistrées' : ''}`}</span><Button busy={busy} disabled={!dirty || bad > 0} onClick={() => void save()}>Enregistrer les notes</Button></div>}</> : <Empty title="Aucun élève inscrit dans cette classe" />}</Panel>
  </>; }}</Load>;
}

interface ResultsData { className: string; termLabel: string; publishedAt: string | null; missing: number; students: Array<{ id: string; name: string; matricule: string; total: number; max: number; percent: number | null; rank: number | null; missing: number }> }
export function Results({ params }: { params: { id: string } }) {
  const { me } = useSession();
  const admin = me.user.role === 'admin';
  const [term, setTerm] = useState(1);
  const info = useApi<{ periods: Array<{ term_no: number; term_label: string }> }>(`/classes/${params.id}`);
  const r = useApi<ResultsData>(`/classes/${params.id}/results?term=${term}`);
  const [busy, setBusy] = useState(false);
  const terms = [...new Map(info.data?.periods.map((p) => [p.term_no, p.term_label]))];
  const publish = async (acceptMissing = false): Promise<void> => {
    setBusy(true);
    try {
      const res = await post<{ published: number }>(`/classes/${params.id}/reports`, { term, acceptMissing });
      toast(`${plural(res.published, 'bulletin publié', 'bulletins publiés')}.`);
      await r.reload();
    } catch (e) {
      if ((e as ApiError).code === 'notes_manquantes' && confirm(`${(e as Error).message}\nLes cases vides ne comptent pas dans le total.`)) return publish(true);
      if ((e as ApiError).code !== 'notes_manquantes') toast((e as Error).message, 'bad');
    } finally { setBusy(false); }
  };
  const withdraw = () => { if (confirm('Retirer ces bulletins ? Les familles ne les verront plus et les notes seront à nouveau modifiables.')) void attempt(() => api('DELETE', `/classes/${params.id}/reports/${term}`), 'Publication retirée.').then(() => r.reload()); };
  return <>
    <PageHead back="/notes" eyebrow="Résultats" title={r.data?.className ?? 'Classe'} action={admin && r.data && (r.data.publishedAt ? <Button variant="danger" onClick={withdraw}>Retirer la publication</Button> : <Button busy={busy} disabled={!r.data.students.some((s) => s.percent !== null)} onClick={() => void publish()}>Publier les bulletins</Button>)}>Pourcentage et place calculés à partir des notes encodées.</PageHead>
    <div class="tabs">{terms.map(([n, label]) => <button key={n} type="button" class={n === term ? 'active' : ''} aria-pressed={n === term} onClick={() => setTerm(n)}>{label}</button>)}</div>
    <Panel><Load from={r}>{(d) => <>
      {d.publishedAt ? <p class="alert good">Bulletins publiés le {date(d.publishedAt)}. Les notes de cette période sont verrouillées.</p> : d.missing > 0 && <p class="alert warn">{plural(d.missing, 'résultat manque', 'résultats manquent')} encore (un par élève, cours et période). Les cases vides ne pénalisent pas l’élève.</p>}
      {d.students.length ? <div class="table-wrap cards"><table><thead><tr><th>Élève</th><th class="num">Place</th><th class="num">Points</th><th class="num">Pourcentage</th><th class="num">Manquants</th></tr></thead><tbody>{[...d.students].sort((a, b) => (a.rank ?? 1e6) - (b.rank ?? 1e6)).map((s) => <tr key={s.id}><td><Link href={`/eleves/${s.id}`}><b>{s.name}</b></Link> <span class="muted">{s.matricule}</span></td><td class="num strong" data-label="Place">{s.rank ?? '—'}</td><td class="num" data-label="Points">{num(s.total)} / {num(s.max)}</td><td class="num strong" data-label="Pourcentage">{s.percent === null ? '—' : `${num(s.percent)} %`}</td><td class="num" data-label="Manquants">{s.missing || '0'}</td></tr>)}</tbody></table></div> : <Empty title="Aucun élève inscrit" />}
    </>}</Load></Panel>
  </>;
}
