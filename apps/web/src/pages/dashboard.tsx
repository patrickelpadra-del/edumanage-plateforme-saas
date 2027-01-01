import { useState } from 'preact/hooks';
import { CalendarCheck, ChevronRight, ClipboardList, GraduationCap, Presentation, ShieldAlert, UserPlus, Wallet } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { useApi } from '../lib/api';
import { capital, longDate, num, plural } from '../lib/format';
import { IN, moneyShort, SYMBOL } from '../lib/money';
import { useSession } from '../lib/session';
import { Button, Load, PageHead, Panel, Progress, Stat } from '../ui/kit';
import { RateLine } from '../ui/charts';
import type { Totals } from './finance';
import { StudentForm, StudentTable, type StudentRow } from './people';

interface Dashboard {
  setup: Record<'year' | 'classes' | 'teachers' | 'students' | 'fees', boolean>;
  students: { total: number; recent: number }; growth: Array<{ month: string; students: number }>; teachers: { total: number; on_leave: number };
  attendance: { today: number | null; week: number | null; classes: number; taken: number }; trend: Array<{ month: string; rate: number | null }>; weeks: Array<{ week: string; rate: number | null }>;
  finance: Totals[]; recent: StudentRow[]; pendingGuardians: number;
}
const month = (m: string) => new Intl.DateTimeFormat('fr-FR', { month: 'short', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));
const week = (d: string) => new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

const STEPS: Array<[keyof Dashboard['setup'], string, string]> = [
  ['year', 'Créer l’année scolaire', '/parametres'], ['teachers', 'Ajouter les enseignants', '/enseignants'], ['classes', 'Créer les classes et leurs cours', '/classes'], ['students', 'Inscrire ou importer les élèves', '/eleves'], ['fees', 'Définir les frais scolaires', '/finances'],
];

