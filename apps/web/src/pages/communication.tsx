import { useEffect, useRef, useState } from 'preact/hooks';
import { CalendarPlus, Megaphone, PenLine } from 'lucide-preact';
import { Link, useLocation } from 'wouter-preact';
import { api, post, useApi } from '../lib/api';
import { CATEGORIES, date, dateTime, ROLE_LABELS } from '../lib/format';
import { useSession } from '../lib/session';
import { attempt, Button, Empty, Form, Input, Load, Modal, orNull, PageHead, Panel, Pill, Select, TextArea, toast } from '../ui/kit';
import { EventRow } from './family';

const AUDIENCES: Record<string, string> = { tous: 'Toute l’école', parents: 'Tous les parents', enseignants: 'Tous les enseignants', eleves: 'Tous les élèves', classe: 'Une classe' };
interface Announcement { id: string; title: string; body: string; category: string; audience: string; class_name: string | null; created_at: string; author: string; mine: boolean }
interface Thread { id: string; subject: string; correspondent: string | null; student: string | null; preview: string; last_message_at: string; unread: boolean }
interface Contact { user_id: string; name: string; role: string; student_id: string | null; context: string }

function NewMessage({ onClose }: { onClose: () => void }) {
  const { me } = useSession();
  const [, go] = useLocation();
  const contacts = useApi<Contact[]>('/contacts');
  const admin = me.user.role === 'admin';
  return <Modal title="Nouveau message" onClose={onClose}><Load from={contacts}>{(list) => <Form submit="Envoyer" onCancel={onClose} onSubmit={async (v) => {
    const c = v.to === 'direction' ? null : list[Number(v.to)];
    const r = await post<{ id: string }>('/conversations', { to: c ? c.user_id : 'direction', studentId: c?.student_id ?? null, subject: v.subject, body: v.body });
    go(`/communication/${r.id}`);
  }}>
    <Select label="Destinataire" name="to" required>{!admin && <option value="direction">Direction de l’établissement</option>}{admin && <option value="">Choisir…</option>}{list.map((c, i) => <option key={i} value={i}>{c.name} · {c.context}</option>)}</Select>
    <Input label="Objet" name="subject" required minLength={2} maxLength={120} /><TextArea label="Message" name="body" required maxLength={4000} />
  </Form>}</Load></Modal>;
}

