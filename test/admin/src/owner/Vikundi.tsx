// =====================================================================
//  COOPLINK VIKUNDI (Owner) — vikundi vya kijamii vinavyochangishana fedha (familia, msiba, ugonjwa, marafiki…)
//   - Kufungua kikundi na viongozi wake (wanapata PIN kwa SMS)
//   - Kuona michango, matumizi na salio la kila kikundi
//   - Dawati la malipo: msaada ulioidhinishwa na viongozi unatumwa na kuwekewa kumbukumbu ya muamala halisi
// =====================================================================
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAction, useFetch } from '../lib/hooks';
import { useAuth } from '../lib/auth';
import { date, dateTime } from '../lib/format';
import { Alert, Badge, Button, Empty, Loading, Modal, PageHead, SelectField, Stat, TextField } from '../components/ui';
import { money, Section, Tabs } from '../components/owner-ui';
import { LocationFields } from '../components/LocationPicker';
import { PhoneNameFields } from '../components/PhoneName';
const LEADERS = ['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'] as const;

type Row = Record<string, any>;
const TYPES: Record<string, string> = { FRIENDS_FAMILY: 'Friends & Family', VICOBA: 'VICOBA Twiga' };
const KIND: Record<string, string> = { JOIN_FEE: 'Ada ya usajili', CONTRIBUTION: 'Mchango', FINE: 'Faini', SHARES: 'Hisa', SOCIAL: 'Mfuko wa jamii', LOAN_REPAY: 'Rejesho la mkopo' };
const LOAN_ST: Record<string, [string, string]> = { PENDING_APPROVAL: ['PENDING', 'Inasubiri idhini'], APPROVED: ['PENDING', 'Imeidhinishwa — tuma'], DISBURSED: ['ACTIVE', 'Imetolewa'],
  REPAID: ['ACTIVE', 'Imelipwa yote'], REJECTED: ['REJECTED', 'Imekataliwa'], CANCELLED: ['REJECTED', 'Imeghairiwa'] };
const ROLES: Record<string, string> = { MWENYEKITI: 'Mwenyekiti', KATIBU: 'Katibu', MWEKA_HAZINA: 'Mweka hazina', MWANACHAMA: 'Mjumbe' };
const MST: Record<string, [string, string]> = { ACTIVE: ['ACTIVE', 'Hai'], PENDING_FEE: ['PENDING', 'Hajalipa ada'], LEFT: ['DRAFT', 'Ametoka'] };
const XST: Record<string, [string, string]> = {
  PENDING_APPROVAL: ['PENDING', 'Inasubiri viongozi'], APPROVED: ['APPROVED', 'Imeidhinishwa — tuma fedha'], PAID: ['PAID', 'Imelipwa'],
  REJECTED: ['REJECTED', 'Imekataliwa'], CANCELLED: ['DRAFT', 'Imeondolewa'],
};
const PST: Record<string, [string, string]> = { SUCCEEDED: ['PAID', 'Imelipwa'], PENDING: ['PENDING', 'Inasubiri PIN'], SENDING: ['PENDING', 'Inatumwa'], FAILED: ['REJECTED', 'Imeshindwa'] };
const CAT: Record<string, string> = { MSIBA: 'Msiba', UGONJWA: 'Ugonjwa / matibabu', DHARURA: 'Dharura / janga', MAENDELEO: 'Maendeleo', SHEREHE: 'Sherehe', MENGINEYO: 'Mengineyo' };
const local = (p?: string) => (p && /^255/.test(p) ? '0' + p.slice(3) : p ?? '');

