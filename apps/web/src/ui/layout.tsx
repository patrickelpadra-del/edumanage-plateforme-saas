import type { ComponentChildren, ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Bell, BookOpen, CalendarCheck, CalendarClock, ClipboardList, GraduationCap, Home, LogOut, Menu, MessageSquare, Presentation, ScrollText, Settings, UserRound, Users, Wallet, WifiOff } from 'lucide-preact';
import { Link, useLocation } from 'wouter-preact';
import { post, useApi } from '../lib/api';
import { capital, dateTime, longDate, plural, ROLE_LABELS, today } from '../lib/format';
import { syncOutbox, useOutbox } from '../lib/outbox';
import { useSession, type Role } from '../lib/session';
import { Avatar, Button, Loading, Pill, toast } from './kit';

interface Item { href: string; label: string; short?: string; icon: ComponentType<{ size?: number }>; badge?: 'messages' | 'guardians' }
const NAV: Record<Role, Item[]> = {
  admin: [
    { href: '/', label: 'Vue générale', short: 'Accueil', icon: Home }, { href: '/eleves', label: 'Élèves', icon: GraduationCap }, { href: '/presences', label: 'Présences', icon: CalendarCheck }, { href: '/finances', label: 'Frais scolaires', short: 'Frais', icon: Wallet },
    { href: '/familles', label: 'Familles', icon: Users, badge: 'guardians' }, { href: '/enseignants', label: 'Enseignants', icon: Presentation }, { href: '/classes', label: 'Classes', icon: BookOpen }, { href: '/emploi-du-temps', label: 'Emploi du temps', icon: CalendarClock }, { href: '/notes', label: 'Notes & bulletins', icon: ClipboardList },
    { href: '/communication', label: 'Communication', icon: MessageSquare, badge: 'messages' }, { href: '/parametres', label: 'Paramètres', icon: Settings }, { href: '/journal', label: 'Journal d’audit', icon: ScrollText },
  ],
  teacher: [
    { href: '/', label: 'Accueil', icon: Home }, { href: '/presences', label: 'Présences', icon: CalendarCheck }, { href: '/notes', label: 'Notes & bulletins', short: 'Notes', icon: ClipboardList },
    { href: '/communication', label: 'Communication', short: 'Messages', icon: MessageSquare, badge: 'messages' }, { href: '/emploi-du-temps', label: 'Emploi du temps', icon: CalendarClock }, { href: '/classes', label: 'Mes classes', icon: BookOpen }, { href: '/eleves', label: 'Mes élèves', icon: GraduationCap },
  ],
  parent: [{ href: '/', label: 'Mes enfants', icon: Home }, { href: '/communication', label: 'Communication', short: 'Messages', icon: MessageSquare, badge: 'messages' }, { href: '/compte', label: 'Mon compte', short: 'Compte', icon: UserRound }],
  student: [{ href: '/', label: 'Ma scolarité', icon: Home }, { href: '/communication', label: 'Annonces', icon: MessageSquare }, { href: '/compte', label: 'Mon compte', short: 'Compte', icon: UserRound }],
};

export const Logo = () => <img class="brand-mark" src="/icon.svg" alt="" width="37" height="37" />;

