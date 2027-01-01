import { useState } from 'preact/hooks';
import { FileUp, Link2, Search, UserPlus } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { api, post, useApi } from '../lib/api';
import { ATTENDANCE, date, num, phone, plural, RELATIONS, ROLE_LABELS } from '../lib/format';
import { owed, type Balance } from '../lib/money';
import { useSession } from '../lib/session';
import { AccessLink, attempt, Avatar, Button, Check, Empty, Form, Input, Load, Modal, orNull, PageHead, Pager, Panel, Pill, Select, toast, useDebounced } from '../ui/kit';

export interface StudentRow { id: string; matricule: string; name: string; class_name: string | null; average: number | null; today: string | null; balance?: Balance }
interface Page<T> { items: T[]; total: number; page: number; pageSize: number }
interface ClassRow { id: string; name: string }
type Access = { link: string; identifier?: string; expiresInDays: number };

export function StudentTable({ rows, admin }: { rows: StudentRow[]; admin: boolean }) {
  return (
    <div class="table-wrap cards"><table>
      <thead><tr><th>Élève</th><th>Classe</th><th>Présence du jour</th><th class="num">Moyenne</th>{admin && <th class="num">Solde dû</th>}</tr></thead>
      <tbody>{rows.map((s) => <tr key={s.id}>
        <td><Link href={`/eleves/${s.id}`} class="person"><Avatar name={s.name} /><span><b>{s.name}</b><small>{s.matricule}</small></span></Link></td>
        <td data-label="Classe">{s.class_name ?? <Pill tone="warn">Sans classe</Pill>}</td>
        <td data-label="Présence du jour">{s.today ? <Pill tone={ATTENDANCE[s.today]!.tone}>{ATTENDANCE[s.today]!.label}</Pill> : <span class="muted">Appel non fait</span>}</td>
        <td class="num strong" data-label="Moyenne">{s.average === null ? '—' : `${num(s.average)}/20`}</td>
        {admin && <td class="num" data-label="Solde dû">{s.balance && owed(s.balance) ? <span class="due">{owed(s.balance)}</span> : <Pill tone="good">À jour</Pill>}</td>}
      </tr>)}</tbody>
    </table></div>
  );
}

const SearchBox = ({ value, onInput, label }: { value: string; onInput: (v: string) => void; label: string }) => <label class="search grow"><Search size={18} aria-hidden /><input type="search" value={value} placeholder={label} aria-label={label} onInput={(e) => onInput(e.currentTarget.value)} /></label>;

