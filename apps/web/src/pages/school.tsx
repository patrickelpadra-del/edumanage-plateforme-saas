import { useState } from 'preact/hooks';
import { Plus } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { api, post, useApi } from '../lib/api';
import { CYCLES, date, dateTime, plural, ROLE_LABELS } from '../lib/format';
import { money } from '../lib/money';
import { useSession } from '../lib/session';
import { attempt, Button, Check, Empty, Form, Input, Load, Modal, orNull, PageHead, Panel, Pill, Select, toast } from '../ui/kit';

interface ClassRow { id: string; name: string; option_name: string | null; cycle: string; capacity: number | null; head_teacher_id: string | null; head_teacher: string | null; students: number; subjects: number }
interface Teacher { id: string; full_name: string }
const useTeachers = (enabled: boolean) => useApi<{ items: Teacher[] }>(enabled ? '/users?role=teacher' : null).data?.items ?? [];

function ClassForm({ item, onClose, onSaved }: { item?: Omit<ClassRow, 'students' | 'subjects'>; onClose: () => void; onSaved: () => void }) {
  const teachers = useTeachers(true);
  return (
    <Modal title={item ? 'Modifier la classe' : 'Ajouter une classe'} onClose={onClose}>
      <Form submit="Enregistrer" onCancel={onClose} onSubmit={async (v) => {
        const body = { name: v.name, optionName: orNull(v.option), capacity: v.capacity ? Number(v.capacity) : null, headTeacherId: orNull(v.head) };
        await (item ? api('PATCH', `/classes/${item.id}`, body) : post('/classes', { ...body, cycle: v.cycle }));
        onSaved();
      }}>
        <Input label="Nom de la classe" name="name" required maxLength={60} placeholder="ex. 4e secondaire A" defaultValue={item?.name} />
        {!item && <Select label="Cycle" name="cycle" hint="Détermine le découpage : semestres au secondaire, trimestres ailleurs."><option value="primaire">Primaire</option><option value="secondaire">Secondaire</option><option value="maternelle">Maternelle</option></Select>}
        <div class="row"><Input label="Option ou section" name="option" maxLength={60} placeholder="ex. Scientifique" defaultValue={item?.option_name ?? ''} /><Input label="Capacité" name="capacity" type="number" min={1} max={300} defaultValue={item?.capacity ?? ''} /></div>
        <Select label="Titulaire" name="head" key={teachers.length}><option value="">À désigner</option>{teachers.map((t) => <option key={t.id} value={t.id} selected={t.id === item?.head_teacher_id}>{t.full_name}</option>)}</Select>
      </Form>
    </Modal>
  );
}

export function Classes() {
  const { me } = useSession();
  const admin = me.user.role === 'admin';
  const list = useApi<ClassRow[]>('/classes', { offline: true });
  const [adding, setAdding] = useState(false);
  return <>
    <PageHead eyebrow={me.year ? `Année ${me.year.label}` : 'Organisation'} title={admin ? 'Classes' : 'Mes classes'} action={admin && me.year && <Button icon={Plus} onClick={() => setAdding(true)}>Ajouter une classe</Button>}>Organisez les classes et les cours.</PageHead>
    {!me.year && admin && <p class="alert info">Créez d’abord l’année scolaire dans <Link href="/parametres">Paramètres</Link>.</p>}
    {adding && <ClassForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void list.reload(); }} />}
    <Panel><Load from={list}>{(d) => d.length ? <div class="table-wrap cards"><table><thead><tr><th>Classe</th><th>Cycle</th><th>Titulaire</th><th class="num">Effectif</th><th class="num">Cours</th></tr></thead><tbody>{d.map((c) => <tr key={c.id}><td><Link href={`/classes/${c.id}`}><b>{c.name}</b></Link>{c.option_name && <span class="muted"> · {c.option_name}</span>}</td><td data-label="Cycle">{CYCLES[c.cycle]}</td><td data-label="Titulaire">{c.head_teacher ?? '—'}</td><td class="num" data-label="Effectif">{c.students}{c.capacity ? ` / ${c.capacity}` : ''} {c.capacity && c.students > c.capacity ? <Pill tone="warn">Dépassé</Pill> : null}</td><td class="num" data-label="Cours">{c.subjects}</td></tr>)}</tbody></table></div> : <Empty title="Aucune classe">{admin ? 'Ajoutez votre première classe.' : 'La direction ne vous a pas encore attribué de classe.'}</Empty>}</Load></Panel>
  </>;
}

