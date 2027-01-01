import { useEffect, useState } from 'preact/hooks';
import { CalendarCheck, CalendarClock, ClipboardList, Smartphone, UserPlus, Wallet } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { post, useApi } from '../lib/api';
import { ATTENDANCE, capital, CATEGORIES, date, dateTime, dayMonth, METHODS, num, OPERATORS, plural, RELATIONS } from '../lib/format';
import { money, owed, type Balance } from '../lib/money';
import { useSession } from '../lib/session';
import type { ClassWeek } from '../lib/timetable';
import { Avatar, Button, Empty, Form, Input, Load, Loading, Modal, PageHead, Panel, Pill, Select, Stat } from '../ui/kit';
import { NextLessons, PrintButton, Week } from '../ui/week';
import { InvoiceState, PaidAmount, PaymentPill, RateNote, useCharge, type AccountData } from './finance';

interface Child { id: string; name: string; first_name: string; matricule: string; class_name: string | null; head_teacher: string | null; average: number | null; attendance_rate: number | null; absences: number; balance?: Balance }
interface Family { children: Child[]; pending: number; announcements: Array<{ id: string; title: string; body: string; category: string; created_at: string }>; events: Array<{ id: string; title: string; location: string | null; starts_at: string }> }
const CHOICE = 'edumanage.enfant';

export const EventRow = ({ e, tz, children }: { e: Family['events'][number]; tz: string; children?: preact.ComponentChildren }) => {
  const [d, m] = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: 'short', timeZone: tz }).format(new Date(e.starts_at)).split(' ');
  return <div class="notice"><span class="date-tile"><b>{d}</b><small>{m}</small></span><div><b>{e.title}</b><p>{capital(dayMonth(e.starts_at, tz))}{e.location && ` · ${e.location}`}</p></div>{children}</div>;
};

