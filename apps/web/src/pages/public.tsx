import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { CalendarCheck, ClipboardList, MessageSquare, Wallet } from 'lucide-preact';
import { Link } from 'wouter-preact';
import { post, useApi } from '../lib/api';
import { rememberedSchool, rememberSchool } from '../lib/session';
import { Button, Check, CodeInput, Form, Input, Load, toast } from '../ui/kit';
import { Logo } from '../ui/layout';

interface Config { signup: boolean; trialDays: number }

function Shell({ title, lead, children }: { title: string; lead?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="public">
      <aside>
        <div><div class="brand" style={{ padding: 0, marginBottom: '26px' }}><Logo /><div>EduManage<small>GESTION SCOLAIRE</small></div></div>
          <h1>L’école dans la main des parents</h1>
          <ul><li><CalendarCheck size={20} />Présences signalées aux familles</li><li><ClipboardList size={20} />Notes et bulletins publiés par l’école</li><li><Wallet size={20} />Frais scolaires et reçus en francs congolais</li><li><MessageSquare size={20} />Annonces, agenda et messages</li></ul></div>
        <p class="muted" style={{ color: '#9db0c4' }}>Conçu pour les écoles de la RDC, même avec un réseau instable.</p>
      </aside>
      <main><div><h2>{title}</h2>{lead && <p class="lead">{lead}</p>}{children}</div></main>
    </div>
  );
}
const PASSWORD_HINT = 'Au moins 10 caractères. Exemple de méthode : trois mots sans rapport et un chiffre.';

function Password({ label = 'Mot de passe', hint, name = 'password', fresh }: { label?: string; hint?: string; name?: string; fresh?: boolean }) {
  const [show, setShow] = useState(false);
  return <><Input label={label} name={name} type={show ? 'text' : 'password'} required minLength={fresh ? 10 : 1} autoComplete={fresh ? 'new-password' : 'current-password'} hint={hint} /><Check checked={show} onChange={(e) => setShow(e.currentTarget.checked)}>Afficher le mot de passe</Check></>;
}

export function Login({ onDone }: { onDone: () => void }) {
  const config = useApi<Config>('/public/config');
  // Gardé en mémoire le temps de saisir le code, jamais enregistré sur l'appareil.
  const [pending, setPending] = useState<{ schoolCode: string; identifier: string; password: string } | null>(null);
  const signIn = async (body: NonNullable<typeof pending>, code?: string) => {
    const r = await post<{ mfaRequired?: boolean }>('/auth/login', code ? { ...body, code } : body);
    if (r.mfaRequired) { setPending(body); return; }
    rememberSchool(body.schoolCode.toLowerCase());
    onDone();
  };
  if (pending) return (
    <Shell title="Code de vérification" lead="Ouvrez votre application d’authentification et recopiez le code affiché pour EduManage.">
      <Form key="code" submit="Vérifier" onCancel={() => setPending(null)} onSubmit={(v) => signIn(pending, v.code)}><CodeInput hint="Le code change toutes les 30 secondes." /></Form>
      <div class="foot"><span>Téléphone perdu ? Utilisez un de vos codes de secours. Si vous n’en avez plus, adressez-vous à la direction de l’établissement.</span></div>
    </Shell>
  );
  return (
    <Shell title="Connexion" lead="Utilisez les informations remises par votre établissement.">
      <Form submit="Se connecter" onSubmit={(v) => signIn({ schoolCode: v.school!, identifier: v.identifier!, password: v.password! })}>
        <Input label="Code de l’école" name="school" required defaultValue={rememberedSchool()} autoCapitalize="none" autoCorrect="off" spellcheck={false} placeholder="ex. institut-horizon" />
        <Input label="Téléphone, e-mail ou matricule" name="identifier" required autoComplete="username" autoCapitalize="none" placeholder="081 234 56 78" />
        <Password />
      </Form>
      <div class="foot"><span>Mot de passe oublié ? Demandez un nouveau lien d’accès à l’établissement.</span>{config.data?.signup && <span>Vous dirigez une école ? <Link href="/inscription">Inscrire mon établissement</Link></span>}<Link href="/confidentialite">Confidentialité des données</Link></div>
    </Shell>
  );
}

const Terms = () => <Check name="terms" required>J’ai lu et j’accepte <a href="/confidentialite" target="_blank" rel="noreferrer">la politique de confidentialité</a>.</Check>;