function Notifications({ unread, onRead }: { unread: number; onRead: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const list = useApi<{ items: Array<{ id: string; title: string; body: string; link: string | null; read_at: string | null; created_at: string }> }>(open ? '/notifications' : null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const read = (ids?: string[]) => void post('/notifications/read', ids ? { ids } : {}).then(onRead).catch(() => undefined);
  return (
    <div ref={box} style={{ position: 'relative' }}>
      <button type="button" class="icon-btn" aria-expanded={open} aria-label={unread ? `Notifications : ${plural(unread, 'non lue')}` : 'Notifications'} onClick={() => setOpen(!open)}><Bell size={19} />{unread > 0 && <i class="count">{Math.min(unread, 99)}</i>}</button>
      {open && <div class="popover">
        <div class="panel-head"><h2>Notifications</h2>{unread > 0 && <button type="button" class="link" onClick={() => { read(); setOpen(false); }}>Tout marquer comme lu</button>}</div>
        {!list.data ? (list.error ? <p class="muted">{list.error.message}</p> : <Loading />) : !list.data.items.length ? <p class="muted">Aucune notification pour le moment.</p> :
          list.data.items.map((n) => <Link key={n.id} href={n.link ?? '/'} class="notice" onClick={() => { setOpen(false); if (!n.read_at) read([n.id]); }}><div><b>{n.title}</b> {!n.read_at && <Pill tone="info">Nouveau</Pill>}<p>{n.body}</p><small>{dateTime(n.created_at)}</small></div></Link>)}
      </div>}
    </div>
  );
}

export function Layout({ children }: { children: ComponentChildren }) {
  const { me, refresh, logout } = useSession();
  const [path, go] = useLocation();
  const [open, setOpen] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const items = NAV[me.user.role];
  const badges = useApi<{ notifications: number; messages: number; guardians: number }>('/badges', { every: 60_000 });
  const pending = useOutbox(me.user.id);
  const active = (href: string) => (href === '/' ? path === '/' || path.startsWith('/enfant') : path.startsWith(href));
  const current = items.find((i) => active(i.href));
  const badge = (i: Item) => { const n = i.badge ? (badges.data?.[i.badge] ?? 0) : 0; return n > 0 ? <i class="count" aria-label={`${n} à traiter`}>{n}</i> : null; };
  const visited = useRef(path);

  useEffect(() => {
    setOpen(false);
    window.scrollTo(0, 0);
    if (visited.current !== path) void badges.reload();
    visited.current = path;
  }, [path]);
  useEffect(() => {
    const change = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) void syncOutbox(me.user.id).then((n) => { if (n) toast(`${plural(n, 'appel')} envoyé${n > 1 ? 's' : ''}.`); });
    };
    if (navigator.onLine) change();
    window.addEventListener('online', change); window.addEventListener('offline', change);
    return () => { window.removeEventListener('online', change); window.removeEventListener('offline', change); };
  }, [me.user.id]);

  const switchRole = async (role: string) => { await post('/auth/role', { role }); await refresh(); go('/'); };
  const leave = () => { if (!pending.length || confirm('Des appels ne sont pas encore envoyés et seront perdus. Se déconnecter quand même ?')) void logout(); };
  const trialDays = me.school.trial_ends_on && me.school.status === 'trial' ? Math.ceil((Date.parse(me.school.trial_ends_on) - Date.parse(today())) / 86_400_000) : null;
  const conflicts = pending.filter((p) => p.state !== 'pending').length;

  return (
    <>
      {open && <button type="button" class="scrim" aria-label="Fermer le menu" onClick={() => setOpen(false)} />}
      <aside class={`sidebar ${open ? 'open' : ''}`}>
        <div class="brand"><Logo /><div>EduManage<small>GESTION SCOLAIRE</small></div></div>
        <div class="school"><span class="school-icon"><GraduationCap size={18} aria-hidden /></span><div><b>{me.school.name}</b><small>{me.school.city} · RDC</small></div></div>
        <nav aria-label="Menu principal">{items.map((i) => <Link key={i.href} href={i.href} class={`nav-item ${active(i.href) ? 'active' : ''}`} aria-current={active(i.href) ? 'page' : undefined}><i.icon size={19} />{i.label}{badge(i)}</Link>)}</nav>
        <div class="sidebar-bottom">
          <div class="help-card"><b>Besoin d’aide ?</b><br />Les réponses aux questions courantes.<br /><Link href="/aide">Ouvrir l’aide</Link></div>
          <Link href="/compte" class="profile"><Avatar name={me.user.fullName} /><div><b>{me.user.fullName}</b><small>{ROLE_LABELS[me.user.role]} · Mon compte</small></div></Link>
          <button type="button" class="nav-item link" style={{ textDecoration: 'none', width: '100%', marginTop: '6px' }} onClick={leave}><LogOut size={18} />Se déconnecter</button>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <div class="mobile-brand"><Logo />EduManage</div>
          <div class="breadcrumb">{me.school.name} / <b>{current?.label ?? (path.startsWith('/compte') ? 'Mon compte' : path.startsWith('/aide') ? 'Aide' : 'Détail')}</b></div>
          <div class="top-actions">
            {me.user.roles.length > 1 && <label class="role-switch"><span>Espace</span><select aria-label="Changer d’espace" value={me.user.role} onChange={(e) => void switchRole(e.currentTarget.value).catch((err: Error) => toast(err.message, 'bad'))}>{me.user.roles.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}</select></label>}
            <span class="top-date">{capital(longDate(Date.now(), me.school.timezone))}</span>
            <Notifications unread={badges.data?.notifications ?? 0} onRead={() => void badges.reload()} />
          </div>
        </header>
        {me.school.is_demo && <div class="banner">École de démonstration : tous les élèves, notes et paiements affichés sont fictifs.</div>}
        {trialDays !== null && me.user.role === 'admin' && <div class="banner info">{trialDays >= 0 ? `Période d’essai : encore ${plural(trialDays, 'jour')}.` : 'La période d’essai est terminée. Contactez EduManage pour continuer.'}</div>}
        {!online && <div class="banner"><WifiOff size={15} aria-hidden /> Vous êtes hors connexion. Les pages déjà consultées restent lisibles et l’appel peut être saisi.</div>}
        {pending.length > 0 && <div class={`banner ${conflicts ? '' : 'info'}`} role="status">{plural(pending.length, 'appel')} à envoyer{conflicts ? `, dont ${conflicts} à vérifier` : ''}. <Link href="/presences" class="link">Voir et synchroniser</Link></div>}
        <main class="content" key={me.user.role}>{children}</main>
      </div>
      <nav class="tabbar" aria-label="Navigation rapide">
        {items.slice(0, 4).map((i) => <Link key={i.href} href={i.href} class={active(i.href) ? 'active' : ''} aria-current={active(i.href) ? 'page' : undefined}><i.icon size={21} />{i.short ?? i.label}{badge(i)}</Link>)}
        <button type="button" aria-expanded={open} onClick={() => setOpen(true)}><Menu size={21} />Menu</button>
      </nav>
    </>
  );
}