export function OwnerVikundi() {
  const { has } = useAuth();
  const [tab, setTab] = useState<'groups' | 'payouts' | 'help'>('groups');
  const d = useFetch<{ groups: Row[]; totals: Row; joinFee: number; smsHealth: Row; helpOpen: number }>('/owner/vikundi');
  const [create, setCreate] = useState(false);
  const [fee, setFee] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  if (!d.data) return <Loading />;
  const t = d.data.totals;
  return (
    <div className="stack">
      <PageHead title="COOPLINK VIKUNDI" sub="Vikundi vya familia, msiba, ugonjwa, maendeleo na marafiki wanaochangishana fedha kusaidiana — bila madaftari.">
        {has('vikundi.manage') && <Button onClick={() => setCreate(true)}>+ Fungua kikundi</Button>}
      </PageHead>
      <Alert kind="ok">{ok}</Alert>
      <SmsHealth h={d.data.smsHealth} onFixed={(m) => { setOk(m ?? 'SMS za vikundi zimewashwa'); d.reload(); }} />
      <div className="grid grid-4">
        <Stat label="Vikundi" value={d.data.groups.length} icon="members" />
        <Stat label="Michango iliyopokelewa" value={money(t.contributions)} hint="Fedha za vikundi (si za CoopLink)" tone="green" />
        <Stat label="Ada za usajili" value={money(t.joinFees)} hint={`Wanachama ${t.joinCount} · mapato ya CoopLink`} tone="gold" />
        <Stat label="Msaada wa kutuma" value={money(t.payoutTotal)} hint={`Maombi ${t.payoutQueue} yaliyoidhinishwa`} tone={t.payoutQueue > 0 ? 'red' : undefined} />
      </div>
      <Tabs value={tab} onChange={setTab} items={[['groups', 'Vikundi'], ['payouts', `Dawati la malipo${t.payoutQueue > 0 ? ` (${t.payoutQueue})` : ''}`], ['help', `Maombi ya msaada${d.data.helpOpen > 0 ? ` (${d.data.helpOpen})` : ''}`]]} />
      {tab === 'groups' ? (
        <Section pad={false} title="Vikundi" actions={has('vikundi.manage') && <Button size="sm" variant="secondary" onClick={() => setFee(true)}>Mipangilio · ada {money(d.data.joinFee)}</Button>}>
          {d.data.groups.length === 0 ? <Empty>Bado hakuna kikundi. Bonyeza "+ Fungua kikundi".</Empty> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Kikundi</th><th>Aina</th><th className="num">Wanachama</th><th className="num">Michango</th><th className="num">Msaada uliotolewa</th><th>Hali</th><th>Afya</th><th /></tr></thead>
              <tbody>{[...d.data.groups].sort((a, z) => (z.issues?.filter((i: Row) => i.level === 'high').length ?? 0) - (a.issues?.filter((i: Row) => i.level === 'high').length ?? 0)).map((g) => (
                <tr key={g.id}>
                  <td><Link to={`/owner/vikundi/${g.id}`}><strong>{g.name}</strong></Link><div className="muted" style={{ fontSize: 12 }}>{g.code}{g.accountNo ? ` · namba ${g.accountNo}` : ''}{g.district ? ` · ${g.district}` : ''}</div></td>
                  <td>{TYPES[g.type] ?? g.type}</td>
                  <td className="num">{g.active}{g.pendingFee > 0 && <div className="muted" style={{ fontSize: 12 }}>+{g.pendingFee} hawajalipa ada</div>}</td>
                  <td className="num">{money(g.collected)}</td>
                  <td className="num">{money(g.paidOut)}{g.toPay > 0 && <div className="text-bad" style={{ fontSize: 12 }}>{g.toPay} ya kutuma</div>}</td>
                  <td><Badge status={g.status === 'ACTIVE' ? 'ACTIVE' : 'SUSPENDED'} label={g.status === 'ACTIVE' ? 'Hai' : 'Kimesimamishwa'} /></td>
                  <td><HealthBadge issues={g.issues} /></td>
                  <td style={{ textAlign: 'right' }}><Link className="btn btn-secondary btn-sm" to={`/owner/vikundi/${g.id}`}>Fungua</Link></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Section>
      ) : tab === 'payouts' ? <Payouts onChange={() => d.reload()} /> : <HelpDesk onChange={() => d.reload()} />}
      {create && <CreateGroup joinFee={d.data.joinFee} onClose={() => setCreate(false)} onDone={(m) => { setCreate(false); setOk(m); d.reload(); }} />}
      {fee && <FeeModal value={d.data.joinFee} onClose={() => setFee(false)} onDone={() => { setFee(false); setOk('Mipangilio ya vikundi imehifadhiwa'); d.reload(); }} />}
    </div>
  );
}

function CreateGroup({ joinFee, onClose, onDone }: { joinFee: number; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: '', type: 'FRIENDS_FAMILY', district: '', region: '', description: '', contributionAmount: '', contributionFrequency: 'MONTHLY',
    sharePrice: '', maxSharesWeek: '5', socialFundAmount: '', loanInterestPct: '', loanMultiplier: '3', loanMaxMonths: '3' });
  const vic = f.type === 'VICOBA';
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
  const [L, setL] = useState({ MWENYEKITI: { name: '', phone: '' }, KATIBU: { name: '', phone: '' }, MWEKA_HAZINA: { name: '', phone: '' } });
  const [pins, setPins] = useState<{ role: string; phone: string; pin: string }[] | null>(null);
  const act = useAction();
  const setLeader = (r: keyof typeof L, k: 'name' | 'phone') => (v: string) => setL((s) => ({ ...s, [r]: { ...s[r], [k]: v } }));
  const save = async () => {
    const r = await act.run(() => api<{ group: Row; delivery: { role: string; phone: string; status: string; pin: string | null }[] }>('/owner/vikundi', { method: 'POST', body: {
      name: f.name, type: f.type, district: f.district, region: f.region, description: f.description, leaders: L,
      ...(vic ? { sharePrice: num(f.sharePrice), maxSharesWeek: num(f.maxSharesWeek), socialFundAmount: num(f.socialFundAmount), loanInterestPct: num(f.loanInterestPct),
        loanMultiplier: num(f.loanMultiplier), loanMaxMonths: num(f.loanMaxMonths) }
        : { contributionAmount: f.contributionAmount ? Number(f.contributionAmount) : undefined, contributionFrequency: f.contributionFrequency }) } }));
    if (!r) return;
    const failed = r.delivery.filter((x) => x.pin);
    if (failed.length) setPins(failed.map((x) => ({ role: x.role, phone: x.phone, pin: x.pin! })));
    else onDone(`Kikundi ${r.group.code} kimefunguliwa. Viongozi wametumiwa PIN kwa SMS.`);
  };
  if (pins) return (
    <Modal open title="SMS hazikufika" onClose={() => onDone('Kikundi kimefunguliwa')} footer={<Button onClick={() => onDone('Kikundi kimefunguliwa')}>Nimewapa</Button>}>
      <Alert kind="warn">SMS za PIN hazikutumwa kwa viongozi hawa. Wape PIN hizi mara moja (watalazimika kuzibadilisha wakiingia):</Alert>
      <ul>{pins.map((p) => <li key={p.phone}>{ROLES[p.role]} · {local(p.phone)} · PIN <strong>{p.pin}</strong></li>)}</ul>
    </Modal>
  );
  return (
    <Modal open size="lg" title="Fungua kikundi kipya" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} onClick={save} disabled={!f.name.trim() || LEADERS.some((r) => !L[r].phone.trim() || !L[r].name.trim()) || (vic && (!f.sharePrice || f.loanInterestPct === ''))}>Fungua kikundi</Button></>}>
      <Alert>{act.error}</Alert>
      <div className="form-grid">
        <TextField label="Jina la kikundi *" value={f.name} onChange={(v) => setF({ ...f, name: v })} placeholder="mf. Familia ya Mzee Juma" />
        <SelectField label="Aina ya kikundi *" value={f.type} onChange={(v) => setF({ ...f, type: v })} options={Object.entries(TYPES).map(([value, label]) => ({ value, label }))} />
        <LocationFields levels={2} value={{ region: f.region, district: f.district }} onChange={(v) => setF((s) => ({ ...s, region: v.region, district: v.district }))} />
        {!vic && <>
          <TextField label="Mchango wa kawaida (TSh, si lazima)" type="number" min={0} value={f.contributionAmount} onChange={(v) => setF({ ...f, contributionAmount: v })} />
          <SelectField label="Mara ngapi" value={f.contributionFrequency} onChange={(v) => setF({ ...f, contributionFrequency: v })} options={[{ value: 'MONTHLY', label: 'Kila mwezi' }, { value: 'WEEKLY', label: 'Kila wiki' }, { value: 'ANY', label: 'Wakati wowote' }]} />
        </>}
      </div>
      {vic && <>
        <div className="form-section">VICOBA Twiga: hisa, mfuko wa jamii na mikopo</div>
        <div className="form-grid">
          <TextField label="Bei ya hisa moja (TSh) *" type="number" min={100} value={f.sharePrice} onChange={(v) => setF({ ...f, sharePrice: v })} placeholder="mf. 2000" />
          <TextField label="Hisa za juu kwa wiki" type="number" min={1} max={20} value={f.maxSharesWeek} onChange={(v) => setF({ ...f, maxSharesWeek: v })} />
          <TextField label="Mfuko wa jamii kwa wiki (TSh, si lazima)" type="number" min={0} value={f.socialFundAmount} onChange={(v) => setF({ ...f, socialFundAmount: v })} placeholder="mf. 1000" />
          <TextField label="Riba ya mkopo kwa mwezi (%) *" type="number" min={0} max={50} value={f.loanInterestPct} onChange={(v) => setF({ ...f, loanInterestPct: v })} placeholder="mf. 10" />
          <TextField label="Mkopo hadi mara ngapi ya hisa" type="number" min={1} max={5} value={f.loanMultiplier} onChange={(v) => setF({ ...f, loanMultiplier: v })} />
          <TextField label="Muda wa juu wa mkopo (miezi)" type="number" min={1} max={12} value={f.loanMaxMonths} onChange={(v) => setF({ ...f, loanMaxMonths: v })} />
        </div>
        <p className="muted" style={{ fontSize: 13 }}>Mfano: hisa {f.sharePrice ? money(f.sharePrice) : 'TSh 2,000'}, hisa 1 hadi {f.maxSharesWeek || 5} kwa wiki. Mwanachama mwenye akiba ya hisa TSh 10,000 anaweza kukopa hadi {money(10000 * (Number(f.loanMultiplier) || 3))}. Mgao wa mwisho wa mzunguko unagawanywa kwa uwiano wa hisa.</p>
      </>}
      <div className="form-section">Viongozi watatu (weka namba ya simu — jina linajitokeza lenyewe)</div>
      {LEADERS.map((r) => (
        <div className="form-grid" key={r}>
          <PhoneNameFields phoneLabel={`Simu ya ${ROLES[r]} *`} nameLabel={`Jina la ${ROLES[r]}`} phone={L[r].phone} onPhone={setLeader(r, 'phone')} name={L[r].name} onName={(v) => setLeader(r, 'name')(v)} emptyHint="" />
        </div>
      ))}
      <p className="muted" style={{ fontSize: 13 }}>Fedha za kikundi zinatolewa <strong>TU viongozi wote watatu wakiidhinisha</strong> kwa PIN zao. Kila kiongozi atapata PIN kwa SMS na ataingia <strong>cooplink.site/vikundi</strong>. Kila mwanachama (viongozi pia) analipa ada ya usajili ya <strong>{money(joinFee)}</strong> mara moja kwa simu ili uanachama wake uwe hai.</p>
    </Modal>
  );
}

/** Msimbo wa 2FA kwa wanaotumia 2FA (seva inauhitaji pamoja na nenosiri) */
function TwoFa({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { user } = useAuth();
  if (!user?.totpEnabled) return null;
  return <TextField label="Msimbo wa 2FA" inputMode="numeric" maxLength={6} value={value} onChange={(v) => onChange(v.replace(/\D/g, ''))} />;
}

/** Mipangilio ya vikundi: ada ya usajili na utumaji wa pesa (Abliner au TeePay) */
function FeeModal({ value, onClose, onDone }: { value: number; onClose: () => void; onDone: () => void }) {
  const cfg = useFetch<Row>('/owner/vikundi/settings');
  const [f, setF] = useState<{ joinFee: string; autoPayout: boolean; autoPayoutMax: string; payoutFeeFrom: string; groupDailyMax: string; payoutProvider: string } | null>(null);
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const act = useAction();
  const v = f ?? (cfg.data ? { joinFee: String(cfg.data.joinFee ?? value), autoPayout: !!cfg.data.autoPayout, autoPayoutMax: String(cfg.data.autoPayoutMax ?? 500000), payoutFeeFrom: cfg.data.payoutFeeFrom === 'COOPLINK' ? 'COOPLINK' : 'GROUP', groupDailyMax: String(cfg.data.groupDailyMax ?? 1000000), payoutProvider: cfg.data.payoutProvider === 'TEEPAY' ? 'TEEPAY' : 'ABLINER' } : null);
  const chk = useFetch<{ configured: boolean; payouts: boolean; message: string; environment?: string; balance?: number }>(v ? `/owner/vikundi/payout-check?provider=${v.payoutProvider}` : null);
  if (!v) return <Modal open title="Mipangilio ya vikundi" onClose={onClose}><Loading /></Modal>;
  const set = (k: Partial<typeof v>) => setF({ ...v, ...k });
  return (
    <Modal open title="Mipangilio ya vikundi" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={!pw} onClick={async () => {
        if (await act.run(() => api('/owner/vikundi/settings', { method: 'PUT', body: { joinFee: Number(v.joinFee), autoPayout: v.autoPayout, autoPayoutMax: Number(v.autoPayoutMax), payoutFeeFrom: v.payoutFeeFrom, groupDailyMax: Number(v.groupDailyMax), payoutProvider: v.payoutProvider, confirmPassword: pw, confirmCode: code || undefined } }))) onDone();
      }}>Hifadhi</Button></>}>
      <Alert>{act.error}</Alert>
      <TextField label="Ada ya usajili (TSh) — mara moja kwa kila mwanachama" type="number" min={500} value={v.joinFee} onChange={(x) => set({ joinFee: x })} />
      <p className="muted" style={{ fontSize: 13 }}>Inatumika kwa vikundi vitakavyofunguliwa baadaye. Vikundi vilivyopo vinabaki na ada yao.</p>
      <div className="form-section">Kutuma pesa za vikundi</div>
      <SelectField label="Pesa zitoke kwenye akaunti ya" value={v.payoutProvider} onChange={(x) => set({ payoutProvider: x, autoPayout: false })}
        options={[{ value: 'ABLINER', label: 'Abliner — michango ya vikundi inakusanywa hapa' }, { value: 'TEEPAY', label: 'TeePay' }]} />
      {chk.loading || !chk.data ? <Loading /> : <Alert kind={chk.data.payouts ? 'ok' : 'warn'}>{chk.data.message}{chk.data.environment ? ` (${chk.data.environment})` : ''}
        {typeof chk.data.balance === 'number' && <div style={{ marginTop: 4 }}>Salio la akaunti sasa: <strong>{money(chk.data.balance)}</strong> <span className="muted">(linaonekana kwa wafanyakazi wa CoopLink tu — vikundi havilioni)</span></div>}</Alert>}
      <label className="check"><input type="checkbox" checked={v.autoPayout} onChange={(e) => set({ autoPayout: e.target.checked })} disabled={!chk.data?.payouts && !v.autoPayout} />
        <span>Mfumo utume pesa wenyewe mara viongozi wakipitisha (msaada, mikopo, mgao)</span></label>
      <TextField label="Kiasi cha juu kinachotumwa chenyewe (TSh)" type="number" min={1000} value={v.autoPayoutMax} onChange={(x) => set({ autoPayoutMax: x })} />
      <TextField label="Jumla ya juu kwa kikundi kimoja kwa siku (TSh)" type="number" min={1000} value={v.groupDailyMax} onChange={(x) => set({ groupDailyMax: x })} />
      <p className="muted" style={{ fontSize: 13 }}>Zaidi ya viwango hivi, ombi linasubiri mfanyakazi wa Fedha abonyeze "Tuma" kwenye Dawati la malipo.</p>
      <SelectField label="Makato ya kutuma yanabebwa na" value={v.payoutFeeFrom} onChange={(x) => set({ payoutFeeFrom: x })}
        options={[{ value: 'GROUP', label: 'Kikundi husika — yanatoka kwenye fedha za kikundi' }, { value: 'COOPLINK', label: 'CoopLink' }]} />
      <p className="muted" style={{ fontSize: 13 }}>Kwa hali zote mbili mlengwa anapokea kiasi kamili kilichoidhinishwa. Fedha za kikundi zisipotosha kiasi + makato, pesa haitumwi.</p>
      <p className="muted" style={{ fontSize: 13 }}>Kabla ya kutuma, mfumo unahakiki: utaratibu wa idhini umefuatwa, kiasi ni kile kilichoidhinishwa tu, fedha za kikundi zinatosha kiasi + makato, na salio la akaunti linatosha.{v.payoutProvider === 'ABLINER' ? ' Abliner inatuma shilingi kamili, kuanzia TSh 5,000 — chini ya hapo lipa kwa mkono.' : ''}</p>
      <TextField label="Nenosiri unalotumia kuingia (si PIN)" type="password" value={pw} onChange={setPw} autoComplete="current-password" />
      <TwoFa value={code} onChange={setCode} />
    </Modal>
  );
}

function Payouts({ onChange }: { onChange: () => void }) {
  const { has } = useAuth();
  const d = useFetch<{ queue: Row[]; recent: Row[]; loans: Row[]; shareouts: Row[]; providerReady: boolean; providerLabel: string; settings: Row }>('/owner/vikundi/payouts');
  const [fix, setFix] = useState<{ payout: Row; to: string } | null>(null);
  const [pay, setPay] = useState<Row | null>(null);
  const [send, setSend] = useState<{ title: string; to: string; amount: string; path: string; note: string } | null>(null);
  const [tp, setTp] = useState<{ purpose: string; refId: string; lineMemberId?: string; to: string; amount: string } | null>(null);
  if (!d.data) return <Loading />;
  const canPay = has('vikundi.payout');
  const PL = d.data.providerLabel ?? 'Abliner';
  // hali ya malipo + kitufe cha "Tuma kwa <akaunti>" kwa kila kitu kwenye dawati
  const tpCell = (x: Row, purpose: string, refId: string, to: string, amount: string, lineMemberId?: string) => {
    const p = x.payout as Row | null;
    const live = p && ['QUOTING', 'SENDING', 'PENDING', 'UNKNOWN'].includes(p.status);
    return <>
      {p && <div style={{ fontSize: 12, marginBottom: 4 }}><Badge status={PO_ST[p.status]?.[0] ?? p.status} label={PO_ST[p.status]?.[1] ?? p.status} />
        {p.status === 'FAILED' && p.lastError && <div style={{ color: 'var(--danger, #b42318)', maxWidth: 260 }}>{p.lastError}</div>}
        {live && <div className="muted">{p.provider === 'TEEPAY' ? 'TeePay' : 'Abliner'} {p.reference ?? ''} · {dateTime(p.createdAt)}</div>}
        {live && p.lastError && <div style={{ color: 'var(--warn, #b54708)', maxWidth: 260 }}>{p.lastError}</div>}
        {live && canPay && Date.now() - new Date(p.createdAt).getTime() > 15 * 60_000 && <Button size="sm" variant="ghost" onClick={() => setFix({ payout: p, to })}>Thibitisha matokeo</Button>}</div>}
      {canPay && d.data!.providerReady && !live && <Button size="sm" onClick={() => setTp({ purpose, refId, lineMemberId, to, amount })}>Tuma kwa {PL}</Button>}
    </>;
  };
  return (
    <>
      <Alert kind={d.data.settings?.autoPayout ? 'ok' : 'warn'}>{!d.data.providerReady ? `${PL} haijawekwa kwenye Railway — malipo yote yanatumwa kwa mkono.`
        : d.data.settings?.autoPayout ? `Mfumo unatuma pesa wenyewe kupitia ${PL} mara viongozi wakipitisha (hadi ${money(d.data.settings.autoPayoutMax)}). Zaidi ya hapo au yakishindwa, yanabaki hapa.`
        : `Utumaji wa moja kwa moja umezimwa — bonyeza "Tuma kwa ${PL}" au "Nimetuma kwa mkono". Washa kwenye Mipangilio.`}</Alert>
      <Section pad={false} title="Msaada ulioidhinishwa — unasubiri kutumwa">
        {d.data.queue.length === 0 ? <Empty>Hakuna msaada unaosubiri kutumwa.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Ombi</th><th>Kikundi</th><th>Mnufaika</th><th className="num">Kiasi</th><th>Viongozi</th><th /></tr></thead>
            <tbody>{d.data.queue.map((x) => (
              <tr key={x.id}>
                <td><strong>{x.expense_no}</strong><div className="muted" style={{ fontSize: 12 }}>{CAT[x.category] ?? x.category} · {dateTime(x.approved_at)}</div></td>
                <td>{x.groupName}<div className="muted" style={{ fontSize: 12 }}>{x.groupCode}</div></td>
                <td>{x.beneficiary_name}<div className="muted" style={{ fontSize: 12 }}>Tuma kwa: <strong>{local(x.payout_phone)}</strong>{x.payout_name ? ` · ${x.payout_name}` : ''}</div></td>
                <td className="num"><strong>{money(x.amount)}</strong></td>
                <td style={{ fontSize: 12 }}>{(x.decisions as Row[]).map((dd) => <div key={dd.memberId}>{dd.decision === 'APPROVE' ? '✓' : '✗'} {dd.name} ({ROLES[dd.role] ?? dd.role})</div>)}</td>
                <td style={{ textAlign: 'right' }}>{tpCell(x, 'EXPENSE', x.id, `${x.beneficiary_name} (${local(x.payout_phone)})`, x.amount)}
                  {canPay && !['QUOTING', 'SENDING', 'PENDING', 'UNKNOWN'].includes(x.payout?.status) && <div style={{ marginTop: 4 }}><Button size="sm" variant="ghost" onClick={() => setPay(x)}>Nimetuma kwa mkono</Button></div>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section pad={false} title="VICOBA: mikopo iliyoidhinishwa — inasubiri kutumwa">
        {d.data.loans.length === 0 ? <Empty>Hakuna mkopo unaosubiri kutumwa.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Mkopo</th><th>Kikundi</th><th>Mkopaji</th><th className="num">Kiasi</th><th className="num">Atarejesha</th><th /></tr></thead>
            <tbody>{d.data.loans.map((x) => (
              <tr key={x.id}>
                <td><strong>{x.loanNo}</strong><div className="muted" style={{ fontSize: 12 }}>miezi {x.months} · {dateTime(x.approvedAt)}</div></td>
                <td>{x.groupName}<div className="muted" style={{ fontSize: 12 }}>{x.groupCode}</div></td>
                <td>{x.name} ({x.memberNo})<div className="muted" style={{ fontSize: 12 }}>Tuma kwa: <strong>{x.payoutPhone}</strong></div></td>
                <td className="num"><strong>{money(x.principal)}</strong></td><td className="num">{money(x.totalDue)}</td>
                <td style={{ textAlign: 'right' }}>{tpCell(x, 'LOAN', x.id, `${x.name} (${x.payoutPhone})`, x.principal)}{canPay && !['QUOTING', 'SENDING', 'PENDING', 'UNKNOWN'].includes(x.payout?.status) && <Button size="sm" variant="ghost" onClick={() => setSend({ title: `Tuma mkopo · ${x.loanNo}`, to: `${x.name} (${x.payoutPhone})`, amount: x.principal, path: `/owner/vikundi/loans/${x.id}/disbursed`, note: 'Mkopaji atapata SMS yenye kiasi cha kurejesha na tarehe ya mwisho.' })}>Nimetuma kwa mkono</Button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section pad={false} title="VICOBA: mgao wa mzunguko — kila mwanachama">
        {d.data.shareouts.length === 0 ? <Empty>Hakuna mgao unaosubiri kulipwa.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Kikundi</th><th>Mwanachama</th><th className="num">Hisa</th><th className="num">Mgao</th><th /></tr></thead>
            <tbody>{d.data.shareouts.map((x) => (
              <tr key={x.shareoutId + x.memberId}>
                <td>{x.groupName}<div className="muted" style={{ fontSize: 12 }}>{x.groupCode} · mzunguko {x.cycleNo}</div></td>
                <td>{x.name} ({x.memberNo})<div className="muted" style={{ fontSize: 12 }}>Tuma kwa: <strong>{x.phone}</strong></div></td>
                <td className="num">{x.shares}</td><td className="num"><strong>{money(x.payout)}</strong></td>
                <td style={{ textAlign: 'right' }}>{tpCell(x, 'SHAREOUT', x.shareoutId, `${x.name} (${x.phone})`, x.payout, x.memberId)}{canPay && !['QUOTING', 'SENDING', 'PENDING', 'UNKNOWN'].includes(x.payout?.status) && <Button size="sm" variant="ghost" onClick={() => setSend({ title: `Lipa mgao · ${x.groupCode}`, to: `${x.name} (${x.phone})`, amount: x.payout, path: `/owner/vikundi/shareouts/${x.shareoutId}/lines/${x.memberId}/paid`, note: 'Mwanachama atapata SMS ya kuthibitisha mgao wake.' })}>Nimelipa kwa mkono</Button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section pad={false} title="Yaliyolipwa karibuni">
        {d.data.recent.length === 0 ? <Empty>Bado hakuna.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Ombi</th><th>Kikundi</th><th>Mnufaika</th><th className="num">Kiasi</th><th>Kumbukumbu</th></tr></thead>
            <tbody>{d.data.recent.map((x) => (
              <tr key={x.id}><td>{x.expense_no}</td><td>{x.groupName}</td><td>{x.beneficiary_name}</td><td className="num">{money(x.amount)}</td>
                <td style={{ fontSize: 12 }}>{x.paid_ref} · {x.paid_method}<div className="muted">{dateTime(x.paid_at)}</div></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      {pay && <PaidModal x={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); d.reload(); onChange(); }} />}
      {send && <SendModal x={send} onClose={() => setSend(null)} onDone={() => { setSend(null); d.reload(); onChange(); }} />}
      {fix && <ResolveModal x={fix} onClose={() => setFix(null)} onDone={() => { setFix(null); d.reload(); onChange(); }} />}
      {tp && <TeePaySend x={tp} label={PL} onClose={() => setTp(null)} onDone={() => { setTp(null); d.reload(); onChange(); }} />}
    </>
  );
}

const PO_ST: Record<string, [string, string]> = { QUOTING: ['PENDING', 'Inaandaliwa'], SENDING: ['PENDING', 'Inatumwa'], PENDING: ['PENDING', 'Inashughulikiwa'],
  UNKNOWN: ['PENDING', 'Inahakikiwa'], SUCCEEDED: ['ACTIVE', 'Imetumwa'], FAILED: ['REJECTED', 'Imeshindwa'] };

/** Malipo ambayo mtoa huduma hajathibitisha kwa dakika 15+: mfanyakazi anakagua dashboard ya Abliner/TeePay na kuthibitisha */
function ResolveModal({ x, onClose, onDone }: { x: { payout: Row; to: string }; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ outcome: '', reference: '', note: '', confirmPassword: '', confirmCode: '' });
  const act = useAction();
  const prov = x.payout.provider === 'TEEPAY' ? 'TeePay' : 'Abliner';
  return (
    <Modal open title="Thibitisha matokeo ya malipo" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={!f.outcome || !f.confirmPassword || f.note.trim().length < 5 || (f.outcome === 'SUCCEEDED' && !f.reference.trim())} onClick={async () => {
        if (await act.run(() => api(`/owner/vikundi/payouts/${x.payout.id}/resolve`, { method: 'POST', body: f }))) onDone();
      }}>Thibitisha</Button></>}>
      <Alert>{act.error}</Alert>
      <p><strong>{money(x.payout.amount)}</strong> kwa <strong>{x.to}</strong>. {prov} haijathibitisha matokeo. Fungua dashboard ya {prov}, tafuta muamala huu, kisha chagua ulichoona.</p>
      <p className="muted" style={{ fontSize: 13 }}>Kabla ya kukubali uthibitisho wako, mfumo unauliza {prov} tena — {prov} ikitoa jibu la mwisho, jibu hilo ndilo linalotumika.</p>
      <SelectField label="Kwenye dashboard ya mtoa huduma" value={f.outcome} onChange={(v) => setF({ ...f, outcome: v })}
        options={[{ value: '', label: '— Chagua —' }, { value: 'SUCCEEDED', label: 'Pesa imetumwa na imefika' }, { value: 'FAILED', label: 'Pesa HAIKUTUMWA (hakuna muamala / umeshindwa)' }]} />
      {f.outcome === 'SUCCEEDED' && <TextField label={`Kumbukumbu ya muamala (${prov})`} value={f.reference} onChange={(v) => setF({ ...f, reference: v })} />}
      <TextField label="Ulichoona (maelezo mafupi)" value={f.note} onChange={(v) => setF({ ...f, note: v })} />
      <TextField label="Nenosiri lako" type="password" value={f.confirmPassword} onChange={(v) => setF({ ...f, confirmPassword: v })} autoComplete="current-password" />
      <TwoFa value={f.confirmCode} onChange={(v) => setF({ ...f, confirmCode: v })} />
    </Modal>
  );
}

/** Tuma kupitia akaunti iliyochaguliwa (Abliner / TeePay) sasa (nenosiri) — matokeo yanaonekana papo hapo */
function TeePaySend({ x, label, onClose, onDone }: { x: { purpose: string; refId: string; lineMemberId?: string; to: string; amount: string }; label: string; onClose: () => void; onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [res, setRes] = useState<Row | null>(null);
  const act = useAction();
  return (
    <Modal open title={`Tuma kwa ${label}`} onClose={res ? onDone : onClose}
      footer={res ? <Button onClick={onDone}>Sawa</Button> : <><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={!pw} onClick={async () => {
        const r = await act.run(() => api<Row>('/owner/vikundi/payouts/send', { method: 'POST', body: { purpose: x.purpose, refId: x.refId, lineMemberId: x.lineMemberId, confirmPassword: pw, confirmCode: code || undefined } }));
        if (r) setRes(r.payout ?? r);
      }}>Tuma {money(x.amount)}</Button></>}>
      <Alert>{act.error}</Alert>
      {res ? <Alert kind={res.status === 'SUCCEEDED' ? 'ok' : res.status === 'FAILED' ? 'error' : 'warn'}>
        {res.status === 'SUCCEEDED' ? `Imetumwa. Kumbukumbu ya ${label}: ${res.reference}. Wahusika wamejulishwa kwa SMS.`
          : res.status === 'FAILED' ? `Imeshindwa: ${res.lastError ?? ''}. Hakuna pesa iliyotoka — unaweza kujaribu tena au kulipa kwa mkono.`
          : `${label} inashughulikia. Matokeo yatathibitishwa yenyewe (webhook / ukaguzi wa kila dakika 2).`}</Alert>
      : <>
        <p>Mfumo utatuma <strong>{money(x.amount)}</strong> kwa <strong>{x.to}</strong> kutoka salio la {label}. Makato ya kutuma yanakaguliwa kwanza; itawekwa "Imelipwa" TU {label} ikithibitisha.</p>
        <TextField label="Nenosiri lako" type="password" value={pw} onChange={setPw} autoComplete="current-password" />
        <TwoFa value={code} onChange={setCode} />
      </>}
    </Modal>
  );
}

/** VICOBA: CoopLink imetuma mkopo / mgao — kumbukumbu halisi ya muamala na nenosiri */
function SendModal({ x, onClose, onDone }: { x: { title: string; to: string; amount: string; path: string; note: string }; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ method: 'MOBILE_MONEY', reference: '', confirmPassword: '', confirmCode: '' });
  const act = useAction();
  return (
    <Modal open title={x.title} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={f.reference.trim().length < 4 || !f.confirmPassword}
        onClick={async () => { if (await act.run(() => api(x.path, { method: 'POST', body: f }))) onDone(); }}>Thibitisha</Button></>}>
      <Alert kind="warn">Bonyeza hapa TU baada ya kutuma {money(x.amount)} kwa {x.to}. {x.note}</Alert>
      <Alert>{act.error}</Alert>
      <SelectField label="Njia" value={f.method} onChange={(v) => setF({ ...f, method: v })} options={[{ value: 'MOBILE_MONEY', label: 'Simu (M-Pesa, Airtel Money, Mixx, HaloPesa)' }, { value: 'BANK', label: 'Benki' }, { value: 'CASH', label: 'Taslimu' }]} />
      <TextField label="Kumbukumbu ya muamala *" value={f.reference} onChange={(v) => setF({ ...f, reference: v })} placeholder="mf. namba ya muamala wa M-Pesa" />
      <TextField label="Nenosiri lako" type="password" value={f.confirmPassword} onChange={(v) => setF({ ...f, confirmPassword: v })} autoComplete="current-password" />
      <TwoFa value={f.confirmCode} onChange={(v) => setF({ ...f, confirmCode: v })} />
    </Modal>
  );
}

function PaidModal({ x, onClose, onDone }: { x: Row; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ method: 'MOBILE_MONEY', reference: '', note: '', confirmPassword: '', confirmCode: '' });
  const act = useAction();
  return (
    <Modal open title={`Tuma msaada · ${x.expense_no}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={f.reference.trim().length < 4 || !f.confirmPassword}
        onClick={async () => { if (await act.run(() => api(`/owner/vikundi/expenses/${x.id}/paid`, { method: 'POST', body: f }))) onDone(); }}>Thibitisha malipo</Button></>}>
      <Alert kind="warn">Bonyeza hapa TU baada ya kutuma {money(x.amount)} kwa {x.beneficiary_name} ({local(x.payout_phone)}). Wanachama wote watapata SMS ya taarifa na salio jipya.</Alert>
      <Alert>{act.error}</Alert>
      <SelectField label="Njia" value={f.method} onChange={(v) => setF({ ...f, method: v })} options={[{ value: 'MOBILE_MONEY', label: 'Simu (M-Pesa, Airtel Money, Mixx, HaloPesa)' }, { value: 'BANK', label: 'Benki' }, { value: 'CASH', label: 'Taslimu' }]} />
      <TextField label="Kumbukumbu ya muamala *" value={f.reference} onChange={(v) => setF({ ...f, reference: v })} placeholder="mf. namba ya muamala wa M-Pesa" />
      <TextField label="Maelezo (si lazima)" value={f.note} onChange={(v) => setF({ ...f, note: v })} />
      <TextField label="Nenosiri lako" type="password" value={f.confirmPassword} onChange={(v) => setF({ ...f, confirmPassword: v })} autoComplete="current-password" />
      <TwoFa value={f.confirmCode} onChange={(v) => setF({ ...f, confirmCode: v })} />
    </Modal>
  );
}

export function OwnerVikundiDetail() {
  const { id } = useParams();
  const { has } = useAuth();
  const d = useFetch<{ group: Row; members: Row[]; balance: Row; payments: Row[]; expenses: Row[]; smsHealth: Row; vicoba: Row | null; health: Row[] }>(`/owner/vikundi/${id}`);
  const [tool, setTool] = useState<{ kind: 'phone' | 'leader' | 'restore' | 'sms'; m?: Row } | null>(null);
  const [hist, setHist] = useState(false);
  const [add, setAdd] = useState(false);
  const [status, setStatus] = useState(false);
  const [ok, setOk] = useState<string | null>(null);
  const [pinFor, setPinFor] = useState<Row | null>(null);
  if (!d.data) return <Loading />;
  const { group: g, members, balance: b, payments, expenses, vicoba: v } = d.data;
  return (
    <div className="stack">
      <PageHead title={g.name} sub={<>{g.code}{g.accountNo ? ` · namba ya kikundi ${g.accountNo}` : ''} · {TYPES[g.type] ?? g.type} · ada ya usajili {money(g.joinFee)} · imefunguliwa {date(g.createdAt)}</>}>
        <Link className="btn btn-secondary" to="/owner/vikundi">← Vikundi</Link>
        {has('vikundi.manage') && <Button variant="secondary" onClick={() => setAdd(true)}>+ Mwanachama</Button>}
        {has('vikundi.manage') && <Button variant="secondary" onClick={() => setTool({ kind: 'leader' })}>Badilisha kiongozi</Button>}
        {has('vikundi.manage') && <Button variant="secondary" onClick={() => setTool({ kind: 'sms' })}>Tuma SMS</Button>}
        {has('vikundi.manage') && <Button variant={g.status === 'ACTIVE' ? 'danger' : 'primary'} onClick={() => setStatus(true)}>{g.status === 'ACTIVE' ? 'Simamisha' : 'Washa tena'}</Button>}
      </PageHead>
      <Alert kind="ok">{ok}</Alert>
      <SmsHealth h={d.data.smsHealth} group onFixed={(m) => { setOk(m ?? 'SMS za vikundi zimewashwa'); d.reload(); }} />
      <HealthCard issues={d.data.health ?? []} />
      {tool && <ToolModal x={tool} members={members} groupId={g.id} onClose={() => setTool(null)} onDone={(m) => { setTool(null); setOk(m); d.reload(); }} />}
      {pinFor && <ResendPin m={pinFor} onClose={() => setPinFor(null)} onDone={(msg) => { setPinFor(null); setOk(msg); d.reload(); }} />}
      {g.status !== 'ACTIVE' && <Alert kind="warn">Kikundi kimesimamishwa: {g.statusReason}. Michango na maombi mapya hayapokelewi.</Alert>}
      {v ? <>
        <div className="grid grid-4">
          <Stat label="Mfuko wa mikopo" value={money(v.funds.loanFund)} tone="green" hint={`Inapatikana kwa mikopo ${money(v.funds.loanAvailable)}`} />
          <Stat label={`Hisa (mzunguko ${v.settings.cycleNo})`} value={String(v.funds.cycleShares)} hint={`${money(v.funds.cycleValue)} · wanahisa ${v.funds.shareholders} · ${money(v.settings.sharePrice)}/hisa`} />
          <Stat label="Mikopo iliyo nje" value={money(v.funds.loansOut)} hint={`Marejesho yote ${money(v.funds.repaid)}`} />
          <Stat label="Mfuko wa jamii" value={money(v.funds.socialFund)} hint={`Msaada uliotolewa ${money(v.funds.expensesPaid)}`} />
        </div>
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>Kanuni: hisa 1–{v.settings.maxSharesWeek} kwa wiki · mfuko wa jamii {v.settings.socialFundAmount ? money(v.settings.socialFundAmount) : 'kiasi chochote'} · mkopo hadi mara {v.settings.loanMultiplier} ya hisa, riba {Number(v.settings.loanInterestPct)}% kwa mwezi, miezi {v.settings.loanMaxMonths} · mzunguko {v.settings.cycleNo} ulianza {date(v.settings.cycleStartedAt)}</p>
      </> : <div className="grid grid-4">
        <Stat label="Salio la kikundi" value={money(b.balance)} tone="green" />
        <Stat label="Linalopatikana kwa maombi" value={money(b.available)} hint={Number(b.reserved) > 0 ? `${money(b.reserved)} zimeidhinishwa, hazijatumwa` : undefined} />
        <Stat label="Michango yote" value={money(b.collected)} hint={`Wachangiaji ${b.contributors}`} />
        <Stat label="Msaada uliotolewa" value={money(b.paid)} />
      </div>}
      <Section pad={false} title={`Wanachama (${members.length})`}>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Namba</th><th>Jina</th><th>Cheo</th><th>Simu</th><th className="num">{v ? `Hisa (mzunguko ${v.settings.cycleNo})` : 'Michango'}</th><th>Hali</th><th>SMS ya kuingia</th>{has('vikundi.manage') && <th />}</tr></thead>
          <tbody>{members.map((m) => (
            <tr key={m.id}><td>{m.memberNo}</td><td>{m.name}</td><td>{ROLES[m.role]}</td><td>{local(m.phone)}</td>
              {v ? (() => { const sh = (v.memberShares as Row[]).find((x) => x.memberId === m.id); return <td className="num">{sh?.shares ?? 0}<div className="muted" style={{ fontSize: 12 }}>{money(sh?.value ?? 0)}</div></td>; })()
                : <td className="num">{money(m.total)}<div className="muted" style={{ fontSize: 12 }}>mara {m.count}</div></td>}
              <td><Badge status={MST[m.status]?.[0] ?? m.status} label={MST[m.status]?.[1]} /></td>
              <td style={{ fontSize: 12, maxWidth: 260 }}><AccessSms s={m.accessSms} /></td>
              {has('vikundi.manage') && <td><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {m.status !== 'LEFT' ? <>
                  <Button size="sm" variant="secondary" onClick={() => setPinFor(m)}>PIN mpya</Button>
                  <Button size="sm" variant="ghost" onClick={() => setTool({ kind: 'phone', m })}>Badilisha namba</Button>
                </> : <Button size="sm" variant="ghost" onClick={() => setTool({ kind: 'restore', m })}>Rejesha</Button>}</div></td>}</tr>
          ))}</tbody>
        </table></div>
      </Section>
      {v && <Section pad={false} title={`Mikopo (${v.loans.length})`}>
        {v.loans.length === 0 ? <Empty>Bado hakuna mkopo.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Mkopo</th><th>Mkopaji</th><th className="num">Kiasi</th><th className="num">Riba</th><th className="num">Imelipwa</th><th className="num">Deni</th><th>Hali</th></tr></thead>
            <tbody>{(v.loans as Row[]).map((l) => (
              <tr key={l.id}><td>{l.loanNo}<div className="muted" style={{ fontSize: 12 }}>{date(l.createdAt)} · miezi {l.months}{l.dueDate ? ` · mwisho ${date(l.dueDate)}` : ''}</div></td>
                <td>{l.name}<div className="muted" style={{ fontSize: 12 }}>{l.memberNo}</div></td>
                <td className="num">{money(l.principal)}</td><td className="num">{money(l.interest)}</td><td className="num">{money(l.paid)}</td>
                <td className="num"><strong>{['DISBURSED'].includes(l.status) ? money(l.outstanding) : '—'}</strong></td>
                <td><Badge status={LOAN_ST[l.status]?.[0] ?? l.status} label={LOAN_ST[l.status]?.[1]} />{l.disbursedRef && <div className="muted" style={{ fontSize: 12 }}>kumb. {l.disbursedRef}</div>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>}
      {v && (v.shareouts as Row[]).length > 0 && <Section pad={false} title="Mgao wa mizunguko">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Mzunguko</th><th className="num">Hisa</th><th className="num">Akiba</th><th className="num">Faida</th><th className="num">Imegawanywa</th><th>Hali</th></tr></thead>
          <tbody>{(v.shareouts as Row[]).map((s) => (
            <tr key={s.id}><td>Mzunguko {s.cycleNo}<div className="muted" style={{ fontSize: 12 }}>{date(s.createdAt)}</div></td><td className="num">{s.totalShares ?? '—'}</td>
              <td className="num">{s.savings ? money(s.savings) : '—'}</td><td className="num">{s.profit ? money(s.profit) : '—'}</td><td className="num">{s.fund ? money(s.fund) : '—'}</td>
              <td>{({ PENDING_APPROVAL: 'Inasubiri idhini', APPROVED: 'Inalipwa na CoopLink', PAID: 'Imelipwa yote', REJECTED: 'Imekataliwa', CANCELLED: 'Imeghairiwa' } as Record<string, string>)[s.status] ?? s.status}</td></tr>
          ))}</tbody>
        </table></div>
      </Section>}
      <Section pad={false} title={v ? 'Msaada (kutoka mfuko wa jamii)' : 'Matumizi / msaada'}>
        {expenses.length === 0 ? <Empty>Bado hakuna ombi la matumizi.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Ombi</th><th>Mnufaika</th><th>Sababu</th><th className="num">Kiasi</th><th>Hali</th></tr></thead>
            <tbody>{expenses.map((x) => (
              <tr key={x.id}><td>{x.expenseNo}<div className="muted" style={{ fontSize: 12 }}>{CAT[x.category]} · {date(x.createdAt)}</div></td><td>{x.beneficiaryName}</td>
                <td style={{ fontSize: 13 }}>{x.reason}</td><td className="num">{money(x.amount)}</td>
                <td><Badge status={XST[x.status]?.[0] ?? x.status} label={XST[x.status]?.[1]} />{x.paidRef && <div className="muted" style={{ fontSize: 12 }}>kumb. {x.paidRef}</div>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      <Section pad={false} title="Malipo ya simu (ada na michango)">
        {payments.length === 0 ? <Empty>Bado hakuna malipo.</Empty> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Tarehe</th><th>Mwanachama</th><th>Aina</th><th className="num">Kiasi</th><th>Hali</th><th>Risiti</th><th>SMS ya risiti</th><th /></tr></thead>
            <tbody>{payments.map((p) => (
              <tr key={p.id}><td>{dateTime(p.paidAt ?? p.createdAt)}</td><td>{p.name}<div className="muted" style={{ fontSize: 12 }}>{p.memberNo} · {local(p.phone)}</div></td>
                <td>{KIND[p.kind] ?? p.kind}{p.shares ? ` (${p.shares})` : ''}</td><td className="num">{money(p.amount)}</td>
                <td><Badge status={PST[p.status]?.[0] ?? p.status} label={PST[p.status]?.[1]} />{p.status === 'FAILED' && (p.statusDetail || p.lastError) && <div className="muted" style={{ fontSize: 11 }}>{(p.statusDetail || p.lastError)?.slice(0, 80)}</div>}</td>
                <td>{p.receiptNo ?? '—'}</td>
                <td style={{ fontSize: 12, maxWidth: 220 }}>{p.status === 'SUCCEEDED' ? (p.receiptSms ? <AccessSms s={p.receiptSms} /> : <span className="muted">Haikutumwa (aina ya SMS imezimwa?)</span>) : '—'}</td>
                <td>{['PENDING', 'SENDING'].includes(p.status) && <Button size="sm" variant="ghost" onClick={async () => { await api(`/owner/vikundi/payments/${p.id}/sync`, { method: 'POST' }).catch(() => null); d.reload(); }}>Hakiki</Button>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Section>
      {hist ? <History groupId={g.id} /> : <Button variant="secondary" onClick={() => setHist(true)}>Onyesha historia ya kikundi (kila kilichofanyika)</Button>}
      {add && <AddMember groupId={g.id} onClose={() => setAdd(false)} onDone={(m) => { setAdd(false); setOk(m); d.reload(); }} />}
      {status && <StatusModal g={g} onClose={() => setStatus(false)} onDone={() => { setStatus(false); d.reload(); }} />}
    </div>
  );
}

function AddMember({ groupId, onClose, onDone }: { groupId: string; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: '', phone: '', role: 'MWANACHAMA' });
  const act = useAction();
  return (
    <Modal open title="Ongeza mwanachama" onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={!f.name || !f.phone} onClick={async () => {
        const r = await act.run(() => api<{ member: Row; delivery: { status: string; error?: string | null; pin: string | null } }>(`/owner/vikundi/${groupId}/members`, { method: 'POST', body: f }));
        if (r) onDone(r.delivery.pin ? `${r.member.memberNo} ameongezwa. SMS haikutumwa${r.delivery.error ? ` (${r.delivery.error})` : ''} — mpe PIN ${r.delivery.pin} (ataibadilisha akiingia).` : `${r.member.memberNo} ameongezwa na kutumiwa SMS ya uanachama.`);
      }}>Ongeza</Button></>}>
      <Alert>{act.error}</Alert>
      <PhoneNameFields phone={f.phone} onPhone={(v) => setF((s) => ({ ...s, phone: v }))} name={f.name} onName={(v) => setF((s) => ({ ...s, name: v }))} autoFocus />
      <SelectField label="Cheo" value={f.role} onChange={(v) => setF({ ...f, role: v })} options={Object.entries(ROLES).map(([value, label]) => ({ value, label }))} />
    </Modal>
  );
}

/** Kwa nini SMS za vikundi hazifiki: swichi, aina zilizozimwa, mtoa huduma, makosa ya karibuni */
function SmsHealth({ h, group, onFixed }: { h?: Row; group?: boolean; onFixed?: (msg?: string) => void }) {
  const { has } = useAuth();
  const [pw, setPw] = useState('');
  const act = useAction();
  const retry = useAction();
  if (!h) return null;
  const enable = async () => {
    const r = await act.run(() => api('/owner/sms/events', { method: 'PUT', body: { events: Object.fromEntries((h.disabled as Row[]).map((x) => [x.kind, true])), confirmPassword: pw } }));
    if (r) { setPw(''); onFixed?.(); }
  };
  const c = h.last7Days ?? {};
  const issues = !h.mainSwitch || !h.provider || h.disabled.length > 0 || h.errors.length > 0 || c.queued > 0;
  if (!issues && !c.waiting) return null;
  return (
    <div className="stack" style={{ gap: 8 }}>
      {!h.mainSwitch && <Alert>Swichi kuu ya SMS imezimwa — hakuna SMS yoyote inayotumwa. Iwashe kwenye <Link to="/owner/sms">SMS Center</Link>.</Alert>}
      {!h.provider && <Alert>Mtoa huduma wa SMS hajasanidiwa (ASTRACALL_API_KEY haipo kwenye Railway).</Alert>}
      {h.disabled.length > 0 && <Alert kind="warn">SMS hizi za vikundi <b>zimezimwa</b>, kwa hiyo hazitumwi kabisa: {h.disabled.map((x: Row) => x.label).join(' · ')}.
        {has('system.manage') ? <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
          <input className="input" type="password" placeholder="Nenosiri lako" value={pw} onChange={(e) => setPw(e.target.value)} style={{ maxWidth: 220 }} />
          <Button size="sm" busy={act.busy} disabled={!pw} onClick={enable}>Washa SMS zote za vikundi</Button>{act.error && <span style={{ color: 'var(--danger, #b42318)' }}>{act.error}</span>}</span>
          : <> Mwombe Owner aziwashe kwenye SMS Center.</>}</Alert>}
      {h.errors.length > 0 && <Alert>SMS {group ? 'za kikundi hiki ' : 'za vikundi '}zilizoshindwa (siku 7): {h.errors.map((e: Row) => `${e.error} (mara ${e.n}, mwisho ${dateTime(e.last)})`).join(' · ')}
        {h.retryable > 0 && has('vikundi.manage') && <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
          <Button size="sm" busy={retry.busy} onClick={async () => { const r = await retry.run(() => api<{ requeued: number }>('/owner/vikundi/sms/retry', { method: 'POST' })); if (r) onFixed?.(`SMS ${r.requeued} zimerudishwa kwenye foleni na zinatumwa tena`); }}>Tuma tena SMS {h.retryable} zilizoshindwa</Button>
          <span className="muted" style={{ fontSize: 12 }}>Risiti na taarifa tu. SMS za PIN zitumwe kwa kitufe "PIN mpya" cha mwanachama.</span></span>}</Alert>}
      {c.queued > 0 && <Alert kind="warn">SMS {c.queued} ziko kwenye foleni na bado hazijatumwa. Zinatumwa ndani ya dakika moja; zikibaki, angalia SMS Center.</Alert>}
      {c.waiting > 0 && <Alert kind="warn">SMS {c.waiting} zinasubiri asubuhi (saa za utulivu, usiku) — zitatumwa zenyewe.</Alert>}
    </div>
  );
}

const SMS_ST: Record<string, [string, string]> = { DELIVERED: ['ACTIVE', 'Imefika'], SENT: ['PENDING', 'Imetumwa'], QUEUED: ['PENDING', 'Foleni'], FAILED: ['REJECTED', 'Imeshindwa'], SKIPPED: ['REJECTED', 'Haikutumwa'] };
function AccessSms({ s }: { s: Row | null }) {
  if (!s) return <span className="muted">Hakuna SMS iliyorekodiwa</span>;
  return <><Badge status={SMS_ST[s.status]?.[0] ?? s.status} label={SMS_ST[s.status]?.[1] ?? s.status} /> <span className="muted">{dateTime(s.at)}</span>
    {s.error && <div style={{ color: 'var(--danger, #b42318)' }}>{s.error}</div>}</>;
}

/** PIN mpya: kwa SMS, au (SMS isipofika kabisa) ionyeshwe hapa baada ya kuthibitisha nenosiri */
function ResendPin({ m, onClose, onDone }: { m: Row; onClose: () => void; onDone: (msg: string) => void }) {
  const [pw, setPw] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const act = useAction();
  const go = async (mode: 'SMS' | 'SCREEN') => {
    const r = await act.run(() => api<{ delivery: { status: string; error: string | null; pin: string | null } }>(`/owner/vikundi/members/${m.id}/resend`, { method: 'POST', body: { mode, confirmPassword: mode === 'SCREEN' ? pw : undefined } }));
    if (!r) return;
    if (r.delivery.pin) setShown(r.delivery.pin);
    else onDone(`PIN mpya imetumwa kwa SMS kwa ${m.name} (${local(m.phone)}).`);
  };
  return (
    <Modal open title={`PIN mpya — ${m.name}`} onClose={shown ? () => onDone('PIN mpya imetolewa') : onClose}
      footer={shown ? <Button onClick={() => onDone('PIN mpya imetolewa')}>Nimempa</Button> : <><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} onClick={() => go('SMS')}>Tuma kwa SMS</Button></>}>
      <Alert>{act.error}</Alert>
      {shown ? <>
        <Alert kind="warn">Mpe {m.name} ({local(m.phone)}) PIN hii mwenyewe. Ataingia cooplink.site/vikundi na kulazimika kuibadilisha.</Alert>
        <p style={{ fontSize: 32, fontWeight: 800, letterSpacing: 8, textAlign: 'center' }}>{shown}</p>
      </> : <>
        <p className="muted">PIN ya zamani itafutwa. PIN mpya itatumwa kwa SMS (sender ID COOPLINK) kwenda {local(m.phone)}.</p>
        <div className="form-section">SMS haifiki kabisa?</div>
        <p className="muted" style={{ fontSize: 13 }}>Thibitisha nenosiri lako ili PIN ionyeshwe hapa (haitumwi kwa SMS). Kitendo hiki kinaandikwa kwenye kumbukumbu za ukaguzi.</p>
        <TextField label="Nenosiri lako" type="password" value={pw} onChange={setPw} />
        <Button variant="secondary" busy={act.busy} disabled={!pw} onClick={() => go('SCREEN')}>Onyesha PIN hapa</Button>
      </>}
    </Modal>
  );
}

function StatusModal({ g, onClose, onDone }: { g: Row; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const act = useAction();
  const next = g.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
  return (
    <Modal open title={next === 'SUSPENDED' ? 'Simamisha kikundi' : 'Washa kikundi tena'} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={reason.trim().length < 5}
        onClick={async () => { if (await act.run(() => api(`/owner/vikundi/${g.id}/status`, { method: 'POST', body: { status: next, reason } }))) onDone(); }}>Thibitisha</Button></>}>
      <Alert>{act.error}</Alert>
      {next === 'SUSPENDED' && <p className="muted">Kikisimamishwa, wanachama wanaendelea kuona taarifa zao, lakini michango na maombi mapya ya matumizi yanasimama.</p>}
      <TextField label="Sababu" value={reason} onChange={setReason} />
    </Modal>
  );
}

// =====================================================================
//  v2.20: MSAADA KWA VIKUNDI — afya, maombi ya msaada, zana za kutatua, historia
// =====================================================================
const LVL: Record<string, [string, string]> = { high: ['REJECTED', 'Haraka'], medium: ['PENDING', 'Wastani'], low: ['DRAFT', 'Ndogo'] };
/** Alama ya afya kwenye orodha ya vikundi */
function HealthBadge({ issues }: { issues?: Row[] }) {
  if (!issues?.length) return <Badge status="ACTIVE" label="Nzuri" />;
  const high = issues.filter((i) => i.level === 'high').length;
  return <span title={issues.map((i) => i.text).join('\n')}><Badge status={high ? 'REJECTED' : 'PENDING'} label={`Changamoto ${issues.length}`} /></span>;
}
/** Afya ya kikundi: kila changamoto na hatua ya kuchukua */
function HealthCard({ issues }: { issues: Row[] }) {
  return (
    <Section title={issues.length ? `Afya ya kikundi · changamoto ${issues.length}` : 'Afya ya kikundi'}>
      {issues.length === 0 ? <Alert kind="ok">Hakuna changamoto inayoonekana kwa sasa.</Alert> :
        <div className="vk-health">{issues.map((i) => (
          <div key={i.code} className={`vk-issue l-${i.level}`}>
            <Badge status={LVL[i.level][0]} label={LVL[i.level][1]} />
            <div><strong>{i.text}</strong><div className="muted" style={{ fontSize: 13 }}>Hatua: {i.hint}</div></div>
          </div>))}</div>}
    </Section>
  );
}

const HCAT: Record<string, string> = { CHANGE_PHONE: 'Kubadilisha namba ya simu', CHANGE_LEADER: 'Kubadilisha kiongozi', PIN: 'PIN / kuingia', PAYMENT: 'Malipo', SMS: 'SMS hazifiki', MEMBER: 'Mjumbe', OTHER: 'Mengineyo' };
const HST: Record<string, [string, string]> = { OPEN: ['PENDING', 'Jipya'], IN_PROGRESS: ['APPROVED', 'Linashughulikiwa'], RESOLVED: ['ACTIVE', 'Limetatuliwa'], REJECTED: ['REJECTED', 'Halikukubaliwa'] };
/** Maombi ya msaada ya vikundi vyote */
function HelpDesk({ onChange }: { onChange: () => void }) {
  const { has } = useAuth();
  const [all, setAll] = useState(false);
  const d = useFetch<{ requests: Row[] }>(`/owner/vikundi/help${all ? '?status=all' : ''}`);
  const [open, setOpen] = useState<Row | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  if (!d.data) return <Loading />;
  return (
    <Section pad={false} title="Maombi ya msaada kutoka kwa viongozi wa vikundi" actions={<Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Yaliyo wazi tu' : 'Onyesha yote'}</Button>}>
      <Alert kind="ok">{ok}</Alert>
      {d.data.requests.length === 0 ? <Empty>{all ? 'Bado hakuna ombi la msaada.' : 'Hakuna ombi linalosubiri. 👍'}</Empty> : (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Ombi</th><th>Kikundi</th><th>Changamoto</th><th>Aliyeomba</th><th>Hali</th><th /></tr></thead>
          <tbody>{d.data.requests.map((r) => (
            <tr key={r.id}><td>#{r.requestNo}<div className="muted" style={{ fontSize: 12 }}>{dateTime(r.createdAt)}</div></td>
              <td><Link to={`/owner/vikundi/${r.groupId}`}>{r.groupName}</Link><div className="muted" style={{ fontSize: 12 }}>{r.groupCode}</div></td>
              <td style={{ maxWidth: 320 }}><strong>{HCAT[r.category] ?? r.category}</strong>
                {r.category === 'CHANGE_PHONE' && <div style={{ fontSize: 13 }}>{r.targetName}: {r.targetPhone} → <b>{r.newPhone}</b>{r.newPhoneName ? ` (${r.newPhoneName})` : ''}</div>}
                <div className="muted" style={{ fontSize: 13 }}>{String(r.details).slice(0, 140)}</div></td>
              <td>{r.byName}<div className="muted" style={{ fontSize: 12 }}>{ROLES[r.byRole]} · {r.byPhone}</div></td>
              <td><Badge status={HST[r.status]?.[0] ?? r.status} label={HST[r.status]?.[1]} /></td>
              <td><Button size="sm" variant="secondary" onClick={() => setOpen(r)}>Fungua</Button></td></tr>
          ))}</tbody>
        </table></div>
      )}
      {open && <HelpModal r={open} canManage={has('vikundi.manage')} onClose={() => setOpen(null)} onDone={(m) => { setOpen(null); setOk(m); d.reload(); onChange(); }} />}
    </Section>
  );
}
function HelpModal({ r, canManage, onClose, onDone }: { r: Row; canManage: boolean; onClose: () => void; onDone: (m: string) => void }) {
  const [text, setText] = useState('');
  const [st, setSt] = useState(r.status === 'OPEN' ? 'IN_PROGRESS' : r.status);
  const [pw, setPw] = useState(''); const [code, setCode] = useState('');
  const act = useAction();
  const phone = r.category === 'CHANGE_PHONE' && ['OPEN', 'IN_PROGRESS'].includes(r.status);
  return (
    <Modal open title={`Ombi #${r.requestNo} · ${HCAT[r.category] ?? r.category}`} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Funga</Button>}>
      <Alert>{act.error}</Alert>
      <p className="muted">{r.groupName} ({r.groupCode}) · {r.byName}, {ROLES[r.byRole]} · {r.byPhone}</p>
      <div className="vk-thread">{(r.messages as Row[]).map((m, i) => (
        <div key={i} className={`vk-msg ${m.from === 'COOPLINK' ? 'me' : ''}`}><small>{m.from === 'COOPLINK' ? `CoopLink · ${m.name}` : m.name} · {dateTime(m.at)}</small><p>{m.text}</p></div>))}</div>
      {phone && canManage && <div className="card" style={{ padding: 12, margin: '10px 0' }}>
        <strong>Kubadilisha namba: {r.targetName}</strong>
        <p style={{ margin: '6px 0' }}>{r.targetPhone} → <b>{r.newPhone}</b> {r.newPhoneName ? <>· jina la usajili: <b>{r.newPhoneName}</b></> : <span className="muted">· jina la usajili halikupatikana</span>}</p>
        <p className="muted" style={{ fontSize: 13 }}>Kabla ya kuthibitisha, mpigie mjumbe kwenye namba mpya. Baada ya kubadilisha: kuingia, SMS, risiti na taarifa zote zinakwenda namba mpya kwenye vikundi vyote alivyomo; PIN inabaki ileile, vikao vya zamani vinafungwa, na namba zote mbili zinajulishwa.</p>
        <TextField label="Nenosiri lako" type="password" value={pw} onChange={setPw} autoComplete="current-password" />
        <TwoFa value={code} onChange={setCode} />
        <Button busy={act.busy} disabled={!pw} onClick={async () => { if (await act.run(() => api(`/owner/vikundi/help/${r.id}/apply-phone`, { method: 'POST', body: { confirmPassword: pw, confirmCode: code || undefined } }))) onDone(`Namba ya ${r.targetName} imebadilishwa kuwa ${r.newPhone}`); }}>Badilisha namba sasa</Button>
      </div>}
      {canManage && <>
        <TextField label="Jibu kwa kikundi" value={text} onChange={setText} />
        <SelectField label="Hali ya ombi" value={st} onChange={setSt} options={[{ value: 'IN_PROGRESS', label: 'Linashughulikiwa' }, { value: 'RESOLVED', label: 'Limetatuliwa' }, { value: 'REJECTED', label: 'Halikukubaliwa' }, { value: 'OPEN', label: 'Jipya' }]} />
        <Button busy={act.busy} disabled={text.trim().length < 2} onClick={async () => { if (await act.run(() => api(`/owner/vikundi/help/${r.id}/reply`, { method: 'POST', body: { text, status: st } }))) onDone(`Jibu limetumwa kwa ombi #${r.requestNo}. Aliyeomba amejulishwa kwa SMS.`); }}>Tuma jibu</Button>
      </>}
    </Modal>
  );
}

/** Zana za kutatua (nenosiri kila mara) */
function ToolModal({ x, members, groupId, onClose, onDone }: { x: { kind: 'phone' | 'leader' | 'restore' | 'sms'; m?: Row }; members: Row[]; groupId: string; onClose: () => void; onDone: (m: string) => void }) {
  const [phone, setPhone] = useState(''); const [name, setName] = useState(''); const [reason, setReason] = useState('');
  const [role, setRole] = useState('KATIBU'); const [mid, setMid] = useState('');
  const [to, setTo] = useState('ALL'); const [text, setText] = useState('');
  const [pw, setPw] = useState(''); const [code, setCode] = useState('');
  const act = useAction();
  const title = { phone: `Badilisha namba ya simu · ${x.m?.name ?? ''}`, leader: 'Badilisha kiongozi', restore: `Rejesha ${x.m?.name ?? ''}`, sms: 'Tuma SMS kwa kikundi' }[x.kind];
  const auth = { confirmPassword: pw, confirmCode: code || undefined };
  const go = async () => {
    if (x.kind === 'phone') { if (await act.run(() => api(`/owner/vikundi/members/${x.m!.id}/phone`, { method: 'POST', body: { phone, reason, ...auth } }))) onDone(`Namba ya ${x.m!.name} imebadilishwa`); }
    else if (x.kind === 'leader') { const r = await act.run(() => api<Row>(`/owner/vikundi/${groupId}/leader`, { method: 'POST', body: { role, memberId: mid, ...auth } })); if (r) onDone(`${r.member.name} sasa ni ${ROLES[role]}${r.previous?.name ? `; ${r.previous.name} amebaki mjumbe` : ''}`); }
    else if (x.kind === 'restore') { const r = await act.run(() => api<Row>(`/owner/vikundi/members/${x.m!.id}/restore`, { method: 'POST', body: auth })); if (r) onDone(`${x.m!.name} amerejeshwa (${r.status === 'ACTIVE' ? 'hai' : 'hajalipa ada'})`); }
    else { const r = await act.run(() => api<Row>(`/owner/vikundi/${groupId}/sms`, { method: 'POST', body: { to, text, ...auth } })); if (r) onDone(`SMS imewekwa kwenye foleni kwa watu ${r.count}`); }
  };
  const ready = !!pw && (x.kind === 'phone' ? phone.trim().length >= 9 && reason.trim().length >= 5 : x.kind === 'leader' ? !!mid : x.kind === 'sms' ? text.trim().length >= 5 : true);
  return (
    <Modal open title={title} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>Ghairi</Button><Button busy={act.busy} disabled={!ready} onClick={go}>Thibitisha</Button></>}>
      <Alert>{act.error}</Alert>
      {x.kind === 'phone' && <>
        <p className="muted">Namba ya sasa: <b>{local(x.m!.phone)}</b>. Kuingia, SMS na taarifa zote zitakwenda namba mpya kwenye vikundi vyote alivyomo. PIN inabaki ileile.</p>
        <PhoneNameFields phoneLabel="Namba mpya" phone={phone} onPhone={setPhone} name={name} onName={(v) => setName(v)} />
        <TextField label="Sababu" value={reason} onChange={setReason} placeholder="Mf. amepoteza simu, amethibitisha kwa kupigiwa" />
      </>}
      {x.kind === 'leader' && <>
        <SelectField label="Cheo" value={role} onChange={setRole} options={LEADERS.map((r) => ({ value: r, label: ROLES[r] }))} />
        <SelectField label="Mpe mjumbe hai" value={mid} onChange={setMid} options={[{ value: '', label: '— Chagua —' }, ...members.filter((m) => m.status === 'ACTIVE' && m.role === 'MWANACHAMA').map((m) => ({ value: m.id, label: `${m.name} (${m.memberNo})` }))]} />
        <p className="muted" style={{ fontSize: 13 }}>Aliyekuwa na cheo hiki anabaki mjumbe wa kawaida. Wote wawili wanajulishwa kwa SMS.</p>
      </>}
      {x.kind === 'restore' && <p>Atarudi kikundini {x.m!.joinedAt ? 'akiwa mjumbe hai' : 'akiwa hajalipa ada ya usajili'}. Kumbukumbu zake zote zinabaki.</p>}
      {x.kind === 'sms' && <>
        <SelectField label="Kwa" value={to} onChange={setTo} options={[{ value: 'ALL', label: 'Wajumbe wote' }, { value: 'LEADERS', label: 'Viongozi tu' }]} />
        <TextField label={`Ujumbe (${text.length}/130)`} value={text} onChange={(v) => setText(v.slice(0, 130))} />
        <p className="muted" style={{ fontSize: 13 }}>Itaanza na jina la kikundi na "CoopLink:". Inatumwa kwa sender ID ya COOPLINK.</p>
      </>}
      <TextField label="Nenosiri lako" type="password" value={pw} onChange={setPw} autoComplete="current-password" />
      <TwoFa value={code} onChange={setCode} />
    </Modal>
  );
}

/** Historia ya kikundi (kumbukumbu za ukaguzi) */
function History({ groupId }: { groupId: string }) {
  const d = useFetch<{ history: Row[] }>(`/owner/vikundi/${groupId}/history`);
  const [q, setQ] = useState('');
  if (!d.data) return <Loading />;
  const rows = d.data.history.filter((h) => !q || `${h.label} ${JSON.stringify(h.after ?? {})} ${h.by ?? ''}`.toLowerCase().includes(q.toLowerCase()));
  const detail = (a?: Row | null) => a ? Object.entries(a).filter(([k, v]) => !['groupId'].includes(k) && v !== null && typeof v !== 'object').map(([k, v]) => `${k}: ${v}`).join(' · ') : '';
  return (
    <Section pad={false} title={`Historia ya kikundi (${d.data.history.length})`} actions={<input className="input" style={{ maxWidth: 220 }} placeholder="Tafuta…" value={q} onChange={(e) => setQ(e.target.value)} />}>
      {rows.length === 0 ? <Empty>Hakuna kumbukumbu.</Empty> : <div className="table-wrap"><table className="table">
        <thead><tr><th>Wakati</th><th>Kilichofanyika</th><th>Na</th><th>Maelezo</th></tr></thead>
        <tbody>{rows.map((h) => <tr key={h.id}><td style={{ whiteSpace: 'nowrap' }}>{dateTime(h.createdAt)}</td><td><strong>{h.label}</strong></td>
          <td>{h.by ?? <span className="muted">mfumo / mjumbe</span>}</td>
          <td style={{ fontSize: 12, maxWidth: 420 }} className="muted">{detail(h.after)}{h.before && Object.keys(h.before).length ? ` · kabla: ${detail(h.before)}` : ''}</td></tr>)}</tbody>
      </table></div>}
    </Section>
  );
}