export function Activation({ onDone }: { onDone: () => void }) {
  const [token] = useState(() => location.hash.slice(1));
  const [info, setInfo] = useState<{ fullName: string; schoolName: string; schoolCode: string; identifier: string } | null>(null);
  const [error, setError] = useState('');
  const check = () => { setError(''); post<NonNullable<typeof info>>('/auth/activation/check', { token }).then(setInfo, (e: Error) => setError(e.message)); };
  useEffect(check, []);
  if (error) return <Shell title="Lien d’accès"><p class="alert bad" role="alert">{error}</p><Button onClick={check}>Réessayer</Button><div class="foot"><Link href="/connexion">Aller à la connexion</Link></div></Shell>;
  if (!info) return <Shell title="Lien d’accès" lead="Vérification du lien…">{null}</Shell>;
  return (
    <Shell title={`Bienvenue, ${info.fullName}`} lead={<>Choisissez votre mot de passe pour {info.schoolName}. Notez vos informations de connexion : code <b>{info.schoolCode}</b>, identifiant <b>{info.identifier}</b>.</>}>
      <Form submit="Activer mon compte" onSubmit={async (v) => {
        if (v.password !== v.confirm) throw new Error('Les deux mots de passe sont différents.');
        const r = await post<{ loginRequired: boolean }>('/auth/activation', { token, password: v.password, acceptTerms: v.terms === 'on' });
        if (r.loginRequired) toast('Mot de passe enregistré. Connectez-vous avec votre code de vérification.');
        rememberSchool(info.schoolCode);
        history.replaceState(null, '', '/');
        onDone();
      }}>
        <Password label="Nouveau mot de passe" fresh hint={PASSWORD_HINT} />
        <Input label="Confirmez le mot de passe" name="confirm" type="password" required autoComplete="new-password" />
        <Terms />
      </Form>
    </Shell>
  );
}

export function Signup({ onDone }: { onDone: () => void }) {
  const config = useApi<Config>('/public/config');
  const [code, setCode] = useState('');
  if (code) return <Shell title="Votre établissement est créé" lead={<>Code de votre école : <b>{code}</b>. Chaque utilisateur en aura besoin pour se connecter : notez-le.</>}><Button onClick={onDone}>Configurer mon école</Button></Shell>;
  return (
    <Shell title="Inscrire mon établissement" lead={config.data?.signup ? `Essai de ${config.data.trialDays} jours.` : undefined}>
      <Load from={config}>{(c) => !c.signup ? <p class="alert info">L’inscription en ligne n’est pas ouverte pour le moment.</p> : (
        <Form submit="Créer mon établissement" onSubmit={async (v) => {
          const r = await post<{ schoolCode: string }>('/auth/signup', { schoolName: v.school, city: v.city, fullName: v.name, phone: v.phone, ...(v.email ? { email: v.email } : {}), password: v.password, acceptTerms: v.terms === 'on' });
          rememberSchool(r.schoolCode); setCode(r.schoolCode);
        }}>
          <Input label="Nom de l’établissement" name="school" required maxLength={120} />
          <Input label="Ville" name="city" required defaultValue="Kinshasa" />
          <Input label="Votre nom complet" name="name" required autoComplete="name" />
          <Input label="Votre téléphone" name="phone" type="tel" required autoComplete="tel" placeholder="081 234 56 78" />
          <Input label="Votre e-mail (facultatif)" name="email" type="email" autoComplete="email" />
          <Password fresh hint={PASSWORD_HINT} />
          <Terms />
        </Form>)}</Load>
      <div class="foot"><Link href="/connexion">J’ai déjà un compte</Link></div>
    </Shell>
  );
}

export const Privacy = () => (
  <div class="prose">
    <h1>Confidentialité des données</h1>
    <p class="alert warn" style={{ marginTop: '16px' }}>Modèle de texte décrivant le fonctionnement réel de l’application. Il doit être complété et validé par un juriste au regard du droit congolais avant toute exploitation commerciale.</p>
    <h2>Qui est responsable de vos données ?</h2><p>L’établissement scolaire décide des données qu’il enregistre et de leur usage. EduManage les héberge et les traite pour son compte.</p>
    <h2>Quelles données sont enregistrées ?</h2><p>Identité et coordonnées des utilisateurs, dossier scolaire des élèves (classe, présences, notes, bulletins), frais et paiements, messages échangés avec l’école, et un journal des opérations sensibles.</p>
    <h2>Qui peut les voir ?</h2><ul><li>La direction : les données de son établissement uniquement.</li><li>Un enseignant : les élèves de ses classes, sans leur situation financière.</li><li>Un parent : ses enfants, après vérification du lien de parenté par la direction.</li><li>Un élève : ses propres résultats et présences.</li></ul>
    <h2>Sur votre téléphone</h2><p>Les pages récemment consultées sont gardées sept jours au plus pour rester lisibles sans réseau. Elles sont effacées quand vous vous déconnectez. Déconnectez-vous toujours d’un téléphone partagé.</p>
    <h2>Vos droits</h2><p>Adressez-vous à la direction de l’établissement pour obtenir une copie des données, les corriger ou demander leur effacement. L’effacement supprime l’identité et les coordonnées ; les paiements et les notes restent, sans nom. Le texte des messages déjà envoyés est conservé.</p>
    <p><a href="/">Retour</a></p>
  </div>
);