interface Identity { id: string; last_name: string; middle_name: string | null; first_name: string; gender: string | null; birth_date: string | null; birth_place: string | null; address: string | null }
export function StudentForm({ student, onClose, onSaved }: { student?: Identity; onClose: () => void; onSaved: () => void }) {
  const classes = useApi<ClassRow[]>(student ? null : '/classes');
  return (
    <Modal title={student ? 'Modifier le dossier' : 'Ajouter un élève'} onClose={onClose}>
      <Form submit="Enregistrer" onCancel={onClose} onSubmit={async (v) => {
        const body = { lastName: v.last, middleName: orNull(v.middle), firstName: v.first, gender: orNull(v.gender), birthDate: orNull(v.birth), birthPlace: orNull(v.place), address: orNull(v.address) };
        if (student) await api('PATCH', `/students/${student.id}`, body);
        else { const r = await post<{ matricule: string }>('/students', { ...body, classId: orNull(v.classId) }); toast(`Dossier créé : ${r.matricule}`); }
        onSaved();
      }}>
        <div class="row"><Input label="Nom" name="last" required maxLength={60} defaultValue={student?.last_name} /><Input label="Postnom" name="middle" maxLength={60} defaultValue={student?.middle_name ?? ''} /><Input label="Prénom" name="first" required maxLength={60} defaultValue={student?.first_name} /></div>
        <div class="row"><Select label="Sexe" name="gender" defaultValue={student?.gender ?? ''}><option value="">Non précisé</option><option value="F" selected={student?.gender === 'F'}>Féminin</option><option value="M" selected={student?.gender === 'M'}>Masculin</option></Select><Input label="Date de naissance" name="birth" type="date" defaultValue={student?.birth_date ?? ''} /><Input label="Lieu de naissance" name="place" maxLength={80} defaultValue={student?.birth_place ?? ''} /></div>
        <Input label="Adresse" name="address" maxLength={200} defaultValue={student?.address ?? ''} />
        {!student && <Select label="Classe" name="classId" hint="Peut être choisie plus tard."><option value="">À préciser</option>{classes.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}
      </Form>
    </Modal>
  );
}

const SAMPLE = 'nom;postnom;prenom;sexe;date_naissance;classe;parent_nom;parent_telephone;parent_lien\n';
function ImportStudents({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [csv, setCsv] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ imported: number; valid: number; errors: Array<{ line: number; message: string }> } | null>(null);
  const send = async (dryRun: boolean) => {
    setBusy(true);
    await attempt(async () => {
      const r = await post<NonNullable<typeof result>>('/students/import', { csv, dryRun, guardiansVerified: verified });
      setResult(r);
      if (r.imported) { toast(`${plural(r.imported, 'élève importé', 'élèves importés')}.`); onDone(); }
    });
    setBusy(false);
  };
  return (
    <Modal title="Importer des élèves" onClose={onClose}>
      <p>Enregistrez votre liste Excel au format CSV avec ces colonnes : <b>nom, prenom, classe</b> (obligatoires), postnom, sexe, date_naissance, parent_nom, parent_telephone, parent_lien. Les classes doivent déjà exister.</p>
      <p><a download="modele-eleves.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent('\uFEFF' + SAMPLE)}`}>Télécharger le modèle</a></p>
      <Input label="Fichier CSV" type="file" accept=".csv,text/csv,text/plain" onChange={async (e) => {
        const file = e.currentTarget.files?.[0]; setResult(null);
        if (!file) return setCsv('');
        const bytes = await file.arrayBuffer();
        // Excel enregistre souvent en Windows-1252 plutôt qu'en UTF-8.
        try { setCsv(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { setCsv(new TextDecoder('windows-1252').decode(bytes)); }
      }} />
      <Check checked={verified} onChange={(e) => setVerified(e.currentTarget.checked)}>La direction a vérifié les liens de parenté de ce fichier. Sans cette case, chaque lien restera à confirmer.</Check>
      {result && (result.errors.length ? <div class="alert bad" role="alert"><b>Rien n’a été importé.</b> Corrigez ces lignes :<ul>{result.errors.slice(0, 12).map((e, i) => <li key={i}>Ligne {e.line} : {e.message}</li>)}</ul>{result.errors.length > 12 && `et ${result.errors.length - 12} autre(s).`}</div> : <p class="alert good">{plural(result.valid, 'ligne valide', 'lignes valides')}, prêtes à être importées.</p>)}
      <div class="form-actions"><Button variant="secondary" disabled={!csv} busy={busy} onClick={() => void send(true)}>Vérifier le fichier</Button><Button disabled={!result || result.errors.length > 0 || !result.valid} busy={busy} onClick={() => void send(false)}>Importer</Button></div>
    </Modal>
  );
}

export function Students() {
  const { me } = useSession();
  const admin = me.user.role === 'admin';
  const [q, setQ] = useState('');
  const [classId, setClassId] = useState('');
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<'add' | 'import' | null>(null);
  const search = useDebounced(q);
  const classes = useApi<ClassRow[]>('/classes');
  const list = useApi<Page<StudentRow>>(`/students?q=${encodeURIComponent(search)}&status=${status}&page=${page}${classId ? `&classId=${classId}` : ''}`);
  const filter = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };
  return (
    <>
      <PageHead eyebrow="Gestion pédagogique" title={admin ? 'Élèves' : 'Mes élèves'} action={admin && <><Button variant="secondary" icon={FileUp} onClick={() => setDialog('import')}>Importer</Button><Button icon={UserPlus} onClick={() => setDialog('add')}>Ajouter un élève</Button></>}>Gérez les dossiers et le suivi de vos élèves.</PageHead>
      {dialog === 'add' && <StudentForm onClose={() => setDialog(null)} onSaved={() => { setDialog(null); void list.reload(); }} />}
      {dialog === 'import' && <ImportStudents onClose={() => setDialog(null)} onDone={() => { setDialog(null); void list.reload(); }} />}
      <Panel>
        <div class="toolbar"><SearchBox value={q} onInput={filter(setQ)} label="Rechercher un élève, un matricule ou une classe" />
          <select aria-label="Classe" value={classId} onChange={(e) => filter(setClassId)(e.currentTarget.value)}><option value="">Toutes les classes</option>{classes.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          {admin && <select aria-label="État des dossiers" value={status} onChange={(e) => filter(setStatus)(e.currentTarget.value)}><option value="active">Dossiers actifs</option><option value="archived">Archivés</option></select>}</div>
        <Load from={list}>{(d) => d.items.length ? <><p class="muted">{plural(d.total, 'élève')}</p><StudentTable rows={d.items} admin={admin} /><Pager {...d} onPage={setPage} /></> : <Empty title="Aucun élève trouvé">{search || classId ? 'Modifiez votre recherche.' : admin ? 'Ajoutez un élève ou importez votre liste.' : 'Aucune classe ne vous est encore attribuée.'}</Empty>}</Load>
      </Panel>
    </>
  );
}

interface StudentDetail extends Identity {
  matricule: string; name: string; status: string; class_id: string | null; class_name: string | null; average: number | null; balance?: Balance; account_id?: string | null; account_status?: string | null;
  guardians: Array<{ id: string; parent_id: string; full_name: string; relationship: string; status: string; phone?: string; account_status?: string }>;
  history: Array<{ year: string; class_name: string; status: string; enrolled_on: string }>;
}
const LINK_STATUS: Record<string, [string, string]> = { verified: ['Vérifié', 'good'], pending: ['À vérifier', 'warn'] };
const ACCOUNT: Record<string, string> = { active: 'Compte actif', invited: 'Pas encore activé', disabled: 'Compte désactivé' };

export function StudentPage({ params }: { params: { id: string } }) {
  const { me } = useSession();
  const admin = me.user.role === 'admin';
  const s = useApi<StudentDetail>(`/students/${params.id}`);
  const attendance = useApi<{ summary: { rate: number | null; absent: number; late: number } }>(`/students/${params.id}/attendance`);
  const grades = useApi<{ grades: Array<{ id: string; subject: string; title: string; score: number | null; max_score: number; absent: boolean; given_on: string }>; reports: Array<{ id: string; term_label: string; year: string; percent: number | null }> }>(`/students/${params.id}/grades`);
  const classes = useApi<ClassRow[]>(admin ? '/classes' : null);
  const [dialog, setDialog] = useState<'edit' | 'guardian' | 'class' | 'anonymize' | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const done = () => { setDialog(null); void s.reload(); };
  const act = (fn: () => Promise<unknown>, ok?: string) => void attempt(fn, ok).then((r) => { if (r) done(); });
  const exportData = () => void attempt(async () => {
    const data = await api('GET', `/students/${params.id}/export`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `dossier-${s.data?.matricule}.json`; a.click(); URL.revokeObjectURL(a.href);
  });
  return <Load from={s}>{(d) => <>
    <PageHead back="/eleves" eyebrow={d.matricule} title={d.name} action={admin && d.status === 'active' && <><Button variant="secondary" onClick={() => setDialog('edit')}>Modifier</Button><Button variant="secondary" onClick={() => setDialog('class')}>{d.class_id ? 'Changer de classe' : 'Inscrire en classe'}</Button></>}>{d.class_name ?? 'Sans classe'}{d.birth_date && ` · Né(e) le ${date(d.birth_date)}`}</PageHead>
    {d.status !== 'active' && <p class="alert warn">{d.status === 'archived' ? 'Dossier archivé.' : 'Dossier anonymisé.'}</p>}
    <div class="stats">
      <article class="stat-card"><div class="stat-top">Moyenne générale</div><strong>{num(d.average)}<small>/20</small></strong></article>
      <article class="stat-card"><div class="stat-top">Présence</div><strong>{num(attendance.data?.summary.rate)}<small> %</small></strong><div class="stat-note">{attendance.data && `${plural(attendance.data.summary.absent, 'absence')}, ${plural(attendance.data.summary.late, 'retard')}`}</div></article>
      {admin && <article class="stat-card"><div class="stat-top">Solde dû</div><strong>{(d.balance && owed(d.balance)) || 'À jour'}</strong><div class="stat-note"><Link href={`/finances/${d.id}`}>Voir le compte</Link></div></article>}
    </div>
    <div class="grid-2">
      <Panel title="Responsables" action={admin && d.status === 'active' && <Button variant="secondary" class="small" icon={UserPlus} onClick={() => setDialog('guardian')}>Ajouter</Button>}>
        {d.guardians.length ? d.guardians.map((g) => <div class="notice" key={g.id}><Avatar name={g.full_name} /><div><b>{g.full_name}</b> <Pill tone={LINK_STATUS[g.status]![1]}>{LINK_STATUS[g.status]![0]}</Pill><p>{RELATIONS[g.relationship]}{g.phone && ` · ${phone(g.phone)}`}</p>{admin && <small>{ACCOUNT[g.account_status ?? 'invited']}</small>}
          {admin && <div class="toolbar" style={{ margin: '8px 0 0' }}>{g.status === 'pending' && <Button class="small" onClick={() => act(() => api('PATCH', `/guardians/${g.id}`, { status: 'verified' }), 'Lien confirmé.')}>Confirmer le lien</Button>}<Button variant="secondary" class="small" icon={Link2} onClick={() => void attempt(async () => setAccess(await post(`/users/${g.parent_id}/access-link`)))}>Lien d’accès</Button><Button variant="danger" class="small" onClick={() => { if (confirm(`Retirer à ${g.full_name} l’accès au dossier de ${d.name} ?`)) act(() => api('PATCH', `/guardians/${g.id}`, { status: 'revoked' }), 'Accès retiré.'); }}>Retirer</Button></div>}</div></div>) : <p class="muted">Aucun responsable rattaché.</p>}
      </Panel>
      <Panel title="Résultats récents">
        <Load from={grades}>{(g) => <>{g.reports.map((r) => <p key={r.id} style={{ marginBottom: '8px' }}><Link href={`/bulletin/${d.id}/${r.id}`}>Bulletin {r.term_label} {r.year}</Link>{r.percent !== null && ` · ${num(r.percent)} %`}</p>)}
          {g.grades.length ? <table><tbody>{g.grades.slice(0, 8).map((x) => <tr key={x.id}><td><b>{x.subject}</b><br /><span class="muted">{x.title} · {date(x.given_on)}</span></td><td class="num strong">{x.absent ? 'Absent' : `${num(x.score, 2)}/${num(x.max_score, 2)}`}</td></tr>)}</tbody></table> : <p class="muted">Aucune note encodée.</p>}</>}</Load>
      </Panel>
      {admin && <Panel title="Parcours">{d.history.length ? d.history.map((h, i) => <p key={i} class="muted">{h.year} · {h.class_name}{h.status !== 'active' && (h.status === 'transferred' ? ' (a changé de classe)' : ' (parti)')}</p>) : <p class="muted">Aucune inscription.</p>}</Panel>}
      {admin && <Panel title="Accès et données personnelles">
        <div class="toolbar">
          {d.status === 'active' && <Button variant="secondary" class="small" icon={Link2} onClick={() => void attempt(async () => { setAccess(await post(`/students/${d.id}/account`)); void s.reload(); })}>{d.account_id ? 'Nouveau lien pour l’élève' : 'Créer l’accès de l’élève'}</Button>}
          <Button variant="secondary" class="small" onClick={exportData}>Exporter les données</Button>
          {d.status === 'active' && <Button variant="danger" class="small" onClick={() => { if (confirm(`Archiver le dossier de ${d.name} ? L’élève quittera sa classe.`)) act(() => post(`/students/${d.id}/archive`, { archived: true }), 'Dossier archivé.'); }}>Archiver</Button>}
          {d.status === 'archived' && <><Button variant="secondary" class="small" onClick={() => act(() => post(`/students/${d.id}/archive`, { archived: false }), 'Dossier réactivé.')}>Réactiver</Button><Button variant="danger" class="small" onClick={() => setDialog('anonymize')}>Anonymiser</Button></>}
        </div>
        <p class="muted">{d.account_id ? `Espace élève : ${ACCOUNT[d.account_status ?? 'invited']!.toLowerCase()}.` : 'L’élève n’a pas encore d’accès personnel.'}</p>
      </Panel>}
    </div>
    {access && <AccessLink data={access} onClose={() => setAccess(null)} />}
    {dialog === 'edit' && <StudentForm student={d} onClose={() => setDialog(null)} onSaved={done} />}
    {dialog === 'class' && <Modal title="Choisir la classe" onClose={() => setDialog(null)}><Form submit="Enregistrer" onCancel={() => setDialog(null)} onSubmit={async (v) => { await post(`/students/${d.id}/enroll`, { classId: v.classId }); toast('Inscription enregistrée.'); done(); }}><Select label="Classe" name="classId" required><option value="">Choisir…</option>{classes.data?.filter((c) => c.id !== d.class_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><p class="muted">Les frais déjà facturés ne changent pas. Vérifiez le compte de l’élève si les montants diffèrent.</p></Form></Modal>}
    {dialog === 'guardian' && <Modal title="Ajouter un responsable" onClose={() => setDialog(null)}><Form submit="Ajouter" onCancel={() => setDialog(null)} onSubmit={async (v) => {
      const r = await post<{ existing: boolean }>(`/students/${d.id}/guardians`, { fullName: v.name, phone: v.phone, relationship: v.relationship, identityChecked: v.checked === 'on' });
      toast(r.existing ? 'Compte existant rattaché à cet élève.' : 'Responsable ajouté. Créez maintenant son lien d’accès.'); done();
    }}><Input label="Nom complet" name="name" required /><Input label="Téléphone" name="phone" type="tel" required placeholder="081 234 56 78" hint="Si ce numéro a déjà un compte dans l’école, il sera réutilisé." /><Select label="Lien de parenté" name="relationship">{Object.entries(RELATIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select><Check name="checked" required>J’ai vérifié l’identité de cette personne et son lien avec l’élève.</Check></Form></Modal>}
    {dialog === 'anonymize' && <Modal title="Anonymiser définitivement" onClose={() => setDialog(null)}><Form submit="Anonymiser" onCancel={() => setDialog(null)} onSubmit={async (v) => { await post(`/students/${d.id}/anonymize`, { confirmMatricule: v.matricule }); toast('Dossier anonymisé.'); done(); }}><p class="alert bad">Le nom, la naissance, l’adresse et les accès seront effacés. Les notes et paiements restent, sans identité. Cette action est irréversible.</p><Input label={`Saisissez le matricule ${d.matricule} pour confirmer`} name="matricule" required /></Form></Modal>}
  </>}</Load>;
}

// Comptes ---------------------------------------------------------------------
interface UserRow { id: string; full_name: string; phone: string | null; email: string | null; status: string; speciality: string | null; on_leave: boolean; mfa: boolean; roles: string[]; classes: string[]; children: string[] }

function UserForm({ user, role, onClose, onSaved }: { user?: UserRow; role: 'teacher' | 'parent' | 'admin'; onClose: () => void; onSaved: (a?: Access) => void }) {
  const teacher = role === 'teacher';
  return (
    <Modal title={user ? 'Modifier le compte' : teacher ? 'Ajouter un enseignant' : 'Ajouter un membre de la direction'} onClose={onClose}>
      <Form submit="Enregistrer" onCancel={onClose} onSubmit={async (v) => {
        const roles = ['admin', 'teacher', 'parent'].filter((r) => v[`role-${r}`] === 'on');
        if (!roles.length) throw new Error('Choisissez au moins un rôle.');
        const body = { fullName: v.name, phone: orNull(v.phone), email: orNull(v.email), roles, speciality: orNull(v.speciality) };
        if (user) { await api('PATCH', `/users/${user.id}`, { ...body, onLeave: v.leave === 'on' }); onSaved(); } else onSaved(await post<Access>('/users', body));
      }}>
        <Input label="Nom complet" name="name" required defaultValue={user?.full_name} />
        <div class="row"><Input label="Téléphone" name="phone" type="tel" placeholder="081 234 56 78" defaultValue={phone(user?.phone)} /><Input label="E-mail" name="email" type="email" defaultValue={user?.email ?? ''} /></div>
        <p class="muted" style={{ marginBottom: '12px' }}>L’un des deux est nécessaire pour se connecter.</p>
        {teacher && <Input label="Matière principale" name="speciality" defaultValue={user?.speciality ?? ''} />}
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend style={{ fontWeight: 600, fontSize: '14px', marginBottom: '8px' }}>Rôles</legend>{(['teacher', 'parent', 'admin'] as const).map((r) => <Check key={r} name={`role-${r}`} defaultChecked={user ? user.roles.includes(r) : r === role}>{ROLE_LABELS[r]}{r === 'admin' && ' : accès à toutes les données de l’école'}</Check>)}</fieldset>
        {user && teacher && <Check name="leave" defaultChecked={user.on_leave}>En congé ou absent de longue durée</Check>}
      </Form>
    </Modal>
  );
}

function Users({ role, label }: { role: 'teacher' | 'parent' | 'admin'; label: string }) {
  const { me } = useSession();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'mfa' | 'anonymize'; user: UserRow } | null>(null);
  const finish = (message: string) => { toast(message); setDialog(null); void list.reload(); };
  const list = useApi<Page<UserRow>>(`/users?role=${role}&q=${encodeURIComponent(useDebounced(q))}&page=${page}`);
  const teacher = role === 'teacher';
  return (
    <Panel>
      <div class="toolbar"><SearchBox value={q} onInput={(v) => { setQ(v); setPage(1); }} label={label} />{role !== 'parent' && <Button icon={UserPlus} onClick={() => setEditing('new')}>Ajouter</Button>}</div>
      <Load from={list}>{(d) => d.items.length ? <><div class="table-wrap cards"><table>
        <thead><tr><th>Nom</th>{teacher && <th>Matière</th>}<th>{teacher ? 'Classes' : role === 'parent' ? 'Enfants' : 'E-mail'}</th><th>Contact</th><th>Statut</th><th /></tr></thead>
        <tbody>{d.items.map((u) => <tr key={u.id}>
          <td><span class="person"><Avatar name={u.full_name} /><b>{u.full_name}</b></span></td>
          {teacher && <td data-label="Matière">{u.speciality ?? '—'}</td>}
          <td data-label={teacher ? 'Classes' : role === 'parent' ? 'Enfants' : 'E-mail'}>{(teacher ? u.classes.join(', ') : role === 'parent' ? u.children.join(', ') : u.email) || '—'}</td>
          <td data-label="Contact">{phone(u.phone) || u.email || '—'}</td>
          <td data-label="Statut"><Pill tone={u.status === 'disabled' ? 'bad' : u.on_leave ? 'warn' : u.status === 'active' ? 'good' : 'muted'}>{u.status === 'disabled' ? 'Désactivé' : u.on_leave ? 'En congé' : u.status === 'active' ? 'Actif' : 'À activer'}</Pill></td>
          <td class="actions"><Button variant="ghost" class="small" onClick={() => setEditing(u)}>Modifier</Button>{u.status !== 'disabled' && <Button variant="ghost" class="small" onClick={() => void attempt(async () => setAccess(await post(`/users/${u.id}/access-link`)))}>Lien d’accès</Button>}{u.id !== me.user.id && <Button variant="ghost" class="small" onClick={() => { const disabled = u.status !== 'disabled'; if (!disabled || confirm(`Désactiver le compte de ${u.full_name} ? Ses sessions seront fermées.`)) void attempt(() => api('PATCH', `/users/${u.id}`, { disabled }), disabled ? 'Compte désactivé.' : 'Compte réactivé.').then(() => list.reload()); }}>{u.status === 'disabled' ? 'Réactiver' : 'Désactiver'}</Button>}{u.mfa && u.id !== me.user.id && <Button variant="ghost" class="small" onClick={() => setDialog({ kind: 'mfa', user: u })}>Téléphone perdu</Button>}{u.status === 'disabled' && <Button variant="ghost" class="small" onClick={() => setDialog({ kind: 'anonymize', user: u })}>Anonymiser</Button>}</td>
        </tr>)}</tbody></table></div><Pager {...d} onPage={setPage} /></> : <Empty title="Aucun compte trouvé">{role === 'parent' ? 'Les parents s’ajoutent depuis la fiche de leur enfant.' : null}</Empty>}</Load>
      {editing && <UserForm user={editing === 'new' ? undefined : editing} role={role} onClose={() => setEditing(null)} onSaved={(a) => { setEditing(null); if (a) setAccess(a); void list.reload(); }} />}
      {access && <AccessLink data={access} onClose={() => setAccess(null)} />}
      {dialog?.kind === 'mfa' && <Modal title="Retirer la double authentification" onClose={() => setDialog(null)}><Form submit="Retirer" onCancel={() => setDialog(null)} onSubmit={async (v) => { await post(`/users/${dialog.user.id}/mfa/reset`, { password: v.password }); finish('Double authentification retirée.'); }}>
        <p class="alert warn">Vérifiez d’abord l’identité de {dialog.user.full_name} en personne ou par un appel : cette protection empêche justement un tiers d’entrer. La personne sera prévenue et pourra la réactiver.</p>
        <Input label="Votre mot de passe" name="password" type="password" required autoComplete="current-password" />
      </Form></Modal>}
      {dialog?.kind === 'anonymize' && <Modal title="Anonymiser définitivement" onClose={() => setDialog(null)}><Form submit="Anonymiser" onCancel={() => setDialog(null)} onSubmit={async (v) => { await post(`/users/${dialog.user.id}/anonymize`, { confirmName: v.confirm }); finish('Compte anonymisé.'); }}>
        <p class="alert bad">Le nom, les coordonnées, les accès et les liens avec les élèves seront effacés. Les notes, appels et paiements restent, sans nom. Le texte des messages envoyés est conservé. Cette action est irréversible.</p>
        <Input label={`Saisissez « ${dialog.user.full_name} » pour confirmer`} name="confirm" required autoComplete="off" />
      </Form></Modal>}
    </Panel>
  );
}

export const Teachers = () => <><PageHead eyebrow="Équipe" title="Enseignants">Gérez les membres de votre équipe pédagogique et de la direction.</PageHead><Users role="teacher" label="Rechercher un enseignant" /><h2 style={{ margin: '26px 0 12px' }}>Direction</h2><Users role="admin" label="Rechercher un membre de la direction" /></>;

export function Families() {
  const pending = useApi<Array<{ id: string; parent: string; phone: string | null; student: string; student_id: string; matricule: string; relationship: string; requested_at: string }>>('/guardians/pending');
  const decide = (id: string, status: string, ok: string) => void attempt(() => api('PATCH', `/guardians/${id}`, { status }), ok).then(() => pending.reload());
  return <>
    <PageHead eyebrow="Relations avec les familles" title="Familles">Vérifiez les liens de parenté et suivez les comptes des parents.</PageHead>
    <Load from={pending}>{(list) => list.length > 0 && <Panel title="Rattachements à vérifier" sub="Contrôlez l’identité du demandeur avant d’accepter.">{list.map((g) => <div class="notice" key={g.id}><Avatar name={g.parent} /><div><b>{g.parent}</b><p>{RELATIONS[g.relationship]} de <Link href={`/eleves/${g.student_id}`}>{g.student}</Link> ({g.matricule}) · {phone(g.phone)}</p><small>Demande du {date(g.requested_at)}</small><div class="toolbar" style={{ margin: '8px 0 0' }}><Button class="small" onClick={() => decide(g.id, 'verified', 'Lien confirmé.')}>Identité vérifiée, accepter</Button><Button variant="danger" class="small" onClick={() => decide(g.id, 'revoked', 'Demande refusée.')}>Refuser</Button></div></div></div>)}</Panel>}</Load>
    <Users role="parent" label="Rechercher un parent" />
  </>;
}
