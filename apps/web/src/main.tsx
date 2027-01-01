import { render } from 'preact';
import type { ComponentType } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { Redirect, Route, Switch, useLocation } from 'wouter-preact';
import './styles.css';
import { api, ApiError, setCacheScope, setExpiredHandler } from './lib/api';
import { idb } from './lib/idb';
import { outbox } from './lib/outbox';
import { rememberSchool, SessionContext, type Me, type Role } from './lib/session';
import { Button, Empty, Loading, toast, Toasts } from './ui/kit';
import { Help, Layout } from './ui/layout';

/** Chaque écran est téléchargé à la première visite : un parent ne charge pas les écrans de la direction. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- chaque écran a ses propres paramètres de route
type Screen = ComponentType<any>;
function lazy(load: () => Promise<Record<string, unknown>>, name: string): Screen {
  let ready: Screen | undefined;
  return function Lazy(props) {
    const [, update] = useState(0);
    const [failed, setFailed] = useState(false);
    useEffect(() => { if (!ready) load().then((m) => { ready = m[name] as Screen; update(1); }, () => setFailed(true)); }, []);
    if (ready) { const C = ready; return <C {...props} />; }
    return failed ? <Empty title="Page non disponible hors connexion"><Button variant="secondary" onClick={() => location.reload()}>Réessayer</Button></Empty> : <Loading />;
  };
}
const pub = (n: string) => lazy(() => import('./pages/public'), n);
const people = (n: string) => lazy(() => import('./pages/people'), n);
const school = (n: string) => lazy(() => import('./pages/school'), n);
const grades = (n: string) => lazy(() => import('./pages/grades'), n);
const finance = (n: string) => lazy(() => import('./pages/finance'), n);
const family = (n: string) => lazy(() => import('./pages/family'), n);
const comm = (n: string) => lazy(() => import('./pages/communication'), n);
const documents = (n: string) => lazy(() => import('./pages/documents'), n);
const timetable = (n: string) => lazy(() => import('./pages/timetable'), n);
const attendance = (n: string) => lazy(() => import('./pages/attendance'), n);

const [Login, Activation, Signup, Privacy] = ['Login', 'Activation', 'Signup', 'Privacy'].map(pub) as [Screen, Screen, Screen, Screen];
const AdminHome = lazy(() => import('./pages/dashboard'), 'AdminHome');
const TeacherHome = attendance('TeacherHome');
const FamilyHome = family('FamilyHome');
const Account = lazy(() => import('./pages/account'), 'Account');

const HOME: Record<Role, Screen> = { admin: AdminHome, teacher: TeacherHome, parent: FamilyHome, student: FamilyHome };
const STAFF: Role[] = ['admin', 'teacher'];
const ROUTES: Array<[string, Role[], Screen]> = [
  ['/eleves', STAFF, people('Students')], ['/eleves/:id', STAFF, people('StudentPage')], ['/familles', ['admin'], people('Families')], ['/enseignants', ['admin'], people('Teachers')],
  ['/classes', STAFF, school('Classes')], ['/classes/:id', STAFF, school('ClassPage')], ['/parametres', ['admin'], school('SettingsPage')], ['/journal', ['admin'], school('AuditPage')],
  ['/presences', STAFF, attendance('Overview')], ['/presences/:id', STAFF, attendance('RollCall')],
  ['/emploi-du-temps', STAFF, timetable('Timetable')], ['/emploi-du-temps/:id', STAFF, timetable('ClassTimetable')],
  ['/notes', STAFF, grades('Courses')], ['/notes/cours/:id', STAFF, grades('CoursePage')], ['/notes/evaluation/:id', STAFF, grades('AssessmentPage')], ['/notes/bulletins/:id', STAFF, grades('Results')],
  ['/finances', ['admin'], finance('Finance')], ['/finances/:id', ['admin'], finance('StudentAccount')],
  ['/enfant/:id/:tab', ['parent', 'student'], family('ChildPage')],
  ['/communication', ['admin', 'teacher', 'parent', 'student'], comm('Communication')], ['/communication/:id', ['admin', 'teacher', 'parent'], comm('Conversation')],
  ['/recu/:id', ['admin', 'parent'], documents('Receipt')], ['/bulletin/:student/:id', ['admin', 'teacher', 'parent', 'student'], documents('ReportCard')],
  ['/compte', ['admin', 'teacher', 'parent', 'student'], Account], ['/aide', ['admin', 'teacher', 'parent', 'student'], Help],
];

const ME = 'edumanage.moi';

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [path, go] = useLocation();

  const accept = (m: Me) => { setCacheScope(`${m.user.id}|${m.user.role}`); rememberSchool(m.school.code); setMe(m); };
  const refresh = useCallback(async () => {
    try {
      const m = await api<Me>('GET', '/auth/me');
      accept(m);
      void idb.set('cache', ME, m).catch(() => undefined);
    } catch (e) {
      const known = (e as ApiError).offline ? await idb.get<Me>('cache', ME) : undefined;
      if (known) accept(known);
      else if ((e as ApiError).offline) setFailed(true);
      else { setMe(null); if ((e as ApiError).status === 403) toast((e as Error).message, 'bad'); }
    }
  }, []);
  // Session terminée : les copies de données sont effacées, mais pas les appels en attente d'envoi.
  const forget = useCallback(async () => { await idb.clear('cache'); setCacheScope(''); setMe(null); }, []);
  const logout = useCallback(async () => {
    const { disablePush } = await import('./lib/push');
    await disablePush().catch(() => undefined);
    await api('POST', '/auth/logout', {}).catch(() => toast('Hors connexion : la session sera fermée au prochain passage en ligne.', 'bad'));
    // Sur un téléphone partagé, les appels en attente d'un collègue ne sont pas touchés.
    if (me) for (const p of await outbox.list(me.user.id)) await outbox.remove(p.key);
    await forget();
    go('/connexion');
  }, [forget, go, me]);

  useEffect(() => { setExpiredHandler(() => void forget()); void refresh(); }, [forget, refresh]);

  if (path === '/activation') return <Activation onDone={() => { void refresh(); go('/'); }} />;
  if (path === '/confidentialite') return <Privacy />;
  if (failed && !me) return <Empty title="Pas de connexion"><p>EduManage a besoin du réseau pour la première ouverture.</p><Button onClick={() => location.reload()}>Réessayer</Button></Empty>;
  if (me === undefined) return <div style={{ padding: '24px' }}><Loading /></div>;
  const done = { onDone: () => { void refresh(); if (path === '/connexion' || path === '/inscription') go('/'); } };
  if (me === null) return path === '/inscription' ? <Signup {...done} /> : <Login {...done} />;
  const Home = HOME[me.user.role];
  return (
    <SessionContext.Provider value={{ me, refresh, logout }}>
      <Layout>
        <Switch>
          <Route path="/" component={Home} />
          {ROUTES.filter(([, roles]) => roles.includes(me.user.role)).map(([p, , C]) => <Route key={p} path={p} component={C} />)}
          <Route path="/connexion"><Redirect to="/" /></Route>
          <Route path="/inscription"><Redirect to="/" /></Route>
          <Route><Empty title="Page introuvable"><Button variant="secondary" onClick={() => go('/')}>Retour à l’accueil</Button></Empty></Route>
        </Switch>
      </Layout>
    </SessionContext.Provider>
  );
}

render(<><App /><Toasts /></>, document.getElementById('app')!);
if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