function LinkChild({ onClose }: { onClose: () => void }) {
  const [sent, setSent] = useState('');
  return <Modal title="Rattacher un enfant" onClose={onClose}>{sent ? <><p class="alert info">{sent}</p><div class="form-actions"><Button onClick={onClose}>Fermer</Button></div></> : <Form submit="Envoyer la demande" onCancel={onClose} onSubmit={async (v) => setSent((await post<{ message: string }>('/guardians/request', { matricule: v.matricule, birthDate: v.birth, relationship: v.relationship })).message)}><p>Le matricule figure sur les reçus et bulletins de l’école.</p><Input label="Matricule de l’élève" name="matricule" required placeholder="ELV-0001" autoCapitalize="characters" /><Input label="Date de naissance" name="birth" type="date" required /><Select label="Vous êtes" name="relationship">{Object.entries(RELATIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Form>}</Modal>;
}

function ChildNextLessons({ id }: { id: string }) {
  const week = useApi<ClassWeek>(`/students/${id}/timetable`, { offline: true });
  return week.data ? <NextLessons lessons={week.data.lessons} show="teacher" action={<Link href={`/enfant/${id}/horaire`}>Semaine</Link>} /> : null;
}

export function FamilyHome() {
  const { me } = useSession();
  const parent = me.user.role === 'parent';
  const data = useApi<Family>('/family', { offline: true });
  const [chosen, setChosen] = useState(() => { try { return sessionStorage.getItem(CHOICE) ?? ''; } catch { return ''; } });
  const [linking, setLinking] = useState(false);
  const choose = (id: string) => { setChosen(id); try { sessionStorage.setItem(CHOICE, id); } catch { /* sans conséquence */ } };
  return <>
    <PageHead eyebrow={parent ? 'Espace famille' : 'Espace élève'} title={`Bonjour, ${parent ? me.user.fullName : me.user.fullName.split(' ')[0]}`} action={parent && <Button variant="secondary" icon={UserPlus} onClick={() => setLinking(true)}>Rattacher un enfant</Button>}>{parent ? 'Retrouvez ici les informations scolaires de vos enfants.' : 'Retrouvez ici tes résultats, tes présences et les annonces de l’école.'}</PageHead>
    {linking && <LinkChild onClose={() => { setLinking(false); void data.reload(); }} />}
    <Load from={data}>{(d) => { const c = d.children.find((x) => x.id === chosen) ?? d.children[0]; return <>
      {d.pending > 0 && <p class="alert info">{plural(d.pending, 'demande')} de rattachement en cours de vérification par la direction.</p>}
      {!c ? <Panel><Empty title={parent ? 'Aucun enfant rattaché' : 'Dossier non disponible'}>{parent ? 'Demandez à la direction de vérifier votre lien, ou envoyez une demande avec le bouton ci-dessus.' : 'Adresse-toi à la direction de l’école.'}</Empty></Panel> : <>
        {(parent || d.children.length > 1) && <div class="children" role="group" aria-label="Choisir un enfant">{d.children.map((x) => <button type="button" key={x.id} class={`child ${x.id === c.id ? 'active' : ''}`} aria-pressed={x.id === c.id} onClick={() => choose(x.id)}><Avatar name={x.name} large /><span><b>{x.name}</b><small>{x.class_name ?? 'Sans classe'} · {x.matricule}</small></span></button>)}</div>}
        <div class="stats">
          <Stat label="Moyenne générale" icon={ClipboardList} tone="blue" value={num(c.average)} unit="/20"><Link href={`/enfant/${c.id}/resultats`}>Résultats et bulletins</Link></Stat>
          <Stat label="Présence" icon={CalendarCheck} tone="green" value={num(c.attendance_rate)} unit="%"><Link href={`/enfant/${c.id}/presences`}>{plural(c.absences, 'absence')} cette année</Link></Stat>
          {parent && <Stat label="Situation financière" icon={Wallet} tone="orange" value={(c.balance && owed(c.balance)) || 'À jour'}><Link href={`/enfant/${c.id}/frais`}>{c.balance && owed(c.balance) ? 'Solde à régler' : 'Voir les frais et reçus'}</Link></Stat>}
        </div></>}
      <div class="grid-main">
        <Panel title="Dernières informations" sub="Messages de l’établissement" action={<Link href="/communication">Tout voir</Link>}>{d.announcements.length ? d.announcements.map((n) => <div class="notice" key={n.id}><div><b>{n.title}</b><p>{n.body}</p><small>{CATEGORIES[n.category]} · {date(n.created_at)}</small></div></div>) : <p class="muted">Aucune annonce.</p>}</Panel>
        <div>{c && <ChildNextLessons key={c.id} id={c.id} />}<Panel title="Prochains rendez-vous" sub="À retenir">{d.events.length ? d.events.map((e) => <EventRow key={e.id} e={e} tz={me.school.timezone} />) : <p class="muted">Rien de prévu.</p>}</Panel></div>
      </div></>; }}</Load>
  </>;
}

interface Grades { average: number | null; grades: Array<{ id: string; subject: string; title: string; given_on: string; max_score: number; score: number | null; absent: boolean; period: string }>; reports: Array<{ id: string; term_label: string; year: string; percent: number | null; rank: number | null; class_size: number }> }
function GradesTab({ id }: { id: string }) {
  const data = useApi<Grades>(`/students/${id}/grades`, { offline: true });
  return <Load from={data}>{(d) => <>
    <Panel title="Bulletins">{d.reports.length ? d.reports.map((r) => <Link key={r.id} class="quick" href={`/bulletin/${id}/${r.id}`}><span class="tile blue"><ClipboardList size={17} /></span><span><b>Bulletin du {r.term_label}</b><small>{r.year}{r.percent !== null && ` · ${num(r.percent)} % · ${r.rank}e place sur ${r.class_size}`.replace(' 1e place', ' 1re place')}</small></span></Link>) : <p class="muted">Aucun bulletin publié pour le moment.</p>}</Panel>
    <Panel title="Notes publiées" sub={d.average === null ? undefined : `Moyenne générale : ${num(d.average)}/20`}>{d.grades.length ? <div class="table-wrap cards"><table><thead><tr><th>Matière</th><th>Évaluation</th><th>Date</th><th class="num">Note</th></tr></thead><tbody>{d.grades.map((g) => <tr key={g.id}><td><b>{g.subject}</b></td><td data-label="Évaluation">{g.title} <span class="muted">({g.period})</span></td><td data-label="Date">{date(g.given_on)}</td><td class="num strong" data-label="Note">{g.absent ? 'Absent' : `${num(g.score, 2)}/${num(g.max_score, 2)}`}</td></tr>)}</tbody></table></div> : <Empty title="Aucune note publiée" />}</Panel>
  </>}</Load>;
}

function AttendanceTab({ id }: { id: string }) {
  const data = useApi<{ summary: { days: number; present: number; late: number; absent: number; excused: number; rate: number | null }; incidents: Array<{ day: string; status: string; note: string | null }> }>(`/students/${id}/attendance`, { offline: true });
  return <Load from={data}>{(d) => <Panel title="Présences de l’année" sub={d.summary.days ? `${num(d.summary.rate)} % de présence sur ${plural(d.summary.days, 'jour')} d’appel` : undefined}>
    {d.summary.days > 0 && <p class="toolbar"><Pill tone="bad">{plural(d.summary.absent, 'absence')}</Pill><Pill tone="warn">{plural(d.summary.late, 'retard')}</Pill><Pill tone="info">{plural(d.summary.excused, 'absence excusée', 'absences excusées')}</Pill></p>}
    {d.incidents.length ? <table><tbody>{d.incidents.map((i) => <tr key={i.day}><td>{date(i.day)}{i.note && <><br /><span class="muted">{i.note}</span></>}</td><td class="num"><Pill tone={ATTENDANCE[i.status]!.tone}>{ATTENDANCE[i.status]!.label}</Pill></td></tr>)}</tbody></table> : <Empty title={d.summary.days ? 'Aucune absence ni retard' : 'Aucun appel enregistré'} icon={CalendarCheck} />}
  </Panel>}</Load>;
}

/** Paiement Mobile Money : suit l'état réel donné par le serveur, sans jamais le supposer. */
function MobileMoney({ student, onClose, onRateChanged }: { student: AccountData; onClose: () => void; onRateChanged: () => void }) {
  const { me } = useSession();
  const [key] = useState(() => crypto.randomUUID());
  const [id, setId] = useState<string | null>(null);
  const charge = useCharge(student, onRateChanged);
  const p = useApi<{ id: string; status: string; receipt_no: string | null; failure_reason: string | null }>(id ? `/payments/${id}` : null, { every: 4000 });
  const s = p.data?.status;
  return <Modal title="Payer par Mobile Money" onClose={onClose}>
    {me.payments.simulated && <p class="alert warn"><b>Simulation.</b> Aucun argent réel ne circule et aucun opérateur n’est contacté.</p>}
    {!id ? <Form submit="Demander le paiement" onCancel={onClose} onSubmit={(v) => charge.send(async (body) => setId((await post<{ id: string }>('/payments/mobile-money', { ...body, phone: v.phone, operator: v.operator, idempotencyKey: key })).id))}>
      <p>{student.name} · Solde dû : <b>{owed(student.balance)}</b></p>
      <Select label="Opérateur" name="operator">{Object.entries(OPERATORS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select><Input label="Numéro à débiter" name="phone" type="tel" required placeholder="081 234 56 78" />{charge.fields('Montant')}
    </Form> : <div aria-live="polite">
      {!s || s === 'en_attente' ? <><p class="alert info">Demande envoyée. Confirmez sur votre téléphone. Cette page se met à jour toute seule ; vous pouvez aussi la fermer, vous serez prévenu(e) dans l’application.</p><Loading /></> : s === 'confirme' ? <p class="alert good">Paiement confirmé{me.payments.simulated && ' (simulation)'}. Reçu {p.data!.receipt_no}.</p> : <p class="alert bad">Paiement non abouti. {p.data!.failure_reason} Rien n’a été ajouté à votre compte.</p>}
      <div class="form-actions"><Button variant="secondary" onClick={onClose}>Fermer</Button>{s === 'confirme' && <Link class="btn primary" href={`/recu/${id}`}>Voir le reçu</Link>}</div>
    </div>}
  </Modal>;
}

function FeesTab({ id }: { id: string }) {
  const { me } = useSession();
  const data = useApi<AccountData>(`/students/${id}/account`, { offline: true });
  const [paying, setPaying] = useState(false);
  return <Load from={data}>{(d) => { const due = owed(d.balance); return <>
    <Panel title={due ? `Solde dû : ${due}` : 'Aucun solde dû'} action={me.payments.mobileMoney && due && <Button icon={Smartphone} onClick={() => setPaying(true)}>Payer</Button>}>
      <RateNote d={d} />
      {!me.payments.mobileMoney && due && <p class="alert info">Le paiement en ligne n’est pas encore activé. Réglez à la caisse ou à la banque de l’école.</p>}
      {d.invoices.length ? <div class="table-wrap cards"><table><thead><tr><th>Frais</th><th>Échéance</th><th class="num">Montant</th><th class="num">Payé</th><th>État</th></tr></thead><tbody>{d.invoices.map((i) => <tr key={i.id}><td><b>{i.label}</b>{i.discount > 0 && <span class="muted"> · Remise {money(i.discount, i.currency)}</span>}</td><td data-label="Échéance">{date(i.due_on)}</td><td class="num" data-label="Montant">{money(i.amount - i.discount, i.currency)}</td><td class="num" data-label="Payé">{money(i.paid, i.currency)}</td><td data-label="État"><InvoiceState i={i} /></td></tr>)}</tbody></table></div> : <Empty title="Aucun frais facturé" />}
    </Panel>
    <Panel title="Paiements et reçus">{d.payments.length ? <div class="table-wrap cards"><table><thead><tr><th>Date</th><th>Mode</th><th class="num">Montant</th><th>État</th><th>Reçu</th></tr></thead><tbody>{d.payments.map((p) => <tr key={p.id}><td>{dateTime(p.created_at)}</td><td data-label="Mode">{METHODS[p.method]}</td><td class="num strong" data-label="Montant"><PaidAmount p={p} /></td><td data-label="État"><PaymentPill p={p} /></td><td data-label="Reçu">{p.receipt_no ? <Link href={`/recu/${p.id}`}>{p.receipt_no}</Link> : (p.failure_reason ?? '—')}</td></tr>)}</tbody></table></div> : <Empty title="Aucun paiement" />}</Panel>
    {paying && <MobileMoney student={d} onRateChanged={() => void data.reload()} onClose={() => { setPaying(false); void data.reload(); }} />}
  </>; }}</Load>;
}

function TimetableTab({ id }: { id: string }) {
  const { me } = useSession();
  const data = useApi<ClassWeek>(`/students/${id}/timetable`, { offline: true });
  return <Load from={data}>{(d) => <Panel title="Semaine" sub={d.published_at ? `${d.name} · publié le ${date(d.published_at)}` : undefined} action={d.lessons.length > 0 && <PrintButton />}>{d.lessons.length ? <Week lessons={d.lessons} slots={d.slots} show="teacher" title={`Emploi du temps · ${d.name}`} /> : <Empty title="Emploi du temps pas encore publié" icon={CalendarClock}>{me.user.role === 'parent' ? 'Vous serez prévenu(e) dans l’application quand l’école le publiera.' : 'Tu seras prévenu(e) dans l’application quand l’école le publiera.'}</Empty>}</Panel>}</Load>;
}

export function ChildPage({ params }: { params: { id: string; tab: string } }) {
  const { me } = useSession();
  const family = useApi<Family>('/family', { offline: true });
  const child = family.data?.children.find((c) => c.id === params.id);
  useEffect(() => { try { sessionStorage.setItem(CHOICE, params.id); } catch { /* sans conséquence */ } }, [params.id]);
  const tabs = [['resultats', 'Résultats'], ['presences', 'Présences'], ['horaire', 'Horaire'], ...(me.user.role === 'parent' ? [['frais', 'Frais']] : [])] as Array<[string, string]>;
  return <>
    <PageHead back="/" eyebrow={child?.class_name ?? undefined} title={child?.name ?? 'Dossier'}>{child?.head_teacher && `Titulaire : ${child.head_teacher}`}</PageHead>
    <nav class="tabs" aria-label="Rubriques">{tabs.map(([k, l]) => <Link key={k} replace href={`/enfant/${params.id}/${k}`} class={params.tab === k ? 'active' : ''} aria-current={params.tab === k ? 'page' : undefined}>{l}</Link>)}</nav>
    {params.tab === 'presences' ? <AttendanceTab id={params.id} /> : params.tab === 'horaire' ? <TimetableTab id={params.id} /> : params.tab === 'frais' && me.user.role === 'parent' ? <FeesTab id={params.id} /> : <GradesTab id={params.id} />}
  </>;
}