interface ClassDetail extends Omit<ClassRow, 'students' | 'subjects'> { students: Array<{ id: string; name: string; matricule: string }>; courses: Array<{ id: string; subject_id: string; subject: string; max_points: number; teacher_id: string | null; teacher: string | null }> }
export function ClassPage({ params }: { params: { id: string } }) {
  const { me } = useSession();
  const admin = me.user.role === 'admin';
  const c = useApi<ClassDetail>(`/classes/${params.id}`);
  const subjects = useApi<Array<{ id: string; name: string }>>(admin ? '/subjects' : null);
  const teachers = useTeachers(admin);
  const [dialog, setDialog] = useState<'edit' | 'course' | ClassDetail['courses'][number] | null>(null);
  const done = () => { setDialog(null); void c.reload(); };
  const course = typeof dialog === 'object' ? dialog : null;
  return <Load from={c}>{(d) => <>
    <PageHead back="/classes" eyebrow={CYCLES[d.cycle]} title={d.name} action={<>{admin && <Button variant="secondary" onClick={() => setDialog('edit')}>Modifier</Button>}<Link class="btn secondary" href={`/emploi-du-temps/${d.id}`}>Emploi du temps</Link><Link class="btn secondary" href={`/notes/bulletins/${d.id}`}>Résultats</Link><Link class="btn primary" href={`/presences/${d.id}`}>Faire l’appel</Link></>}>{plural(d.students.length, 'élève')} · Titulaire : {d.head_teacher ?? 'à désigner'}</PageHead>
    <div class="grid-2">
      <Panel title="Cours" action={admin && <Button variant="secondary" class="small" icon={Plus} onClick={() => setDialog('course')}>Ajouter</Button>}>
        {d.courses.length ? d.courses.map((k) => <div class="notice" key={k.id}><div><b>{k.subject}</b> <span class="muted">/ {k.max_points} points</span><p>{k.teacher ?? 'Enseignant à désigner'}</p></div>{admin && <div style={{ flex: 'none' }}><Button variant="ghost" class="small" onClick={() => setDialog(k)}>Modifier</Button><Button variant="ghost" class="small" onClick={() => { if (confirm(`Retirer ${k.subject} de cette classe ?`)) void attempt(() => api('DELETE', `/courses/${k.id}`), 'Cours retiré.').then(done); }}>Retirer</Button></div>}</div>) : <p class="muted">Aucun cours programmé.</p>}
      </Panel>
      <Panel title="Élèves">{d.students.length ? d.students.map((s, i) => <p key={s.id} style={{ padding: '6px 0' }}><span class="muted">{i + 1}.</span> <Link href={`/eleves/${s.id}`}>{s.name}</Link> <span class="muted">{s.matricule}</span></p>) : <p class="muted">Aucun élève inscrit. {admin && <>Inscrivez-les depuis <Link href="/eleves">Élèves</Link>.</>}</p>}</Panel>
    </div>
    {dialog === 'edit' && <ClassForm item={d} onClose={() => setDialog(null)} onSaved={done} />}
    {(dialog === 'course' || course) && <Modal title={course ? course.subject : 'Ajouter un cours'} onClose={() => setDialog(null)}><Form submit="Enregistrer" onCancel={() => setDialog(null)} onSubmit={async (v) => {
      const body = { teacherId: orNull(v.teacher), maxPoints: Number(v.max) };
      await (course ? api('PATCH', `/courses/${course.id}`, body) : post(`/classes/${d.id}/courses`, { ...body, subjectId: v.subject })); done();
    }}>
      {!course && <Select label="Matière" name="subject" required hint="Les matières se créent dans Paramètres."><option value="">Choisir…</option>{subjects.data?.filter((s) => !d.courses.some((k) => k.subject_id === s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>}
      <Select label="Enseignant" name="teacher"><option value="">À désigner</option>{teachers.map((t) => <option key={t.id} value={t.id} selected={t.id === course?.teacher_id}>{t.full_name}</option>)}</Select>
      <Input label="Maximum par période" name="max" type="number" required min={5} max={500} defaultValue={course?.max_points ?? 20} hint="L’examen compte double." />
    </Form></Modal>}
  </>}</Load>;
}

export function SettingsPage() {
  const { me, refresh } = useSession();
  const years = useApi<Array<{ id: string; label: string; starts_on: string; ends_on: string; is_current: boolean }>>('/years');
  const subjects = useApi<Array<{ id: string; name: string }>>('/subjects');
  const [adding, setAdding] = useState(false);
  const now = new Date();
  const start = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
  const s = me.school;
  return <>
    <PageHead eyebrow="Administration" title="Paramètres">Identité de l’école, année scolaire et matières.</PageHead>
    <div class="grid-2">
      <Panel title="Établissement" sub={`Code de connexion : ${s.code}`}>
        <Form submit="Enregistrer" onSubmit={async (v) => { await api('PATCH', '/school', { name: v.name, city: v.city, address: orNull(v.address), phone: orNull(v.phone), email: orNull(v.email), timezone: v.timezone }); await refresh(); toast('Informations enregistrées.'); }}>
          <Input label="Nom" name="name" required defaultValue={s.name} /><Input label="Ville" name="city" required defaultValue={s.city} /><Input label="Adresse" name="address" defaultValue={s.address ?? ''} hint="Figure sur les reçus et bulletins." />
          <div class="row"><Input label="Téléphone" name="phone" type="tel" defaultValue={s.phone ?? ''} /><Input label="E-mail" name="email" type="email" defaultValue={s.email ?? ''} /></div>
          <Select label="Fuseau horaire" name="timezone"><option value="Africa/Kinshasa" selected={s.timezone === 'Africa/Kinshasa'}>Kinshasa (UTC+1)</option><option value="Africa/Lubumbashi" selected={s.timezone === 'Africa/Lubumbashi'}>Lubumbashi (UTC+2)</option></Select>
        </Form>
      </Panel>
      <div>
        <Panel title="Années scolaires" action={<Button variant="secondary" class="small" icon={Plus} onClick={() => setAdding(true)}>Nouvelle année</Button>}>
          <Load from={years}>{(l) => l.length ? l.map((y) => <div class="notice" key={y.id}><div><b>{y.label}</b> {y.is_current && <Pill tone="good">En cours</Pill>}<p>Du {date(y.starts_on)} au {date(y.ends_on)}</p></div>{!y.is_current && <Button variant="ghost" class="small" onClick={() => { if (confirm(`Afficher l’année ${y.label} pour toute l’école ?`)) void attempt(() => post(`/years/${y.id}/activate`), 'Année activée.').then(async () => { await refresh(); await years.reload(); }); }}>Activer</Button>}</div>) : <p class="muted">Aucune année créée.</p>}</Load>
        </Panel>
        <Panel title="Matières">
          <Load from={subjects}>{(l) => <p class="toolbar">{l.length ? l.map((x) => <Pill key={x.id} tone="info">{x.name}</Pill>) : <span class="muted">Aucune matière.</span>}</p>}</Load>
          <Form submit="Ajouter la matière" onSubmit={async (v, form) => { await post('/subjects', { name: v.name }); form.reset(); await subjects.reload(); }}><Input label="Nouvelle matière" name="name" required maxLength={80} /></Form>
        </Panel>
        <Panel title="Services externes">
          <p style={{ marginBottom: '8px' }}>Notifications dans l’application : <Pill tone="good">Actives</Pill></p>
          <p style={{ marginBottom: '8px' }}>Notifications sur téléphone : {me.pushKey ? <Pill tone="good">Configurées</Pill> : <Pill tone="muted">Non configurées</Pill>}</p>
          <p style={{ marginBottom: '8px' }}>Mobile Money : {me.payments.simulated ? <Pill tone="warn">Simulation, aucun argent réel</Pill> : me.payments.mobileMoney ? <Pill tone="good">Actif</Pill> : <Pill tone="muted">Non connecté</Pill>}</p>
          <p>SMS et WhatsApp : <Pill tone="muted">Non connectés</Pill></p>
        </Panel>
      </div>
    </div>
    {adding && <Modal title="Nouvelle année scolaire" onClose={() => setAdding(false)}><Form submit="Créer et activer" onCancel={() => setAdding(false)} onSubmit={async (v) => {
      await post('/years', { label: v.label, startsOn: v.start, endsOn: v.end, copyClasses: v.copy === 'on' }); await refresh(); await years.reload(); setAdding(false); toast('Année créée.');
    }}><Input label="Libellé" name="label" required defaultValue={`${start}-${start + 1}`} /><div class="row"><Input label="Début" name="start" type="date" required defaultValue={`${start}-09-01`} /><Input label="Fin" name="end" type="date" required defaultValue={`${start + 1}-07-05`} /></div>{years.data?.length ? <Check name="copy" defaultChecked>Reprendre les classes, cours, enseignants et emplois du temps de l’année en cours (sans les élèves)</Check> : null}<p class="muted">Les périodes et examens sont créés automatiquement. La nouvelle année devient l’année affichée.</p></Form></Modal>}
  </>;
}

const ACTIONS: Record<string, string> = {
  'etablissement.creation': 'Création de l’établissement', 'etablissement.modification': 'Modification de l’établissement', 'annee.creation': 'Création d’une année scolaire', 'annee.activation': 'Changement d’année', 'classe.creation': 'Création d’une classe', 'classe.modification': 'Modification d’une classe', 'cours.modification': 'Modification d’un cours', 'cours.suppression': 'Retrait d’un cours',
  'eleve.creation': 'Création d’un élève', 'eleve.modification': 'Modification d’un élève', 'eleve.import': 'Import d’élèves', 'eleve.inscription': 'Inscription en classe', 'eleve.archivage': 'Archivage d’un élève', 'eleve.reactivation': 'Réactivation d’un élève', 'eleve.export': 'Export des données d’un élève', 'eleve.anonymisation': 'Anonymisation d’un élève',
  'parente.verification': 'Lien de parenté vérifié', 'parente.revocation': 'Lien de parenté retiré', 'compte.creation': 'Création d’un compte', 'compte.modification': 'Modification d’un compte', 'compte.lien_acces': 'Création d’un lien d’accès', 'compte.activation': 'Activation d’un compte', 'compte.mot_de_passe': 'Changement de mot de passe', 'compte.anonymisation': 'Anonymisation d’un compte', 'compte.mfa_activation': 'Double authentification activée', 'compte.mfa_desactivation': 'Double authentification désactivée', 'compte.mfa_reinitialisation': 'Double authentification retirée par la direction', 'compte.mfa_codes': 'Nouveaux codes de secours', 'compte.mfa_code_secours': 'Connexion avec un code de secours',
  'exploitant.lien_acces': 'Lien d’accès créé par EduManage', 'exploitant.mfa_reinitialisation': 'Double authentification retirée par EduManage',
  'horaire.heures': 'Heures de cours modifiées', 'horaire.publication': 'Emploi du temps publié', 'horaire.retrait': 'Emploi du temps retiré',
  'appel.modification': 'Modification d’un appel', 'note.publication': 'Publication de notes', 'note.retrait': 'Retrait de notes publiées', 'note.modification_apres_publication': 'Note modifiée après publication', 'evaluation.suppression': 'Suppression d’une évaluation', 'bulletin.publication': 'Publication de bulletins', 'bulletin.retrait': 'Retrait de bulletins',
  'frais.creation': 'Création de frais', 'frais.facturation': 'Facturation de nouveaux inscrits', 'facture.remise': 'Remise accordée', 'facture.annulation': 'Annulation d’une facture', 'paiement.enregistrement': 'Paiement enregistré', 'paiement.annulation': 'Paiement annulé', 'paiement.export': 'Export des paiements', 'paiement.montant_different': 'Montant Mobile Money différent', 'taux.modification': 'Taux du dollar fixé', 'annonce.publication': 'Annonce publiée', 'annonce.suppression': 'Annonce supprimée',
};
interface AuditRow { id: number; action: string; details: Record<string, unknown>; created_at: string; actor: string | null; actor_role: string | null }
export function AuditPage() {
  const [older, setOlder] = useState<AuditRow[]>([]);
  const [end, setEnd] = useState(false);
  const list = useApi<AuditRow[]>('/audit');
  const details = (d: Record<string, unknown>) => Object.entries(d).filter(([k, v]) => ['motif', 'libelle', 'nom', 'titre', 'matricule', 'recu', 'nombre', 'montant', 'montant_fc', 'taux', 'jour', 'periode'].includes(k) && v !== null).map(([k, v]) => (k === 'montant_fc' ? money(Number(v), 'CDF') : String(v))).join(' · ');
  return <>
    <PageHead eyebrow="Sécurité" title="Journal d’audit">Les opérations sensibles, dans l’ordre. Ce journal ne peut être ni modifié ni effacé depuis l’application.</PageHead>
    <Panel><Load from={list}>{(first) => { const rows = [...first, ...older]; return <><div class="table-wrap cards"><table><thead><tr><th>Opération</th><th>Date</th><th>Auteur</th><th>Détail</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td><b>{ACTIONS[r.action] ?? r.action}</b></td><td data-label="Date">{dateTime(r.created_at)}</td><td data-label="Auteur">{r.actor ?? 'Système'}{r.actor_role && ` (${ROLE_LABELS[r.actor_role]})`}</td><td data-label="Détail">{details(r.details)}</td></tr>)}</tbody></table></div>
      {first.length === 50 && !end && <div class="pager"><Button variant="secondary" onClick={() => void attempt(async () => { const next = await api<AuditRow[]>('GET', `/audit?before=${rows[rows.length - 1]!.id}`); setOlder([...older, ...next]); setEnd(next.length < 50); })}>Afficher les précédentes</Button></div>}</>; }}</Load></Panel>
  </>;
}