export function Communication() {
  const { me } = useSession();
  const role = me.user.role;
  const staff = role === 'admin' || role === 'teacher';
  const student = role === 'student';
  const [, go] = useLocation();
  const [tab, setTab] = useState<'messages' | 'annonces' | 'agenda'>(role === 'admin' || role === 'teacher' ? 'messages' : 'annonces');
  const [dialog, setDialog] = useState<'message' | 'annonce' | 'agenda' | null>(null);
  const threads = useApi<Thread[]>(student ? null : '/conversations', { every: 60_000 });
  const announcements = useApi<Announcement[]>('/announcements', { offline: true });
  const events = useApi<Array<{ id: string; title: string; location: string | null; starts_at: string; class_name: string | null; mine: boolean }>>('/events', { offline: true });
  const classes = useApi<Array<{ id: string; name: string }>>(staff ? '/classes' : null);
  const [audience, setAudience] = useState(role === 'teacher' ? 'classe' : 'tous');
  const classSelect = (required: boolean) => <Select label="Classe" name="classId" required={required}>{required ? <option value="">Choisir…</option> : <option value="">Toute l’école</option>}{classes.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>;
  return <>
    <PageHead eyebrow="Vie de l’école" title={student ? 'Annonces' : 'Communication'} action={!student && <>{staff && <Button variant="secondary" icon={CalendarPlus} onClick={() => setDialog('agenda')}>Rendez-vous</Button>}{staff && <Button variant="secondary" icon={Megaphone} onClick={() => setDialog('annonce')}>Annonce</Button>}<Button icon={PenLine} onClick={() => setDialog('message')}>Nouveau message</Button></>}>{student ? 'Les informations de ton école.' : 'Centralisez les échanges entre l’école et les familles.'}</PageHead>
    <div class="tabs">{([['messages', 'Messages'], ['annonces', 'Annonces'], ['agenda', 'Agenda']] as const).filter(([k]) => !student || k !== 'messages').map(([k, l]) => <button key={k} type="button" class={tab === k ? 'active' : ''} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}{k === 'messages' && threads.data?.some((t) => t.unread) ? ' •' : ''}</button>)}</div>
    {tab === 'messages' && <Panel><Load from={threads}>{(l) => l.length ? l.map((t) => <Link key={t.id} href={`/communication/${t.id}`} class={`notice row-link ${t.unread ? 'unread' : ''}`}><div><b>{t.subject}</b> {t.unread && <Pill tone="info">Non lu</Pill>}<p>{t.preview}</p><small>{t.correspondent ?? 'Direction'}{t.student && ` · ${t.student}`} · {dateTime(t.last_message_at)}</small></div></Link>) : <Empty title="Aucun message">Écrivez à {role === 'parent' ? 'la direction ou à un enseignant de vos enfants' : 'une famille'}.</Empty>}</Load></Panel>}
    {tab === 'annonces' && <Panel><Load from={announcements}>{(l) => l.length ? l.map((a) => <div class="notice" key={a.id}><div><b>{a.title}</b> <Pill tone={a.category === 'urgence' ? 'bad' : 'info'}>{CATEGORIES[a.category]}</Pill><p>{a.body}</p><small>{staff && `${a.class_name ?? AUDIENCES[a.audience]} · `}{a.author} · {date(a.created_at)}</small></div>{(role === 'admin' || (staff && a.mine)) && <Button variant="ghost" class="small" onClick={() => { if (confirm('Supprimer cette annonce ?')) void attempt(() => api('DELETE', `/announcements/${a.id}`), 'Annonce supprimée.').then(() => announcements.reload()); }}>Supprimer</Button>}</div>) : <Empty title="Aucune annonce" icon={Megaphone} />}</Load></Panel>}
    {tab === 'agenda' && <Panel><Load from={events}>{(l) => l.length ? l.map((e) => <EventRow key={e.id} e={e} tz={me.school.timezone}>{(role === 'admin' || (staff && e.mine)) && <Button variant="ghost" class="small" onClick={() => { if (confirm('Supprimer ce rendez-vous ?')) void attempt(() => api('DELETE', `/events/${e.id}`), 'Rendez-vous supprimé.').then(() => events.reload()); }}>Supprimer</Button>}</EventRow>) : <Empty title="Rien de prévu" icon={CalendarPlus} />}</Load></Panel>}
    {dialog === 'message' && <NewMessage onClose={() => { setDialog(null); go('/communication'); }} />}
    {dialog === 'annonce' && <Modal title="Nouvelle annonce" onClose={() => setDialog(null)}><Form submit="Publier" onCancel={() => setDialog(null)} onSubmit={async (v) => { const r = await post<{ notified: number }>('/announcements', { title: v.title, body: v.body, category: v.category, audience, classId: audience === 'classe' ? v.classId : null }); toast(`Annonce publiée, ${r.notified} personne(s) prévenue(s) dans l’application.`); setDialog(null); setTab('annonces'); await announcements.reload(); }}>
      <Input label="Titre" name="title" required minLength={2} maxLength={120} /><TextArea label="Texte" name="body" required minLength={2} maxLength={4000} />
      <div class="row"><Select label="Catégorie" name="category">{Object.entries(CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>{role === 'admin' && <Select label="Destinataires" value={audience} onChange={(e) => setAudience(e.currentTarget.value)}>{Object.entries(AUDIENCES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</div>{audience === 'classe' && classSelect(true)}</Form></Modal>}
    {dialog === 'agenda' && <Modal title="Nouveau rendez-vous" onClose={() => setDialog(null)}><Form submit="Ajouter" onCancel={() => setDialog(null)} onSubmit={async (v) => {
      const offset = me.school.timezone === 'Africa/Lubumbashi' ? '+02:00' : '+01:00'; // pas d'heure d'été en RDC
      await post('/events', { title: v.title, location: orNull(v.location), startsAt: `${v.date}T${v.time}:00${offset}`, classId: orNull(v.classId) }); toast('Rendez-vous ajouté.'); setDialog(null); setTab('agenda'); await events.reload();
    }}><Input label="Titre" name="title" required minLength={2} maxLength={120} /><div class="row"><Input label="Date" name="date" type="date" required /><Input label="Heure" name="time" type="time" required /></div><Input label="Lieu" name="location" maxLength={120} />{classSelect(role === 'teacher')}</Form></Modal>}
  </>;
}

export function Conversation({ params }: { params: { id: string } }) {
  const [, go] = useLocation();
  const creating = params.id === 'nouveau';
  const c = useApi<{ subject: string; messages: Array<{ id: string; body: string; created_at: string; mine: boolean; sender: string; role: string }> }>(creating ? null : `/conversations/${params.id}`, { every: 20_000 });
  const end = useRef<HTMLDivElement>(null);
  const count = c.data?.messages.length ?? 0;
  useEffect(() => { if (count > 3) end.current?.scrollIntoView({ block: 'center' }); }, [count]);
  if (creating) return <NewMessage onClose={() => go('/communication')} />;
  return <Load from={c}>{(d) => <><PageHead back="/communication" title={d.subject} /><Panel>
    <div class="thread">{d.messages.map((m) => <div key={m.id} class={`bubble ${m.mine ? 'mine' : ''}`}><small>{m.mine ? 'Vous' : `${m.sender} (${ROLE_LABELS[m.role]})`} · {dateTime(m.created_at)}</small><p>{m.body}</p></div>)}<div ref={end} /></div>
    <Form submit="Répondre" onSubmit={async (v, form) => { await post(`/conversations/${params.id}/messages`, { body: v.body }); form.reset(); await c.reload(); }}><TextArea label="Votre réponse" name="body" required maxLength={4000} rows={3} /></Form>
  </Panel></>}</Load>;
}