export const Help = () => {
  const { me } = useSession();
  const tips: Record<Role, Array<[string, string]>> = {
    admin: [['Démarrer l’année', 'Dans Paramètres, créez l’année scolaire et les matières. Ajoutez ensuite les classes, les enseignants et les cours, puis importez les élèves depuis un fichier CSV.'], ['Donner accès à un parent', 'Ouvrez la fiche de l’élève, ajoutez le responsable après avoir vérifié son identité, puis créez son lien d’accès et transmettez-le-lui.'], ['Composer l’emploi du temps', 'Dans Emploi du temps, fixez les heures de chaque cycle, puis ouvrez une classe et touchez une case pour y placer un cours. Personne ne le voit avant sa publication. Un enseignant ne peut pas être placé à deux endroits en même temps.'], ['Publier un bulletin', 'Dans Notes & bulletins, choisissez la classe et la période. La publication verrouille les notes ; vous pouvez la retirer pour corriger.'], ['Corriger un paiement', 'Un paiement ne s’efface pas : annulez-le avec un motif, puis enregistrez le bon montant.'], ['Encaisser en francs des frais en dollars', 'Dans Finances, fixez le taux du dollar de votre école. En enregistrant un paiement, choisissez la monnaie remise : l’équivalent s’affiche avant de valider. Le reçu garde le montant remis, le taux et le montant porté au compte. Changer le taux ne modifie aucun paiement passé.'], ['Téléphone perdu', 'Avec la double authentification, connectez-vous avec un code de secours, puis reliez votre nouveau téléphone dans Mon compte. Pour un enseignant ou un parent sans code, ouvrez Enseignants ou Familles, vérifiez son identité et retirez sa double authentification.'], ['Effacer les données d’une personne', 'Désactivez son compte, puis choisissez Anonymiser. Pour un élève, archivez d’abord son dossier.'], ['Contacter EduManage', 'Adressez-vous à votre interlocuteur EduManage habituel.']],
    teacher: [['Faire l’appel sans réseau', 'Ouvrez la classe quand vous avez du réseau. L’appel peut ensuite être saisi hors connexion et part au retour du réseau.'], ['Encoder des notes', 'Dans Notes, ouvrez votre cours, créez une évaluation, saisissez les notes puis publiez-les pour les familles.'], ['Consulter son emploi du temps', 'Dans Emploi du temps, vous retrouvez vos heures de la semaine. Une fois ouvertes, elles restent lisibles hors connexion.'], ['Note verrouillée', 'Le bulletin de la période est publié. Demandez à la direction de retirer la publication.']],
    parent: [['Voir l’emploi du temps', 'Ouvrez le dossier de votre enfant, puis l’onglet Horaire. Il apparaît quand l’école le publie et reste lisible hors connexion.'], ['Voir un autre enfant', 'Sur l’accueil, touchez « Rattacher un enfant » et indiquez son matricule et sa date de naissance. La direction vérifie la demande.'], ['Payer les frais', 'Ouvrez l’onglet Frais de votre enfant. Un paiement n’est confirmé que lorsque le reçu apparaît. Des frais en dollars peuvent se régler en francs au taux fixé par l’école.'], ['Mot de passe oublié', 'Demandez un nouveau lien d’accès à l’établissement.']],
    student: [['Voir mes résultats', 'Sur l’accueil, touchez « Résultats ». Les notes apparaissent quand l’enseignant les publie.'], ['Voir mes cours', 'Ouvre l’onglet Horaire de ton dossier. Il apparaît quand l’école le publie et reste lisible hors connexion.'], ['Mot de passe oublié', 'Demandez un nouveau lien d’accès à l’établissement.']],
  };
  return <><h1 style={{ marginBottom: '18px' }}>Aide</h1>{tips[me.user.role].map(([q, a]) => <section class="panel" key={q}><h2>{q}</h2><p style={{ marginTop: '6px' }}>{a}</p></section>)}{me.user.role !== 'admin' && me.school.phone && <p class="muted">Téléphone de l’établissement : {me.school.phone}</p>}{me.user.role === 'parent' && <Link href="/communication/nouveau"><Button variant="secondary">Écrire à la direction</Button></Link>}</>;
};