export function AdminHome() {
  const { me } = useSession();
  const data = useApi<Dashboard>('/dashboard');
  const [adding, setAdding] = useState(false);
  const [period, setPeriod] = useState<'trend' | 'weeks'>('trend');
  return (
    <>
      <PageHead eyebrow={capital(longDate(Date.now(), me.school.timezone))} title={`Bonjour, ${me.user.fullName.split(' ')[0]}`} action={<Button icon={UserPlus} onClick={() => setAdding(true)}>Ajouter un élève</Button>}>Voici ce qui se passe dans votre établissement aujourd’hui.</PageHead>
      {me.mfa?.available && !me.mfa.enabled && <p class="alert warn"><ShieldAlert size={16} aria-hidden /> Votre compte donne accès à toutes les données de l’école. <Link href="/compte">Activer la double authentification</Link></p>}
      {adding && <StudentForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void data.reload(); }} />}
      <Load from={data}>{(d) => {
        const todo = STEPS.filter(([k]) => !d.setup[k]);
        const points = (period === 'trend' ? d.trend.map((p) => ({ label: month(p.month), value: p.rate })) : d.weeks.map((p) => ({ label: week(p.week), value: p.rate }))).filter((p): p is { label: string; value: number } => p.value !== null);
        return <>
          {todo.length > 0 && <Panel title="Mettre votre école en route" sub={`${STEPS.length - todo.length} étape(s) sur ${STEPS.length} terminée(s)`}>{todo.map(([k, label, href], i) => <Link key={k} href={href} class="quick"><span class="tile blue">{STEPS.length - todo.length + i + 1}</span><span><b>{label}</b></span><ChevronRight size={18} /></Link>)}</Panel>}
          <div class="stats">
            <Stat label="Total des élèves" icon={GraduationCap} tone="blue" value={num(d.students.total, 0)}>{d.students.recent ? `${plural(d.students.recent, 'dossier')} créé${d.students.recent > 1 ? 's' : ''} en 30 jours` : 'Aucun nouveau dossier en 30 jours'}
              {d.growth.some((g) => g.students) && <div class="spark" role="img" aria-label={`Inscrits par mois : ${d.growth.map((g) => `${month(g.month)} ${g.students}`).join(', ')}`}>{d.growth.map((g) => <i key={g.month} title={`${month(g.month)} : ${plural(g.students, 'inscrit')}`} style={{ height: `${(g.students / Math.max(...d.growth.map((x) => x.students))) * 100}%` }} />)}</div>}</Stat>
            <Stat label="Enseignants" icon={Presentation} tone="purple" value={num(d.teachers.total, 0)}>{d.teachers.on_leave ? `${d.teachers.on_leave} en congé` : 'Aucun en congé'}</Stat>
            <Stat label="Présence aujourd’hui" icon={CalendarCheck} tone="green" value={d.attendance.today === null ? '—' : num(d.attendance.today)} unit={d.attendance.today === null ? undefined : '%'}>Appel fait dans {d.attendance.taken} classe(s) sur {d.attendance.classes}{d.attendance.week !== null && <><br />Cette semaine : {num(d.attendance.week)} %</>}{d.attendance.today !== null && <Progress value={d.attendance.today} tone="green" />}</Stat>
            {d.finance.map((t) => <Stat key={t.currency} label={d.finance.length > 1 ? `Frais encaissés ${IN[t.currency]}` : 'Frais encaissés'} icon={Wallet} tone="orange" value={moneyShort(t.collected, t.currency)} unit={SYMBOL[t.currency]}>Sur {moneyShort(t.expected, t.currency)} {SYMBOL[t.currency]} attendus<Progress value={t.expected ? (t.collected / t.expected) * 100 : 0} tone="orange" /></Stat>)}
          </div>
          {d.pendingGuardians > 0 && <p class="alert info">{plural(d.pendingGuardians, 'demande')} de rattachement à vérifier. <Link href="/familles">Examiner</Link></p>}
          <div class="grid-main">
            <Panel title="Taux de présence" sub={period === 'trend' ? 'Par mois, année en cours' : 'Par semaine, cinq dernières semaines'} action={<select aria-label="Période" class="btn secondary small" value={period} onChange={(e) => setPeriod(e.currentTarget.value as 'trend')}><option value="trend">Par mois</option><option value="weeks">Par semaine</option></select>}>
              {points.length > 1 ? <RateLine points={points} label="Taux de présence" /> : <p class="muted">Le graphique apparaîtra après quelques semaines d’appel.</p>}
            </Panel>
            <Panel title="Actions rapides" sub="Les tâches les plus courantes">
              <button type="button" class="quick" style={{ background: 'none', border: 0, borderBottom: '1px solid #eef2f7', width: '100%', textAlign: 'left' }} onClick={() => setAdding(true)}><span class="tile blue"><UserPlus size={17} /></span><span><b>Inscrire un élève</b><small>Ajouter un nouveau dossier</small></span><ChevronRight size={18} /></button>
              <Link href="/presences" class="quick"><span class="tile green"><CalendarCheck size={17} /></span><span><b>Faire l’appel</b><small>Enregistrer les présences</small></span><ChevronRight size={18} /></Link>
              <Link href="/notes" class="quick"><span class="tile purple"><ClipboardList size={17} /></span><span><b>Encoder les notes</b><small>Mettre à jour les résultats</small></span><ChevronRight size={18} /></Link>
              <Link href="/finances" class="quick"><span class="tile orange"><Wallet size={17} /></span><span><b>Enregistrer un paiement</b><small>Mettre à jour les frais</small></span><ChevronRight size={18} /></Link>
            </Panel>
          </div>
          <Panel title="Derniers dossiers créés" action={<Link href="/eleves">Voir tous les élèves</Link>}>{d.recent.length ? <StudentTable rows={d.recent} admin /> : <p class="muted">Aucun élève pour le moment.</p>}</Panel>
        </>;
      }}</Load>
    </>
  );
}
