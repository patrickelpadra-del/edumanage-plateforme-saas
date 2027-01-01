import { Printer } from 'lucide-preact';
import { useApi } from '../lib/api';
import { date, dateTime, METHODS, num, OPERATORS } from '../lib/format';
import { money, owed, rateText, type Balance } from '../lib/money';
import { Button, Load } from '../ui/kit';
import type { Money } from './finance';

const Bar = () => <div class="toolbar no-print" style={{ maxWidth: '860px', margin: '0 auto 14px', justifyContent: 'space-between' }}><Button variant="secondary" onClick={() => history.back()}>Retour</Button><Button icon={Printer} onClick={() => print()}>Imprimer ou enregistrer en PDF</Button></div>;
const School = ({ d }: { d: { school_name: string; school_city: string; school_address: string | null; school_phone: string | null } }) => <div><h1>{d.school_name}</h1><p class="muted">{[d.school_address, d.school_city].filter(Boolean).join(', ')}{d.school_phone && ` · ${d.school_phone}`}</p></div>;

interface ReceiptData extends Money { student: string; matricule: string; class_name: string | null; method: string; operator: string | null; status: string; receipt_no: string | null; payer_name: string | null; reference: string | null; is_simulated: boolean; void_reason: string | null; confirmed_at: string | null; recorded_by: string; balance: Balance; lines: Array<{ label: string; amount: number }>; school_name: string; school_city: string; school_address: string | null; school_phone: string | null }
export function Receipt({ params }: { params: { id: string } }) {
  const r = useApi<ReceiptData>(`/payments/${params.id}`);
  return <Load from={r}>{(d) => { const advance = d.credited_amount - d.lines.reduce((n, l) => n + l.amount, 0); return <><Bar /><article class="sheet">
    <header class="sheet-head"><School d={d} /><div><h1>{d.receipt_no ? `Reçu ${d.receipt_no}` : 'Paiement non confirmé'}</h1>{d.confirmed_at && <p class="muted">{date(d.confirmed_at)}</p>}</div></header>
    {!d.receipt_no && <p class="stamp">CECI N’EST PAS UN REÇU</p>}{d.status === 'annule' && <p class="stamp">REÇU ANNULÉ : {d.void_reason}</p>}{d.is_simulated && <p class="stamp">SIMULATION : SANS VALEUR, AUCUN ARGENT VERSÉ</p>}
    <dl><div><dt>Élève</dt><dd>{d.student}</dd></div><div><dt>Matricule</dt><dd>{d.matricule}</dd></div><div><dt>Classe</dt><dd>{d.class_name ?? '—'}</dd></div><div><dt>Payé par</dt><dd>{d.payer_name ?? '—'}</dd></div><div><dt>Mode</dt><dd>{METHODS[d.method]}{d.operator && ` · ${OPERATORS[d.operator]}`}</dd></div><div><dt>Référence</dt><dd>{d.reference ?? '—'}</dd></div></dl>
    <table><thead><tr><th>Frais réglés</th><th class="num">Montant</th></tr></thead><tbody>{d.lines.map((l, i) => <tr key={i}><td>{l.label}</td><td class="num">{money(l.amount, d.credited_currency)}</td></tr>)}{d.status === 'confirme' && advance > 0 && <tr><td>Avance sur les prochains frais</td><td class="num">{money(advance, d.credited_currency)}</td></tr>}</tbody>
      <tfoot>{d.rate && <tr><td>Porté au compte</td><td class="num">{money(d.credited_amount, d.credited_currency)}</td></tr>}<tr><td>Total reçu</td><td class="num">{money(d.amount, d.currency)}</td></tr></tfoot></table>
    {d.rate && <p style={{ marginTop: '14px' }}>Taux appliqué par l’école : {rateText(d.rate)}.</p>}
    <p class="muted" style={{ marginTop: '14px' }}>Solde restant à ce jour : <b>{owed(d.balance) || 'aucun'}</b>. Enregistré par {d.recorded_by}{d.confirmed_at && `, le ${dateTime(d.confirmed_at)}`}.</p>
    <div class="signatures"><span>Signature de la caisse</span><span /><span>Sceau de l’école</span></div>
  </article></>; }}</Load>;
}

interface Card { data: { className: string; optionName: string | null; year: string; termLabel: string; headTeacher: string | null; periods: Array<{ label: string; weight: number }>; lines: Array<{ subject: string; maxPoints: number; cells: Array<number | null>; total: number | null; max: number }>; total: number; max: number; percent: number | null; rank: number | null; classSize: number; attendance: { absent: number; late: number; excused: number }; date: string }; matricule: string; last_name: string; middle_name: string | null; first_name: string; gender: string | null; birth_date: string | null; school_name: string; school_city: string; school_address: string | null; school_phone: string | null }
export function ReportCard({ params }: { params: { student: string; id: string } }) {
  const r = useApi<Card>(`/students/${params.student}/reports/${params.id}`, { offline: true });
  return <Load from={r}>{(c) => { const d = c.data; return <><Bar /><article class="sheet">
    <header class="sheet-head"><School d={c} /><div><h1>Bulletin du {d.termLabel}</h1><p class="muted">Année scolaire {d.year}</p></div></header>
    <dl><div><dt>Élève</dt><dd>{[c.last_name, c.middle_name].filter(Boolean).join(' ').toUpperCase()} {c.first_name}</dd></div><div><dt>Matricule</dt><dd>{c.matricule}</dd></div><div><dt>Né(e) le</dt><dd>{c.birth_date ? date(c.birth_date) : '—'}</dd></div><div><dt>Classe</dt><dd>{d.className}{d.optionName && ` · ${d.optionName}`}</dd></div></dl>
    <div class="table-wrap"><table><thead><tr><th>Branche</th>{d.periods.map((p) => <th key={p.label} class="num">{p.label}</th>)}<th class="num">Total</th><th class="num">Maximum</th></tr></thead>
      <tbody>{d.lines.map((l) => <tr key={l.subject}><td class="strong">{l.subject}</td>{l.cells.map((v, i) => <td key={i} class="num">{v === null ? '—' : <>{num(v)} <span class="muted">/{l.maxPoints * d.periods[i]!.weight}</span></>}</td>)}<td class="num strong">{num(l.total)}</td><td class="num">{l.max || '—'}</td></tr>)}</tbody>
      <tfoot><tr><td colSpan={d.periods.length + 1}>Total général</td><td class="num">{num(d.total)}</td><td class="num">{num(d.max)}</td></tr></tfoot></table></div>
    <dl style={{ marginTop: '18px' }}><div><dt>Pourcentage</dt><dd>{d.percent === null ? '—' : `${num(d.percent)} %`}</dd></div><div><dt>Place</dt><dd>{d.rank ? `${d.rank}${d.rank === 1 ? 're' : 'e'} sur ${d.classSize}` : '—'}</dd></div><div><dt>Absences et retards</dt><dd>{d.attendance.absent} absence(s), {d.attendance.late} retard(s), {d.attendance.excused} excusée(s)</dd></div><div><dt>Titulaire</dt><dd>{d.headTeacher ?? '—'}</dd></div></dl>
    <p class="muted">Établi le {date(d.date)}. « — » : pas d’évaluation, non comptée dans le total. Document interne à l’établissement, distinct des modèles officiels du ministère.</p>
    <div class="signatures"><span>Le titulaire</span><span>Le parent</span><span>La direction (sceau)</span></div>
  </article></>; }}</Load>;
}
