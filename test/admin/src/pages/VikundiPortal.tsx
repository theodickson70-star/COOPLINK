// =====================================================================
//  COOPLINK VIKUNDI (/vikundi) — portal ya wanachama na viongozi wa vikundi vya kusaidiana.
//  Token yake ni tofauti (cl_vikundi_token) na inakubaliwa na /api/v1/vikundi tu.
//  Mwanachama: anaona salio la kikundi, michango ya kila mmoja na matumizi yote; analipa ada na michango kwa simu.
//  Kiongozi: anaongeza wanachama, anaomba msaada, anaidhinisha maombi ya viongozi wenzake (kwa PIN yake).
// =====================================================================
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { LogoMark, Wordmark } from '../components/Logo';
import { Alert, Button, Loading } from '../components/ui';
import { date, dateTime, tsh } from '../lib/format';
import { PhoneNameFields, type LookupRes } from '../components/PhoneName';

const MONTHS = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
const vkLookup = (phone: string) => vapi<LookupRes>(`/lookup-name?phone=${encodeURIComponent(phone)}`);

const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || '';
const KEY = 'cl_vikundi_token';
const getToken = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
const setToken = (t: string | null) => { try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch { /* */ } };
class VkError extends Error { constructor(msg: string, public code: string, public status: number) { super(msg); } }
async function vapi<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const t = getToken(); if (t) headers.authorization = `Bearer ${t}`;
  let res: Response;
  try { res = await fetch(`${BASE}/api/v1/vikundi${path}`, { method: opts.method ?? 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined }); }
  catch { throw new VkError('Hakuna mtandao. Angalia internet kisha jaribu tena.', 'NETWORK', 0); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = (j as { error?: { message?: string; code?: string; details?: { message: string }[] } }).error;
    throw new VkError(e?.details?.[0]?.message ?? e?.message ?? 'Hitilafu imetokea', e?.code ?? 'ERROR', res.status);
  }
  return j as T;
}

type Row = Record<string, any>;
interface Me { person: { name: string; phone: string; mustChange: boolean }; groups: Row[]; types: Record<string, string>; roles: Record<string, string> }
const ROLES: Record<string, string> = { MWENYEKITI: 'Mwenyekiti', KATIBU: 'Katibu', MWEKA_HAZINA: 'Mweka hazina', MWANACHAMA: 'Mjumbe' };
const XST: Record<string, [string, string]> = {
  PENDING_APPROVAL: ['wait', 'Inasubiri viongozi'], APPROVED: ['ok', 'Imeidhinishwa · CoopLink inatuma'], PAID: ['paid', 'Imetolewa'],
  REJECTED: ['bad', 'Imekataliwa'], CANCELLED: ['muted', 'Imeondolewa'],
};

export function VikundiPortal() {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<'loading' | 'login' | 'ready' | 'find'>(typeof location !== 'undefined' && /[?&]kikundi=/.test(location.search) ? 'find' : getToken() ? 'loading' : 'login');
  const [notice, setNotice] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const logout = useCallback((msg?: string) => { setToken(null); setMe(null); setGroupId(null); setNotice(msg ?? null); setState('login'); }, []);
  const load = useCallback(async () => {
    try {
      const m = await vapi<Me>('/me'); setMe(m); setState('ready');
      if (m.groups.length === 1) setGroupId(m.groups[0].id);
    } catch (e) { const err = e as VkError; if (err.status === 401 || err.status === 403) logout(err.message); else { setNotice(err.message); setState('login'); } }
  }, [logout]);
  useEffect(() => { if (state === 'loading') load(); }, [state, load]);
  useEffect(() => { document.title = 'COOPLINK VIKUNDI'; }, []);
  return (
    <div className="fp vk">
      <header className="fp-top">
        <div className="fp-brand"><LogoMark size={30} /><Wordmark size={18} /><span className="vk-tag">VIKUNDI</span></div>
        <div className="fp-top-r">{me && <button type="button" className="fp-out" onClick={() => logout()}>Toka</button>}</div>
      </header>
      <main className="fp-main">
        {state === 'loading' && <Loading />}
        {state === 'login' && <Login notice={notice} onDone={() => { setNotice(null); setState('loading'); }} onFind={() => setState('find')} />}
        {state === 'find' && <FindGroup onBack={() => setState(getToken() ? 'loading' : 'login')} />}
        {state === 'ready' && me && (me.person.mustChange ? <ChangePin forced onDone={load} />
          : groupId ? <GroupHome id={groupId} me={me} onBack={me.groups.length > 1 ? () => setGroupId(null) : undefined} onExpired={logout} onReload={load} />
          : <Groups me={me} onPick={setGroupId} />)}
      </main>
    </div>
  );
}

function Login({ notice, onDone, onFind }: { notice: string | null; onDone: () => void; onFind: () => void }) {
  const [phone, setPhone] = useState(''); const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false); const [sent, setSent] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      if (forgot) { const r = await vapi<{ message: string }>('/forgot-pin', { method: 'POST', body: { phone } }); setSent(r.message); setForgot(false); }
      else { const r = await vapi<{ token: string }>('/login', { method: 'POST', body: { phone, pin } }); setToken(r.token); onDone(); }
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <div className="vk-hero"><span>COOPLINK VIKUNDI</span><h1>{forgot ? 'Umesahau PIN?' : 'Ingia kwenye kikundi chako'}</h1>
        <p className="muted">{forgot ? 'Weka namba yako ya simu. Kama imesajiliwa, utapata PIN mpya kwa SMS.' : 'Ona michango yako, salio la kikundi na matumizi yote — bila daftari.'}</p></div>
      {notice && <Alert kind="warn">{notice}</Alert>}
      {sent && <Alert kind="ok">{sent}</Alert>}
      <div className="field"><label htmlFor="vk-phone">Namba ya simu</label>
        <input id="vk-phone" className="input fp-big" inputMode="tel" autoComplete="tel" placeholder="07XXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} required /></div>
      {!forgot && <div className="field"><label htmlFor="vk-pin">PIN</label>
        <input id="vk-pin" className="input fp-big fp-pin" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} placeholder="••••"
          value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} required /></div>}
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={phone.trim().length < 9 || (!forgot && pin.length < 4)}>{forgot ? 'Nitumie PIN mpya' : 'Ingia'}</Button>
      <button type="button" className="vk-link" onClick={() => { setForgot(!forgot); setErr(null); }}>{forgot ? '← Rudi kuingia' : 'Nimesahau PIN'}</button>
      <button type="button" className="vk-link" onClick={onFind}>Tafuta kikundi kwa namba ya kikundi / Omba kujiunga →</button>
      <p className="fp-help">Huna akaunti? Omba kujiunga kwa namba ya kikundi (uliza kiongozi wa kikundi), au kiongozi akuongeze moja kwa moja. Utapata PIN kwa SMS.</p>
    </form>
  );
}

function ChangePin({ forced, onDone, onCancel }: { forced?: boolean; onDone: () => void; onCancel?: () => void }) {
  const [cur, setCur] = useState(''); const [pin, setPin] = useState(''); const [pin2, setPin2] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (pin !== pin2) { setErr('PIN mpya hazifanani'); return; }
    setBusy(true);
    try { const r = await vapi<{ token: string }>('/change-pin', { method: 'POST', body: { currentPin: cur, newPin: pin } }); setToken(r.token); onDone(); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <h1>{forced ? 'Weka PIN yako mwenyewe' : 'Badilisha PIN'}</h1>
      {forced && <p className="muted">PIN uliyotumiwa kwa SMS ni ya mara moja tu. Chagua PIN mpya ya tarakimu 4 hadi 6 ambayo wewe peke yako unaijua.</p>}
      <div className="field"><label htmlFor="vk-cur">{forced ? 'PIN ya SMS' : 'PIN ya sasa'}</label>
        <input id="vk-cur" className="input fp-big fp-pin" type="password" inputMode="numeric" value={cur} onChange={(e) => setCur(digits(e.target.value))} required /></div>
      <div className="field"><label htmlFor="vk-new">PIN mpya</label>
        <input id="vk-new" className="input fp-big fp-pin" type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(digits(e.target.value))} required /></div>
      <div className="field"><label htmlFor="vk-new2">Rudia PIN mpya</label>
        <input id="vk-new2" className="input fp-big fp-pin" type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={(e) => setPin2(digits(e.target.value))} required /></div>
      <p className="fp-help">Usitumie PIN rahisi kama 1111 au 1234, wala usimpe mtu PIN yako.</p>
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={cur.length < 4 || pin.length < 4 || pin2.length < 4}>Hifadhi PIN</Button>
      {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Ghairi</Button>}
    </form>
  );
}

function Groups({ me, onPick }: { me: Me; onPick: (id: string) => void }) {
  return (
    <div className="fp-home">
      <section className="fp-hello"><small>COOPLINK VIKUNDI</small><h1>Habari, {me.person.name.split(' ')[0]}</h1><p className="muted">Chagua kikundi</p></section>
      {me.groups.length === 0 ? <div className="card fp-card fp-empty">Huna kikundi kwa sasa.</div> : (
        <div className="fp-cards">{me.groups.map((g) => (
          <button type="button" key={g.id} className="card fp-item vk-pick" onClick={() => onPick(g.id)}>
            <header><strong>{g.name}</strong><span className="muted">{ROLES[g.role]}</span></header>
            <p className="muted">{me.types[g.type] ?? g.type} · {g.memberNo}{g.memberStatus === 'PENDING_FEE' ? ' · ada ya usajili haijalipwa' : ''}</p>
          </button>
        ))}</div>
      )}
    </div>
  );
}

function GroupHome({ id, me, onBack, onExpired, onReload }: { id: string; me: Me; onBack?: () => void; onExpired: (m?: string) => void; onReload: () => void }) {
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<'home' | 'members' | 'expenses' | 'pay' | 'add' | 'request' | 'pin' | 'report' | 'fines' | 'loans' | 'loanReq' | 'shareout' | 'statement' | 'member' | 'help'>('home');
  const [memberId, setMemberId] = useState<string | null>(null);
  const [stmtMember, setStmtMember] = useState<string | null>(null);
  const [payKind, setPayKind] = useState<PayKind>('CONTRIBUTION');
  const [payFor, setPayFor] = useState<Row | null>(null);
  const [payFine, setPayFine] = useState<Row | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const load = useCallback(() => {
    vapi<Row>(`/groups/${id}`).then(setD).catch((e: VkError) => { if (e.status === 401) onExpired(e.message); else setErr(e.message); });
  }, [id, onExpired]);
  useEffect(() => { load(); }, [load]);
  if (err) return <Alert>{err}</Alert>;
  if (!d) return <Loading />;
  const g = d.group, b = d.balance, mine = d.me;
  const ffFlow = d.group.type !== 'VICOBA'; // Friends & Family: Katibu -> Mweka hazina -> Mwenyekiti -> CoopLink
  const pendingMine = d.expenses.filter((x: Row) => canDecideExpense(x, mine, ffFlow));
  // maombi yaliyo kwenye mchakato: viongozi wanayaona juu kabisa ya ukurasa wa mwanzo (Idhinisha / Kataa papo hapo)
  const openReqs = d.expenses.filter((x: Row) => x.status === 'PENDING_APPROVAL');
  const st = d.myStats as { month: string; total: string; count: number };
  const now = new Date();
  const freq = g.contributionAmount ? `Kawaida ${tsh(g.contributionAmount)} ${g.contributionFrequency === 'WEEKLY' ? 'kila wiki' : g.contributionFrequency === 'MONTHLY' ? 'kila mwezi' : ''}` : ' ';
  const done = (msg: string) => { setOk(msg); setView('home'); load(); onReload(); };
  const v = d.vicoba as Row | null; // VICOBA Twiga: hisa, mfuko wa jamii, mikopo na mgao
  const pay = (kind: PayKind, member: Row | null = null) => { setPayFor(member); setPayFine(null); setPayKind(kind); setView('pay'); };
  const loansToDecide = v ? (v.loans as Row[]).filter((l) => l.status === 'PENDING_APPROVAL' && mine.leader && l.memberId !== mine.memberId && !(l.decisions as Row[]).some((x) => x.memberId === mine.memberId)) : [];
  const soToDecide = v ? (v.shareouts as Row[]).filter((x) => x.status === 'PENDING_APPROVAL' && mine.leader && !(x.decisions as Row[]).some((y) => y.memberId === mine.memberId)) : [];
  if (view === 'pin') return <ChangePin onDone={() => done('PIN imebadilishwa')} onCancel={() => setView('home')} />;
  if (view === 'loanReq' && v) return <LoanRequest g={g} v={v} phone={me.person.phone} onClose={() => setView('home')} onDone={done} />;
  if (view === 'shareout' && v) return <ShareoutPanel g={g} v={v} mine={mine} onClose={() => { setView('home'); load(); }} onDone={done} />;
  if (view === 'pay') return <PayFlow g={g} kind={payKind} phone={me.person.phone} forMember={payFor} fine={payFine} fines={payFor ? undefined : d.myFines} vicoba={v} onClose={() => { setPayFor(null); setPayFine(null); setView('home'); }} onDone={(m) => { setPayFor(null); setPayFine(null); done(m); }} />;
  if (view === 'fines') return <FinesPanel g={g} onClose={() => { setView('home'); load(); }}
    onPay={(f, member) => { setPayFine(f); setPayFor(member); setPayKind('FINE'); setView('pay'); }} />;
  if (view === 'add') return <AddMember gid={g.id} onClose={() => setView('home')} onDone={done} />;
  if (view === 'report') return <Report gid={g.id} onClose={() => setView('home')} />;
  if (view === 'help') return <HelpPortal g={g} members={d.members} onClose={() => setView('home')} />;
  if (view === 'statement') return <Statement g={g} mine={mine} members={d.members} memberId={stmtMember} onClose={() => { setStmtMember(null); setView('home'); }} />;
  if (view === 'member' && memberId) return <MemberDetail gid={g.id} id={memberId} vicoba={!!v} chair={mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE'}
    onRemoved={(msg) => { setOk(msg); setView('members'); load(); }} onClose={() => setView('members')} onStatement={(id) => { setStmtMember(id); setView('statement'); }} />;
  if (view === 'request') return <RequestHelp g={g} members={d.members} available={b.available} onClose={() => setView('home')} onDone={done} />;
  return (
    <div className="fp-home">
      <section className="fp-hello">
        {onBack && <button type="button" className="vk-link" onClick={onBack}>← Vikundi vyangu</button>}
        <small>{g.code} · {ROLES[mine.role]}</small>
        <h1>{g.name}</h1>
        <p className="muted">{me.person.name} · {mine.memberNo}</p>
        <AccountNo no={g.accountNo} code={g.code} leader={mine.leader} />
      </section>
      <Alert kind="ok">{ok}</Alert>
      {mine.leader && (d.joinRequests as Row[]).length > 0 && <JoinRequests rows={d.joinRequests} canDecide={!!d.canApproveJoin} onDone={(m) => { setOk(m); load(); }} />}
      {g.status !== 'ACTIVE' && <Alert kind="warn">Kikundi kimesimamishwa kwa muda na CoopLink. Michango mipya haipokelewi.</Alert>}
      {mine.status === 'PENDING_FEE' ? (
        <div className="card fp-card vk-fee">
          <strong>Karibu! Hatua moja tu imebaki</strong>
          <p>Lipa ada ya usajili ya <b>{tsh(g.joinFee)}</b> mara moja kwa simu ili uanze kuchangia na kuona taarifa zote za kikundi.</p>
          <Button onClick={() => { setPayFor(null); setPayKind('JOIN_FEE'); setView('pay'); }} disabled={g.status !== 'ACTIVE'}>Lipa ada ya usajili</Button>
        </div>
      ) : v ? (
        <>
          <div className="fp-balance credit">
            <span>Mfuko wa mikopo (mzunguko {v.settings.cycleNo})</span><strong>{tsh(v.funds.loanFund)}</strong>
            <small>Hisa {v.funds.cycleShares} ({tsh(v.funds.cycleValue)}) · Mikopo iliyo nje {tsh(v.funds.loansOut)} · Mfuko wa jamii {tsh(v.funds.socialFund)}</small>
          </div>
          <div className="fp-kpis">
            <div><span>Hisa zangu (mzunguko {v.settings.cycleNo})</span><strong>{v.me.shares}</strong><small>Akiba {tsh(v.me.value)} · wiki hii {v.me.week}/{v.settings.maxSharesWeek}</small></div>
            <div><span>Mkopo wangu</span><strong>{v.me.loan ? tsh(v.me.loan.status === 'DISBURSED' ? v.me.loan.outstanding : v.me.loan.principal) : 'Hakuna'}</strong>
              <small>{v.me.loan ? ({ PENDING_APPROVAL: 'Inasubiri idhini ya viongozi', APPROVED: 'Imeidhinishwa — CoopLink inatuma', DISBURSED: `Deni · mwisho ${v.me.loan.dueDate ? date(v.me.loan.dueDate) : ''}` } as Record<string, string>)[v.me.loan.status] : `Unaweza kukopa hadi ${tsh(v.me.maxLoan)}`}</small></div>
          </div>
          {(d.myFines as Row[]).length > 0 && <div className="card fp-card vk-fine">
            <strong>Una faini ambayo haijalipwa</strong>
            {(d.myFines as Row[]).map((f) => <div key={f.id} className="vk-fine-row"><span>Kuchelewa {f.label}</span><b>{tsh(f.amount)}</b>
              <Button size="sm" onClick={() => { setPayFor(null); setPayFine(f); setPayKind('FINE'); setView('pay'); }} disabled={g.status !== 'ACTIVE'}>Lipa faini</Button></div>)}
          </div>}
          <div className="vk-actions">
            <Button onClick={() => pay('SHARES')} disabled={g.status !== 'ACTIVE' || v.me.weekLeft < 1}>{v.me.weekLeft < 1 ? 'Hisa za wiki zimetimia' : `Nunua hisa (${tsh(v.settings.sharePrice)} kila moja)`}</Button>
            <Button variant="secondary" onClick={() => pay('SOCIAL')} disabled={g.status !== 'ACTIVE'}>Mfuko wa jamii{v.settings.socialFundAmount ? ` (${tsh(v.settings.socialFundAmount)})` : ''}</Button>
            {v.me.loan?.status === 'DISBURSED' ? <Button variant="secondary" onClick={() => pay('LOAN_REPAY')}>Rejesha mkopo</Button>
              : !v.me.loan && <Button variant="secondary" onClick={() => setView('loanReq')} disabled={g.status !== 'ACTIVE' || Number(v.me.maxLoan) < 1000}>Omba mkopo</Button>}
            {mine.leader && <Button variant="secondary" onClick={() => setView('request')} disabled={g.status !== 'ACTIVE'}>Omba msaada</Button>}
            {mine.leader && <Button variant="secondary" onClick={() => setView('add')}>+ Mwanachama</Button>}
            {mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setView('report')}>Ripoti (PDF)</Button>}
            {mine.leader && mine.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setView('help')}>Omba msaada (CoopLink)</Button>}
            {mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setView('fines')}>Faini</Button>}
            {mine.leader && <Button variant="secondary" onClick={() => setView('shareout')}>Mgao{soToDecide.length ? ` (${soToDecide.length})` : ''}</Button>}
          </div>
          <p className="fp-help">Kanuni: hisa 1–{v.settings.maxSharesWeek} kwa wiki · mkopo hadi mara {v.settings.loanMultiplier} ya akiba yako, riba {Number(v.settings.loanInterestPct)}% kwa mwezi, hadi miezi {v.settings.loanMaxMonths}.</p>
          {loansToDecide.length > 0 && <Alert kind="warn">Maombi {loansToDecide.length} ya mkopo yanasubiri uamuzi wako — fungua "Mikopo".</Alert>}
          {soToDecide.length > 0 && <Alert kind="warn">Mgao wa mzunguko unasubiri idhini yako — bonyeza "Mgao".</Alert>}
          {pendingMine.length > 0 && <Alert kind="warn">Maombi {pendingMine.length} ya msaada yanasubiri uamuzi wako — fungua "Msaada".</Alert>}
        </>
      ) : (
        <>
          <div className="fp-balance credit">
            <span>Jumla ya fedha za kikundi</span><strong>{tsh(b.balance)}</strong>
            <small>Michango yote {tsh(b.collected)}{Number(b.fines) > 0 ? ` · Faini ${tsh(b.fines)}` : ''} · Msaada uliotolewa {tsh(b.paid)}{Number(b.fees) > 0 ? ` · Makato ya kutuma ${tsh(b.fees)}` : ''}{Number(b.reserved) > 0 ? ` · ${tsh(b.reserved)} zimeidhinishwa` : ''} · Wanachama {d.members.filter((x: Row) => x.status === 'ACTIVE').length}</small>
          </div>
          <div className="fp-kpis">
            <div><span>Mchango wangu {MONTHS[now.getMonth()]} {now.getFullYear()}</span><strong>{tsh(st.month)}</strong><small>{freq}</small></div>
            <div><span>Jumla yangu tangu nijiunge</span><strong>{tsh(st.total)}</strong><small>{mine.joinedAt ? `Tangu ${date(mine.joinedAt)}` : ''}{st.count ? ` · mara ${st.count}` : ''}</small></div>
          </div>
          {(d.myFines as Row[]).length > 0 && <div className="card fp-card vk-fine">
            <strong>Una faini {(d.myFines as Row[]).length > 1 ? `${(d.myFines as Row[]).length} ` : ''}ambayo haijalipwa</strong>
            <small className="muted">Itaongezwa moja kwa moja kwenye mchango wako ujao — au ilipe sasa peke yake.</small>
            {(d.myFines as Row[]).map((f) => <div key={f.id} className="vk-fine-row"><span>Kuchelewa mchango wa {f.label}{f.reason ? ` · ${f.reason}` : ''}</span><b>{tsh(f.amount)}</b>
              <Button size="sm" onClick={() => { setPayFor(null); setPayFine(f); setPayKind('FINE'); setView('pay'); }} disabled={g.status !== 'ACTIVE'}>Lipa faini</Button></div>)}
          </div>}
          {d.fineRule && <p className="fp-help">Kanuni ya kikundi: mchango wa mwezi ulipwe kufikia <b>tarehe {d.fineRule.dueDay}</b>. Atakayechelewa anatozwa faini ya <b>{tsh(d.fineRule.amount)}</b>.</p>}
          <div className="vk-actions">
            <Button onClick={() => { setPayFor(null); setPayFine(null); setPayKind('CONTRIBUTION'); setView('pay'); }} disabled={g.status !== 'ACTIVE'}>Changia sasa</Button>
            {mine.role === 'KATIBU' && <Button variant="secondary" onClick={() => setView('request')} disabled={g.status !== 'ACTIVE'}>Ombi la kutoa pesa</Button>}
            {mine.leader && <Button variant="secondary" onClick={() => setView('add')}>+ Mwanachama</Button>}
            {mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setView('report')}>Ripoti (PDF)</Button>}
            {mine.leader && mine.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setView('help')}>Omba msaada (CoopLink)</Button>}
            {mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE' && <Button variant="secondary" onClick={() => setView('fines')}>Faini</Button>}
          </div>
          <p className="fp-help">Kutoa pesa: Katibu anaanzisha ombi → Mweka hazina anakagua → wajumbe wote wanapata SMS → Mwenyekiti anapitisha → CoopLink inatuma.</p>
          {mine.leader && openReqs.length > 0 && <div className="card fp-card vk-reqs">
            <strong>{pendingMine.length > 0 ? `Maombi ${pendingMine.length} ya kutoa pesa yanasubiri uamuzi wako` : 'Maombi ya kutoa pesa yanayoendelea'}</strong>
            <Expenses rows={openReqs} mine={mine} ff={ffFlow} onChange={(m) => { setOk(m); load(); }} />
          </div>}
        </>
      )}
      <div className="fp-tabs vk-tabs">
        {([['home', 'Malipo yangu'], ['members', 'Wanachama'], ...(v ? [['loans', `Mikopo${loansToDecide.length ? ` (${loansToDecide.length})` : ''}`]] : []), ['expenses', `${v ? 'Msaada' : 'Maombi ya kutoa pesa'}${pendingMine.length ? ` (${pendingMine.length})` : ''}`], ['statement', 'Taarifa (statement)']] as [typeof view, string][]).map(([k, l]) =>
          <button key={k} type="button" className={view === k ? 'on' : ''} onClick={() => { setStmtMember(null); setView(k); }}>{l}</button>)}
      </div>
      {view === 'home' && <MyPayments rows={d.myPayments} />}
      {view === 'members' && <Members rows={v ? d.members.map((x: Row) => { const s = (v.memberShares as Row[]).find((y) => y.memberId === x.id); return { ...x, total: s?.value ?? '0', count: s?.shares ?? 0, shares: true }; }) : d.members}
        me={mine.memberId} gid={mine.leader ? g.id : null} onMsg={(m) => setOk(m)} vicoba={!!v}
        onOpen={(x) => { if (mine.leader || x.id === mine.memberId) { setMemberId(x.id); setView('member'); } }}
        onPayFor={mine.role === 'MWENYEKITI' && mine.status === 'ACTIVE' && g.status === 'ACTIVE' ? (x) => pay(x.status === 'PENDING_FEE' ? 'JOIN_FEE' : v ? 'SHARES' : 'CONTRIBUTION', x) : undefined} />}
      {view === 'loans' && v && <Loans v={v} mine={mine} onChange={(m) => { setOk(m); load(); }} />}
      {view === 'expenses' && <Expenses rows={d.expenses} mine={mine} ff={ffFlow} onChange={(m) => { setOk(m); load(); }} />}
      <div className="fp-actions"><Button variant="ghost" onClick={() => setView('pin')}>Badilisha PIN</Button></div>
    </div>
  );
}

function MyPayments({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div className="card fp-card fp-empty">Bado hujalipa chochote.</div>;
  return (
    <div className="card fp-list">{rows.map((p) => (
      <div className="fp-led" key={p.id}>
        <div><strong>{KIND_LABEL[p.kind] ?? p.kind}</strong><small>{dateTime(p.paidAt ?? p.createdAt)}{p.receiptNo ? ` · ${p.receiptNo}` : ''}</small></div>
        <div className="fp-led-r"><strong>{tsh(p.amount)}</strong><small className={p.status === 'SUCCEEDED' ? 'vk-okt' : p.status === 'FAILED' ? 'vk-bad' : ''}>
          {p.status === 'SUCCEEDED' ? 'Imepokelewa' : p.status === 'FAILED' ? 'Haikufanikiwa' : p.abandonedAt ? 'Imeghairiwa' : 'Inasubiri PIN'}</small></div>
      </div>
    ))}</div>
  );
}

function Members({ rows: all, me, gid, onMsg, onPayFor, onOpen, vicoba }: { rows: Row[]; me: string; gid: string | null; onMsg: (m: string) => void; onPayFor?: (m: Row) => void; onOpen?: (m: Row) => void; vicoba?: boolean }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'ALL' | 'ACTIVE' | 'PENDING_FEE' | 'LEADERS' | 'NONE'>('ALL');
  const [sort, setSort] = useState<'role' | 'name' | 'total' | 'newest' | 'no'>('role');
  const live = all.filter((r) => r.status !== 'LEFT');
  const ql = q.trim().toLowerCase();
  const rows = live.filter((m) => (!ql || `${m.name} ${m.memberNo} ${m.phone}`.toLowerCase().includes(ql))
    && (filter === 'ALL' || (filter === 'LEADERS' ? m.role !== 'MWANACHAMA' : filter === 'NONE' ? m.status === 'ACTIVE' && !Number(m.total) : m.status === filter)))
    .sort((a, z) => sort === 'name' ? a.name.localeCompare(z.name) : sort === 'total' ? Number(z.total) - Number(a.total)
      : sort === 'newest' ? String(z.joinedAt ?? '').localeCompare(String(a.joinedAt ?? '')) : sort === 'no' ? a.memberNo.localeCompare(z.memberNo) : 0);
  const max = Math.max(1, ...rows.map((r) => Number(r.total)));
  const [busy, setBusy] = useState<string | null>(null);
  const resend = async (m: Row) => {
    setBusy(m.id);
    try {
      const r = await vapi<{ delivery: { status: string; error: string | null; pin: string | null } }>(`/groups/${gid}/members/${m.id}/resend`, { method: 'POST' });
      onMsg(r.delivery.pin ? `SMS haikutumwa kwa ${m.name}${r.delivery.error ? ` (${r.delivery.error})` : ''}. Mpe PIN hii mwenyewe: ${r.delivery.pin} — ataibadilisha akiingia.` : `PIN mpya imetumwa kwa SMS kwa ${m.name}.`);
    } catch (x) { onMsg((x as Error).message); } finally { setBusy(null); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const sum = live.reduce((a, m) => a + Number(m.total), 0);
  return (
    <>
    <div className="vk-mem-kpis">
      <div><span>Wanachama</span><strong>{live.length}</strong></div>
      <div><span>Hai</span><strong>{live.filter((m) => m.status === 'ACTIVE').length}</strong></div>
      <div><span>Hawajalipa ada</span><strong>{live.filter((m) => m.status === 'PENDING_FEE').length}</strong></div>
      <div><span>{vicoba ? 'Thamani ya hisa' : 'Michango yote'}</span><strong>{tsh(sum)}</strong></div>
    </div>
    <div className="vk-mem-bar">
      <input className="input" placeholder="Tafuta jina, namba au simu" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Tafuta mwanachama" />
      <select className="input" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Chuja">
        <option value="ALL">Wote</option><option value="ACTIVE">Hai</option><option value="PENDING_FEE">Hawajalipa ada</option><option value="LEADERS">Viongozi</option><option value="NONE">Hawajachangia bado</option>
      </select>
      <select className="input" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Panga">
        <option value="role">Panga: viongozi kwanza</option><option value="name">Panga: jina (A–Z)</option><option value="total">Panga: mchango mkubwa</option><option value="newest">Panga: waliojiunga karibuni</option><option value="no">Panga: namba ya uanachama</option>
      </select>
    </div>
    {rows.length === 0 && <div className="card fp-card fp-empty">Hakuna mwanachama anayelingana na utafutaji.</div>}
    <div className="card fp-list">{rows.map((m, i) => (
      <div className="fp-led vk-mem" key={m.id}>
        <div><strong><span className="vk-num">{i + 1}.</span> {onOpen && (gid || m.id === me) ? <button type="button" className="vk-name" onClick={() => onOpen(m)}>{m.name}</button> : m.name}{m.id === me ? ' (mimi)' : ''} <span className={`vk-role r-${m.role}`}>{ROLES[m.role]}</span></strong><small>{m.memberNo} · {m.phone}{m.status === 'PENDING_FEE' ? ' · hajalipa ada ya usajili' : ''}</small>
          <i className="vk-bar"><b style={{ width: `${(Number(m.total) / max) * 100}%` }} /></i></div>
        <div className="fp-led-r"><strong>{tsh(m.total)}</strong><small>{m.shares ? (m.count ? `hisa ${m.count}` : 'hisa 0') : m.count ? `mara ${m.count}${m.last ? ` · ${date(m.last)}` : ''}` : 'bado'}</small>
          {onPayFor && m.id !== me && ['ACTIVE', 'PENDING_FEE'].includes(m.status) && <button type="button" className="vk-link" onClick={() => onPayFor(m)}>{m.status === 'PENDING_FEE' ? 'Mlipie ada' : 'Mlipie mchango'}</button>}
          {gid && m.id !== me && <button type="button" className="vk-link" disabled={busy === m.id} onClick={() => resend(m)}>{busy === m.id ? 'Inatuma…' : 'Tuma PIN upya'}</button>}</div>
      </div>
    ))}</div>
    {onOpen && <p className="fp-help">{gid ? 'Bonyeza jina la mwanachama kuona taarifa zake za kina.' : 'Bonyeza jina lako kuona taarifa zako za kina.'}</p>}
    </>
  );
}

const FF_NEXT = ['MWEKA_HAZINA', 'MWENYEKITI'];
/** Friends & Family: nani anafuata kuamua (Mweka hazina kwanza, kisha Mwenyekiti) */
const ffNext = (x: Row) => FF_NEXT.find((r) => !(x.decisions as Row[]).some((d) => d.role === r && d.decision === 'APPROVE')) ?? null;
function canDecideExpense(x: Row, mine: Row, ff: boolean) {
  if (!mine.leader || x.status !== 'PENDING_APPROVAL' || x.requestedByMemberId === mine.memberId || (x.decisions as Row[]).some((d) => d.memberId === mine.memberId)) return false;
  return !ff || ffNext(x) === mine.role;
}
function Expenses({ rows, mine, ff, onChange }: { rows: Row[]; mine: Row; ff: boolean; onChange: (m: string) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!rows.length) return <div className="card fp-card fp-empty">Bado hakuna matumizi. Fedha zote ziko salama kwenye salio la kikundi.</div>;
  return (
    <div className="fp-cards">{rows.map((x) => {
      const canDecide = canDecideExpense(x, mine, ff);
      const turn = ff && x.status === 'PENDING_APPROVAL' ? ffNext(x) : null;
      return (
        <div className="card fp-item" key={x.id}>
          <header><strong>{tsh(x.amount)} · {x.beneficiaryName}</strong><span className={`vk-st vk-${XST[x.status]?.[0]}`}>{XST[x.status]?.[1] ?? x.status}</span></header>
          <p>{x.reason}</p>
          <p className="muted">{x.expenseNo} · aliyeomba {x.requestedBy} · {date(x.createdAt)}{x.paidRef ? ` · kumb. ${x.paidRef}` : ''}</p>
          {x.status === 'PENDING_APPROVAL' && <p className="muted">Pesa itatumwa kwa: {x.payoutName ? <b>{x.payoutName}</b> : 'jina halijathibitishwa'}{x.payoutPhone ? ` · ${x.payoutPhone.startsWith('255') ? '0' + x.payoutPhone.slice(3) : x.payoutPhone}` : ''}</p>}
          {x.fee && <p className="muted">Makato ya kutuma {tsh(x.fee)} yamebebwa na kikundi — mlengwa amepokea {tsh(x.amount)} kamili.</p>}
          {turn && <p className="vk-turn">Hatua: liko kwa <b>{ROLES[turn]}</b></p>}
          {x.status === 'APPROVED' && <p className="vk-turn">Limepitishwa — CoopLink inatuma fedha</p>}
          {(x.decisions as Row[]).length > 0 && <p className="muted">{x.status === 'PENDING_APPROVAL' && !ff ? `Idhini ${(x.decisions as Row[]).filter((d) => d.decision === 'APPROVE').length}/3: ` : ''}{(x.decisions as Row[]).map((d) => `${d.decision === 'APPROVE' ? '✓' : '✗'} ${d.name} (${ROLES[d.role] ?? d.role})`).join(' · ')}</p>}
          {canDecide && (open === x.id ? <Decide id={x.id} onDone={(m) => { setOpen(null); onChange(m); }} onCancel={() => setOpen(null)} />
            : <Button size="sm" onClick={() => setOpen(x.id)}>Idhinisha au kataa ombi hili</Button>)}
          {x.status === 'PENDING_APPROVAL' && x.requestedByMemberId === mine.memberId &&
            <Button size="sm" variant="ghost" onClick={async () => { await vapi(`/expenses/${x.id}/cancel`, { method: 'POST' }).catch(() => null); onChange('Ombi limeondolewa'); }}>Ondoa ombi</Button>}
        </div>
      );
    })}</div>
  );
}

function Decide({ id, onDone, onCancel }: { id: string; onDone: (m: string) => void; onCancel: () => void }) {
  const [pin, setPin] = useState(''); const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const go = async (decision: 'APPROVE' | 'REJECT') => {
    setBusy(true); setErr(null);
    try { const r = await vapi<{ expense: Row }>(`/expenses/${id}/decide`, { method: 'POST', body: { decision, pin, note: note || undefined } });
      onDone(r.expense.status === 'APPROVED' ? 'Ombi limepitishwa — CoopLink itatuma fedha na wanachama wote wanajulishwa kwa SMS' : r.expense.status === 'REJECTED' ? 'Ombi limekataliwa na wajumbe wanajulishwa' : 'Umeidhinisha — wajumbe wanajulishwa na ombi limekwenda hatua inayofuata'); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="vk-decide">
      <input className="input" placeholder="Maelezo (si lazima)" value={note} onChange={(e) => setNote(e.target.value)} />
      <input className="input fp-pin" type="password" inputMode="numeric" placeholder="PIN yako" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      <Alert>{err}</Alert>
      <div className="vk-actions"><Button size="sm" busy={busy} disabled={pin.length < 4} onClick={() => go('APPROVE')}>Idhinisha</Button>
        <Button size="sm" variant="danger" busy={busy} disabled={pin.length < 4} onClick={() => go('REJECT')}>Kataa</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Ghairi</Button></div>
    </div>
  );
}

/** Malipo kwa simu: ombi la PIN linatumwa, ukurasa unasubiri jibu (sekunde 3 kila mara, hadi dakika 3) */
type PayKind = 'JOIN_FEE' | 'CONTRIBUTION' | 'FINE' | 'SHARES' | 'SOCIAL' | 'LOAN_REPAY';
const KIND_LABEL: Record<string, string> = { JOIN_FEE: 'Ada ya usajili', CONTRIBUTION: 'Mchango', FINE: 'Faini', SHARES: 'Hisa', SOCIAL: 'Mfuko wa jamii', LOAN_REPAY: 'Rejesho la mkopo' };
function PayFlow({ g, kind, phone, forMember, fine, vicoba, fines, onClose, onDone }: { g: Row; kind: PayKind; phone: string; forMember?: Row | null; fine?: Row | null; vicoba?: Row | null; fines?: Row[]; onClose: () => void; onDone: (m: string) => void }) {
  // v2.19: faini ambazo hazijalipwa zinajiongeza kwenye mchango (seva inazijumlisha; hapa zinaonyeshwa tu)
  const addFines = kind === 'CONTRIBUTION' && !vicoba ? (fines ?? []) : [];
  const fineSum = addFines.reduce((t, f) => t + Number(f.amount), 0);
  const [amount, setAmount] = useState(kind === 'JOIN_FEE' ? String(Number(g.joinFee)) : kind === 'LOAN_REPAY' && vicoba?.me?.loan ? String(Number(vicoba.me.loan.outstanding))
    : kind === 'SOCIAL' && vicoba?.settings.socialFundAmount ? String(Number(vicoba.settings.socialFundAmount)) : g.contributionAmount ? String(Number(g.contributionAmount)) : '');
  const [shares, setShares] = useState(1);
  const price = vicoba ? Number(vicoba.settings.sharePrice) : 0;
  const weekLeft = forMember ? (vicoba?.settings.maxSharesWeek ?? 5) : (vicoba?.me?.weekLeft ?? 0);
  const [ph, setPh] = useState(phone);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [pay, setPay] = useState<Row | null>(null);
  const tries = useRef(0);
  useEffect(() => {
    if (!pay || !['PENDING', 'SENDING'].includes(pay.status)) return;
    const t = setTimeout(async () => {
      tries.current++;
      try { const r = await vapi<{ payment: Row }>(`/payments/${pay.id}`); setPay({ ...pay, ...r.payment }); } catch { /* jaribu tena */ }
    }, 3000);
    return () => clearTimeout(t);
  }, [pay]);
  useEffect(() => {
    if (pay?.status !== 'SUCCEEDED') return;
    const what = kind === 'JOIN_FEE' ? 'Ada ya usajili' : kind === 'CONTRIBUTION' && fineSum > 0 ? `Mchango na faini (${tsh(pay.amount)})` : kind === 'FINE' ? `Faini ya ${tsh(pay.amount)}` : kind === 'SHARES' ? `Hisa ${shares} (${tsh(pay.amount)})` : kind === 'SOCIAL' ? `Mchango wa mfuko wa jamii ${tsh(pay.amount)}` : kind === 'LOAN_REPAY' ? `Rejesho la mkopo ${tsh(pay.amount)}` : `Mchango wa ${tsh(pay.amount)}`;
    if (forMember) onDone(`${what} ya ${forMember.name} imepokelewa (${pay.receiptNo}). Amejulishwa kwa SMS.`);
    else onDone(kind === 'JOIN_FEE' ? `Ada ya usajili imepokelewa (${pay.receiptNo}). Karibu kikundini!` : `${what} imepokelewa (${pay.receiptNo}). Asante!`);
  }, [pay, kind, onDone, forMember, shares]);
  const start = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true); tries.current = 0;
    try { const r = await vapi<{ payment: Row }>(`/groups/${g.id}/pay`, { method: 'POST', body: { kind, amount: ['CONTRIBUTION', 'LOAN_REPAY'].includes(kind) || (kind === 'SOCIAL' && !vicoba?.settings.socialFundAmount) ? Number(amount) : undefined, phone: ph, forMemberId: forMember?.id,
      fineId: kind === 'FINE' ? fine?.id : undefined, shares: kind === 'SHARES' ? shares : undefined, loanId: kind === 'LOAN_REPAY' ? vicoba?.me?.loan?.id : undefined } });
      if (r.payment.status === 'FAILED') setErr(r.payment.error ?? 'Ombi limekataliwa. Jaribu tena.'); else setPay(r.payment); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const waiting = pay && ['PENDING', 'SENDING'].includes(pay.status);
  return (
    <form className="card fp-card fp-login" onSubmit={start}>
      <h1>{({ JOIN_FEE: 'Ada ya usajili', FINE: 'Lipa faini', SHARES: 'Nunua hisa', SOCIAL: 'Mfuko wa jamii', LOAN_REPAY: 'Rejesha mkopo', CONTRIBUTION: 'Changia kikundi' } as Record<PayKind, string>)[kind]}</h1>
      <p className="muted">{g.name}</p>
      {forMember && <div className="fp-balance"><span>Unamlipia</span><strong style={{ fontSize: 22 }}>{forMember.name}</strong><small>{forMember.memberNo ?? ''} · malipo yatahesabiwa kwake na atapata SMS ya risiti{kind === 'CONTRIBUTION' && !vicoba ? '. Faini zake ambazo hazijalipwa (kama zipo) zitaongezwa kwenye kiasi' : ''}</small></div>}
      {waiting ? (
        <div className="vk-wait">
          <div className="vk-spin" aria-hidden="true" />
          <strong>Angalia simu yako {pay!.phone}</strong>
          <p>Weka PIN ya mtandao wako kuthibitisha {tsh(pay!.amount)}. Ukurasa huu utajua yenyewe malipo yakifika.</p>
          {tries.current > 20 && <p className="muted">Bado tunasubiri... kama hukupata ujumbe wa PIN, ghairi na ujaribu tena.</p>}
          <Button type="button" variant="ghost" onClick={async () => { await vapi(`/payments/${pay!.id}/abandon`, { method: 'POST' }).catch(() => null); setPay(null); }}>Push haikufika? Ghairi</Button>
        </div>
      ) : pay?.status === 'FAILED' ? (
        <><Alert>Malipo hayakufanikiwa{pay.detail ? ` (${pay.detail})` : ''}. Hakuna kilichokatwa. Jaribu tena.</Alert><Button type="button" onClick={() => setPay(null)}>Jaribu tena</Button></>
      ) : (
        <>
          {kind === 'CONTRIBUTION' && <div className="field"><label htmlFor="vk-amt">Kiasi (TSh)</label>
            <input id="vk-amt" className="input fp-big" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} required /></div>}
          {fineSum > 0 && <div className="fp-balance vk-fine-add"><span>Jumla ya kulipa</span><strong>{tsh(Number(amount || 0) + fineSum)}</strong>
            <small>Mchango {tsh(Number(amount || 0))} + faini {tsh(fineSum)} ({addFines.map((f) => f.label).join(', ')}) — faini zimeongezwa moja kwa moja</small></div>}
          {kind === 'JOIN_FEE' && <div className="fp-balance"><span>Kiasi</span><strong>{tsh(g.joinFee)}</strong><small>Mara moja tu</small></div>}
          {kind === 'SHARES' && <>
            <div className="field"><label>Idadi ya hisa (wiki hii unaweza hadi {weekLeft})</label>
              <div className="vk-shares">{Array.from({ length: Math.max(1, Math.min(weekLeft, vicoba?.settings.maxSharesWeek ?? 5)) }, (_, i) => i + 1).map((n) =>
                <button key={n} type="button" className={shares === n ? 'on' : ''} onClick={() => setShares(n)}>{n}</button>)}</div></div>
            <div className="fp-balance"><span>Jumla</span><strong>{tsh(price * shares)}</strong><small>Hisa {shares} × {tsh(price)}</small></div>
          </>}
          {kind === 'SOCIAL' && (vicoba?.settings.socialFundAmount ? <div className="fp-balance"><span>Mfuko wa jamii</span><strong>{tsh(vicoba.settings.socialFundAmount)}</strong><small>Kwa dharura za wanachama</small></div>
            : <div className="field"><label htmlFor="vk-soc">Kiasi (TSh)</label><input id="vk-soc" className="input fp-big" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} required /></div>)}
          {kind === 'LOAN_REPAY' && vicoba?.me?.loan && <>
            <div className="fp-balance"><span>Deni la mkopo {vicoba.me.loan.loanNo}</span><strong>{tsh(vicoba.me.loan.outstanding)}</strong><small>Mwisho {vicoba.me.loan.dueDate ? date(vicoba.me.loan.dueDate) : ''}</small></div>
            <div className="field"><label htmlFor="vk-rep">Kiasi cha kurejesha (TSh)</label><input id="vk-rep" className="input fp-big" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} required /></div>
          </>}
          {kind === 'FINE' && fine && <div className="fp-balance"><span>Faini</span><strong>{tsh(fine.amount)}</strong><small>Kuchelewa mchango wa {fine.label} · fedha za kikundi</small></div>}
          <div className="field"><label htmlFor="vk-ph">Lipa kwa simu namba</label>
            <input id="vk-ph" className="input fp-big" inputMode="tel" value={ph} onChange={(e) => setPh(e.target.value)} required /></div>
          <p className="fp-help">M-Pesa, Airtel Money, Mixx by Yas au HaloPesa. Utapokea ombi la PIN kwenye simu hiyo.</p>
          <Alert>{err}</Alert>
          <Button type="submit" busy={busy} disabled={(kind === 'CONTRIBUTION' && Number(amount) < 500) || (kind === 'LOAN_REPAY' && !Number(amount)) || (kind === 'SHARES' && weekLeft < 1)}>Tuma ombi la malipo</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Rudi</Button>
        </>
      )}
    </form>
  );
}

function AddMember({ gid, onClose, onDone }: { gid: string; onClose: () => void; onDone: (m: string) => void }) {
  const [name, setName] = useState(''); const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await vapi<{ member: Row; delivery: { pin: string | null; error?: string | null } }>(`/groups/${gid}/members`, { method: 'POST', body: { name: name || undefined, phone } });
      onDone(r.delivery.pin ? `${name} ameongezwa (${r.member.memberNo}). SMS haikutumwa${r.delivery.error ? ` (${r.delivery.error})` : ''} — mpe PIN ${r.delivery.pin}; ataibadilisha akiingia.` : `${name} ameongezwa (${r.member.memberNo}) na kutumiwa SMS ya uanachama yenye PIN.`); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <h1>Ongeza mwanachama</h1>
      <p className="muted">Weka namba ya simu — jina lake linajitokeza lenyewe kutoka usajili wa mobile money. Atapata SMS ya uanachama na PIN ya kuingia, kisha atalipa ada ya usajili kwa simu yake.</p>
      <PhoneNameFields phoneLabel="Namba ya simu ya mwanachama" phone={phone} onPhone={setPhone} name={name} onName={(v) => setName(v)} lookup={vkLookup} autoFocus />
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={!phone.trim() || !name.trim()}>Ongeza</Button>
      <Button type="button" variant="ghost" onClick={onClose}>Ghairi</Button>
    </form>
  );
}

const CATS: [string, string][] = [['MSIBA', 'Msiba'], ['UGONJWA', 'Ugonjwa / matibabu'], ['DHARURA', 'Dharura / janga'], ['MAENDELEO', 'Maendeleo'], ['SHEREHE', 'Sherehe'], ['MENGINEYO', 'Mengineyo']];
function RequestHelp({ g, members, available, onClose, onDone }: { g: Row; members: Row[]; available: string; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ category: 'MSIBA', beneficiaryMemberId: '', beneficiaryName: '', payoutPhone: '', amount: '', reason: '', pin: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const pickMember = (mid: string) => { const m = members.find((x) => x.id === mid); setF({ ...f, beneficiaryMemberId: mid, beneficiaryName: m?.name ?? f.beneficiaryName, payoutPhone: m?.phone && !m.phone.includes('•') ? m.phone : f.payoutPhone }); };
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { await vapi(`/groups/${g.id}/expenses`, { method: 'POST', body: { ...f, beneficiaryMemberId: f.beneficiaryMemberId || undefined, amount: Number(f.amount) } });
      onDone(g.type === 'VICOBA' ? 'Ombi limetumwa — viongozi wenzako wawili wanatakiwa kuidhinisha' : 'Ombi limetumwa kwa Mweka hazina kukagua'); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="card fp-card fp-login" onSubmit={submit}>
      <h1>{g.type === 'VICOBA' ? 'Omba msaada / matumizi' : 'Ombi la kutoa pesa'}</h1>
      <p className="muted">Salio linalopatikana: <b>{tsh(available)}</b>. {g.type === 'VICOBA'
        ? <>Fedha zinatolewa tu <b>viongozi wote watatu</b> (Mwenyekiti, Katibu na Mweka hazina) wakiidhinisha. Wewe unathibitisha ombi kwa PIN yako.</>
        : <>Ukituma, ombi linakwenda kwa <b>Mweka hazina</b> kukagua, wajumbe wote wanapata SMS, kisha <b>Mwenyekiti</b> anapitisha na CoopLink inatuma fedha.</>}</p>
      <div className="field"><label htmlFor="vk-c">Aina</label><select id="vk-c" className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
      <div className="field"><label htmlFor="vk-m">Mnufaika ni mwanachama?</label><select id="vk-m" className="select" value={f.beneficiaryMemberId} onChange={(e) => pickMember(e.target.value)}>
        <option value="">— Hapana / mtu mwingine —</option>{members.filter((m) => m.status === 'ACTIVE').map((m) => <option key={m.id} value={m.id}>{m.name} ({m.memberNo})</option>)}</select></div>
      <div className="field"><label htmlFor="vk-b">Jina la anayepokea</label><input id="vk-b" className="input" value={f.beneficiaryName} onChange={(e) => setF({ ...f, beneficiaryName: e.target.value })} required /></div>
      <div className="field"><label htmlFor="vk-pp">Simu itakayopokea fedha</label><input id="vk-pp" className="input" inputMode="tel" value={f.payoutPhone} onChange={(e) => setF({ ...f, payoutPhone: e.target.value })} placeholder="07XXXXXXXX" required /></div>
      <div className="field"><label htmlFor="vk-a">Kiasi (TSh)</label><input id="vk-a" className="input fp-big" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/\D/g, '') })} required /></div>
      <div className="field"><label htmlFor="vk-r">Sababu</label><textarea id="vk-r" className="textarea" rows={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="mf. Msiba wa baba yake Rehema, mazishi tarehe 12" required /></div>
      <div className="field"><label htmlFor="vk-rp">PIN yako (kuthibitisha ombi)</label><input id="vk-rp" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '') })} required /></div>
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={!f.amount || Number(f.amount) > Number(available) || f.pin.length < 4}>Tuma ombi</Button>
      <Button type="button" variant="ghost" onClick={onClose}>Ghairi</Button>
    </form>
  );
}

const FREQ: Record<string, string> = { MONTHLY: 'kila mwezi', WEEKLY: 'kila wiki', ANY: 'wakati wowote' };
/** Ripoti ya Mwenyekiti: waliosajiliwa, waliolipa ada, wanaodaiwa — inachapishwa au kuhifadhiwa kama PDF */
function Report({ gid, onClose }: { gid: string; onClose: () => void }) {
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [part, setPart] = useState<'all' | 'reg' | 'paid' | 'owe' | 'month'>('all');
  const [month, setMonth] = useState('');
  useEffect(() => { vapi<Row>(`/groups/${gid}/report${month ? `?month=${month}` : ''}`).then(setD).catch((e) => setErr((e as Error).message)); }, [gid, month]);
  useEffect(() => {
    if (!d) return;
    const t = document.title;
    document.title = `Ripoti ${d.group.code} ${d.group.name} ${new Date(d.generatedAt).toISOString().slice(0, 10)}`;
    return () => { document.title = t; };
  }, [d]);
  if (err) return <div className="card fp-card"><Alert>{err}</Alert><Button variant="secondary" onClick={onClose}>← Rudi</Button></div>;
  if (!d) return <Loading />;
  const { group: g, summary: s, balance: b } = d;
  const live = (d.members as Row[]).filter((x) => x.status !== 'LEFT');
  const paid = live.filter((x) => x.status === 'ACTIVE');
  const owe = live.filter((x) => Number(x.owed) > 0).sort((a, z) => Number(z.owed) - Number(a.owed));
  const regular = g.contributionAmount && g.contributionFrequency !== 'ANY';
  return (
    <div className="vk-report-wrap">
      <div className="no-print vk-report-bar">
        <Button variant="ghost" onClick={onClose}>← Rudi</Button>
        <select className="input" value={part} onChange={(e) => setPart(e.target.value as typeof part)} aria-label="Sehemu za ripoti">
          <option value="all">Ripoti kamili</option><option value="reg">Waliojisajili tu</option><option value="paid">Waliolipa ada tu</option><option value="owe">Wanaodaiwa tu</option><option value="month">Michango ya mwezi tu</option>
        </select>
        <Button onClick={() => window.print()}>Pakua PDF / Chapisha</Button>
      </div>
      <p className="no-print fp-help">Bonyeza "Pakua PDF", kisha kwenye dirisha la kuchapisha chagua <b>"Save as PDF" / "Hifadhi kama PDF"</b>.</p>
      <article className="vk-report">
        <header className="vk-rep-head">
          <div><LogoMark size={34} /></div>
          <div><small>COOPLINK VIKUNDI · RIPOTI YA KIKUNDI</small><h1>{g.name}</h1>
            <p>{g.code}{g.district ? ` · ${g.district}` : ''}{g.region ? `, ${g.region}` : ''} · Ada ya usajili {tsh(g.joinFee)}{regular ? ` · Mchango ${tsh(g.contributionAmount)} ${FREQ[g.contributionFrequency]}` : ''}</p></div>
          <div className="vk-rep-meta">Tarehe: {dateTime(d.generatedAt)}<br />Imetolewa na: {d.by.name} (Mwenyekiti)</div>
        </header>
        <section className="vk-rep-kpis">
          <div><span>Waliojisajili</span><strong>{s.registered}</strong></div>
          <div><span>Waliolipa ada</span><strong>{s.feePaid}</strong></div>
          <div><span>Hawajalipa ada</span><strong>{s.feeUnpaid}</strong></div>
          <div><span>Wanaodaiwa</span><strong>{s.owing}</strong></div>
          {g.type === 'VICOBA' ? <div><span>Hisa (mzunguko {g.cycleNo})</span><strong>{tsh(s.sharesValue)}</strong></div> : <div><span>Michango yote</span><strong>{tsh(s.contributions)}</strong></div>}
          <div><span>Salio la kikundi</span><strong>{tsh(b.balance)}</strong></div>
          <div><span>Jumla ya madeni</span><strong>{tsh(s.owed)}</strong></div>
        </section>
        {(part === 'all' || part === 'reg') && <section><h2>1. Wanachama waliojisajili ({live.length})</h2>
          <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Cheo</th><th>Simu</th><th>Alisajiliwa</th><th>Hali</th><th className="num">{g.type === 'VICOBA' ? 'Hisa' : 'Michango'}</th></tr></thead>
            <tbody>{live.map((x, i) => <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{ROLES[x.role]}</td><td>{x.phone}</td><td>{date(x.createdAt)}</td>
              <td>{x.status === 'ACTIVE' ? 'Hai' : 'Hajalipa ada'}</td><td className="num">{g.type === 'VICOBA' ? <>{x.shares}<small>{tsh(x.sharesValue)}</small></> : tsh(x.total)}</td></tr>)}</tbody></table></section>}
        {(part === 'all' || part === 'paid') && <section><h2>{part === 'all' ? '2. ' : ''}Waliolipa ada ya usajili ({paid.length})</h2>
          {paid.length === 0 ? <p className="muted">Bado hakuna aliyelipa ada.</p> :
          <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Tarehe ya kulipa</th><th>Risiti</th><th className="num">Ada</th></tr></thead>
            <tbody>{paid.map((x, i) => <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{x.feePaidAt ? date(x.feePaidAt) : x.joinedAt ? date(x.joinedAt) : '-'}</td><td>{x.feeReceipt ?? '-'}</td><td className="num">{tsh(g.joinFee)}</td></tr>)}</tbody>
            <tfoot><tr><td colSpan={5}>Jumla</td><td className="num">{tsh(paid.length * Number(g.joinFee))}</td></tr></tfoot></table>}</section>}
        {(part === 'all' || part === 'owe') && <section><h2>{part === 'all' ? '3. ' : ''}Wanaodaiwa ({owe.length})</h2>
          {owe.length === 0 ? <p className="muted">Hakuna anayedaiwa.</p> :
          <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Simu</th><th className="num">Ada ya usajili</th>{regular && <th className="num">Michango ({FREQ[g.contributionFrequency]})</th>}{Number(s.fineOwed) > 0 && <th className="num">Faini</th>}{Number(s.loanOwed) > 0 && <th className="num">Mkopo</th>}<th className="num">Jumla ya deni</th></tr></thead>
            <tbody>{owe.map((x, i) => <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{x.phone}</td><td className="num">{Number(x.feeOwed) ? tsh(x.feeOwed) : '-'}</td>
              {regular && <td className="num">{Number(x.contribOwed) ? <>{tsh(x.contribOwed)}<small> (amelipa {tsh(x.total)} kati ya {tsh(x.expected)})</small></> : '-'}</td>}{Number(s.fineOwed) > 0 && <td className="num">{Number(x.fineOwed) ? tsh(x.fineOwed) : '-'}</td>}{Number(s.loanOwed) > 0 && <td className="num">{Number(x.loanOwed) ? tsh(x.loanOwed) : '-'}</td>}<td className="num"><b>{tsh(x.owed)}</b></td></tr>)}</tbody>
            <tfoot><tr><td colSpan={4}>Jumla</td><td className="num">{tsh(s.feeOwed)}</td>{regular && <td className="num">{tsh(s.contribOwed)}</td>}{Number(s.fineOwed) > 0 && <td className="num">{tsh(s.fineOwed)}</td>}{Number(s.loanOwed) > 0 && <td className="num">{tsh(s.loanOwed)}</td>}<td className="num">{tsh(s.owed)}</td></tr></tfoot></table>}
          {regular ? <p className="vk-rep-note">Deni la michango = mchango wa kawaida ({tsh(g.contributionAmount)} {FREQ[g.contributionFrequency]}) kwa kila kipindi tangu mwanachama alipolipa ada ya usajili, ukijumuisha kipindi cha sasa, ukitoa alichokwisha changia.</p>
            : <p className="vk-rep-note">Kikundi hiki hakina mchango wa kawaida uliopangwa, kwa hiyo deni ni ada ya usajili tu.</p>}</section>}
        {(part === 'all' || part === 'month') && <MonthSection r={d.monthlyReport} members={live} num={part === 'all' ? '4. ' : ''} onMonth={setMonth} />}
        <footer className="vk-rep-foot"><div>Sahihi ya Mwenyekiti: ______________________</div><div>Sahihi ya Mweka hazina: ______________________</div>
          <small>Ripoti hii imetolewa na mfumo wa CoopLink. Takwimu zinatoka kwenye malipo yaliyothibitishwa kwa simu.</small></footer>
      </article>
    </div>
  );
}

const monthName = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
/** Michango ya mwezi: waliolipa (kiasi, tarehe, risiti), ambao hawajalipa, na mwenendo wa miezi 6 */
function MonthSection({ r, members, num, onMonth }: { r: Row; members: Row[]; num: string; onMonth: (m: string) => void }) {
  const exp = r.expected ? Number(r.expected) : null;
  const monthly = r.frequency === 'MONTHLY' && exp;
  const ym = (d: string | null) => (d ? new Date(new Date(d).getTime() + 3 * 3600_000).toISOString().slice(0, 7) : null);
  const cell = (id: string, mo: string) => (r.grid as Row[]).find((g) => g.memberId === id && g.month === mo);
  // waliopaswa kuchangia mwezi huo: wanachama hai waliojiunga kabla ya mwisho wa mwezi
  const due = members.filter((x) => x.status === 'ACTIVE' && (!x.joinedAt || (ym(x.joinedAt) ?? '') <= r.month));
  const paid = due.map((x) => ({ x, c: cell(x.id, r.month) })).filter((p) => p.c);
  const unpaid = due.filter((x) => !cell(x.id, r.month) || (monthly && Number(cell(x.id, r.month)!.amount) < exp!));
  const total = (r.payments as Row[]).reduce((t, p) => t + Number(p.amount), 0);
  return (
    <section>
      <div className="vk-rep-h2row"><h2>{num}Michango ya mwezi — {monthName(r.month)}</h2>
        <label className="no-print">Chagua mwezi <input type="month" className="input" value={r.month} onChange={(e) => e.target.value && onMonth(e.target.value)} /></label></div>
      <div className="vk-rep-kpis">
        <div><span>Waliochangia</span><strong>{paid.length} / {due.length}</strong></div>
        <div><span>Hawajachangia{monthly ? ' / hawajakamilisha' : ''}</span><strong>{unpaid.length}</strong></div>
        <div><span>Kilichokusanywa</span><strong>{tsh(total)}</strong></div>
        {monthly && <div><span>Kilichotarajiwa</span><strong>{tsh(exp! * due.length)}</strong></div>}
      </div>
      <h3>Waliochangia ({(r.payments as Row[]).length} malipo)</h3>
      {(r.payments as Row[]).length === 0 ? <p className="muted">Hakuna mchango uliolipwa mwezi huu.</p> :
      <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Tarehe</th><th>Risiti</th><th>Simu iliyolipa</th><th className="num">Kiasi</th></tr></thead>
        <tbody>{(r.payments as Row[]).map((p, i) => { const x = members.find((y) => y.id === p.memberId); return (
          <tr key={i}><td>{i + 1}</td><td>{x?.memberNo ?? '-'}</td><td>{x?.name ?? '-'}{p.byOther && <small>alilipiwa na {p.payerName}</small>}</td><td>{dateTime(p.paidAt)}</td><td>{p.receiptNo ?? '-'}</td><td>{p.phone}</td><td className="num">{tsh(p.amount)}</td></tr>); })}</tbody>
        <tfoot><tr><td colSpan={6}>Jumla</td><td className="num">{tsh(total)}</td></tr></tfoot></table>}
      <h3>Hawajachangia{monthly ? ' au hawajakamilisha' : ''} ({unpaid.length})</h3>
      {unpaid.length === 0 ? <p className="muted">Wote wamechangia mwezi huu.</p> :
      <table className="vk-rep-table"><thead><tr><th>#</th><th>Namba</th><th>Jina</th><th>Simu</th><th className="num">Amelipa</th>{monthly && <th className="num">Anadaiwa mwezi huu</th>}</tr></thead>
        <tbody>{unpaid.map((x, i) => { const c = cell(x.id, r.month); const got = c ? Number(c.amount) : 0; return (
          <tr key={x.id}><td>{i + 1}</td><td>{x.memberNo}</td><td>{x.name}</td><td>{x.phone}</td><td className="num">{got ? tsh(got) : '-'}</td>{monthly && <td className="num"><b>{tsh(exp! - got)}</b></td>}</tr>); })}</tbody></table>}
      <h3>Mwenendo wa michango (miezi 6)</h3>
      <table className="vk-rep-table vk-rep-grid"><thead><tr><th>Jina</th>{(r.months as string[]).map((mo) => <th key={mo} className="num">{MONTHS[Number(mo.slice(5)) - 1].slice(0, 3)} {mo.slice(2, 4)}</th>)}<th className="num">Jumla</th></tr></thead>
        <tbody>{members.filter((x) => x.status === 'ACTIVE').map((x) => {
          let t = 0;
          return <tr key={x.id}><td>{x.name}<small>{x.memberNo}</small></td>{(r.months as string[]).map((mo) => {
            const c = cell(x.id, mo); if (c) t += Number(c.amount);
            const before = x.joinedAt && (ym(x.joinedAt) ?? '') > mo;
            const short = monthly && c && Number(c.amount) < exp!;
            return <td key={mo} className={`num ${c ? (short ? 'vk-g-part' : 'vk-g-ok') : before ? 'vk-g-na' : 'vk-g-no'}`}>{c ? Number(c.amount).toLocaleString('en-US') : before ? '·' : '✗'}</td>;
          })}<td className="num"><b>{t.toLocaleString('en-US')}</b></td></tr>;
        })}</tbody></table>
      <p className="vk-rep-note">Kiasi ni kwa shilingi. ✗ = hakuchangia mwezi huo · = alikuwa bado hajajiunga.{monthly ? ` Rangi ya njano = amechangia chini ya mchango wa kawaida (${tsh(exp!)}).` : ''}</p>
    </section>
  );
}

/** Mwenyekiti: kanuni ya faini, waliochelewa mchango wa mwezi, kuweka / kufuta / kulipia faini */
function FinesPanel({ g, onClose, onPay }: { g: Row; onClose: () => void; onPay: (fine: Row, member: Row) => void }) {
  const [period, setPeriod] = useState('');
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [rule, setRule] = useState({ dueDay: '', amount: '', pin: '' });
  const [pick, setPick] = useState<string[]>([]);
  const [imp, setImp] = useState({ amount: '', reason: '', pin: '' });
  const [waive, setWaive] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    vapi<Row>(`/groups/${g.id}/fines${period ? `?period=${period}` : ''}`).then((r) => {
      setD(r); setPick([]);
      setRule((x) => (x.dueDay ? x : { dueDay: r.dueDay ? String(r.dueDay) : '', amount: r.fineAmount ? String(Number(r.fineAmount)) : '', pin: '' }));
    }).catch((e) => setErr((e as Error).message));
  }, [g.id, period]);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<string>) => {
    setErr(null); setOk(null); setBusy(true);
    try { setOk(await fn()); load(); window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  if (!d) return err ? <div className="card fp-card"><Alert>{err}</Alert><Button variant="secondary" onClick={onClose}>← Rudi</Button></div> : <Loading />;
  const late = (d.late ?? []) as Row[];
  const can = late.filter((x) => !x.fine);
  const fines = (d.fines ?? []) as Row[];
  const ST: Record<string, string> = { UNPAID: 'Haijalipwa', PAID: 'Imelipwa', WAIVED: 'Imefutwa' };
  return (
    <div className="stack vk-fines">
      <button type="button" className="vk-link" onClick={onClose}>← Rudi</button>
      <h1 style={{ margin: 0 }}>Faini za kuchelewa</h1>
      <p className="muted" style={{ margin: 0 }}>{g.name}</p>
      <Alert kind="ok">{ok}</Alert><Alert>{err}</Alert>

      <form className="card fp-card" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        await vapi(`/groups/${g.id}/fine-rule`, { method: 'PUT', body: { dueDay: Number(rule.dueDay), amount: Number(rule.amount), pin: rule.pin } });
        setRule((x) => ({ ...x, pin: '' }));
        return 'Kanuni ya faini imehifadhiwa na wanachama wote wamejulishwa kwa SMS';
      }); }}>
        <strong>Kanuni ya faini (iliyokubaliwa na wanachama)</strong>
        <div className="vk-row2">
          <div className="field"><label htmlFor="fr-d">Mchango ulipwe kufikia tarehe</label>
            <input id="fr-d" className="input" inputMode="numeric" value={rule.dueDay} onChange={(e) => setRule({ ...rule, dueDay: e.target.value.replace(/\D/g, '').slice(0, 2) })} placeholder="mf. 10" required /></div>
          <div className="field"><label htmlFor="fr-a">Faini (TSh)</label>
            <input id="fr-a" className="input" inputMode="numeric" value={rule.amount} onChange={(e) => setRule({ ...rule, amount: e.target.value.replace(/\D/g, '') })} placeholder="mf. 2000" required /></div>
        </div>
        <p className="fp-help">Tarehe 1 hadi 28 ya kila mwezi. Wanachama wote watapata SMS ya kanuni hii.</p>
        <div className="field"><label htmlFor="fr-p">PIN yako</label>
          <input id="fr-p" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={rule.pin} onChange={(e) => setRule({ ...rule, pin: e.target.value.replace(/\D/g, '') })} required /></div>
        <Button type="submit" busy={busy} disabled={rule.pin.length < 4 || !rule.dueDay || !rule.amount}>{d.configured ? 'Badilisha kanuni' : 'Weka kanuni'}</Button>
      </form>

      {d.configured && <div className="card fp-card">
        <div className="vk-rep-h2row"><strong>Waliochelewa mchango wa {d.label}</strong>
          <label>Mwezi <input type="month" className="input" value={d.period} onChange={(e) => e.target.value && setPeriod(e.target.value)} /></label></div>
        <p className="fp-help">Tarehe ya mwisho: {d.dueDay} {d.label}{d.expected ? ` · mchango wa kawaida ${tsh(d.expected)}` : ''} · wanaopaswa kuchangia {d.due}</p>
        {!d.passed ? <Alert kind="warn">Tarehe ya mwisho ya {d.label} bado haijapita — faini zinawekwa baada ya tarehe {d.dueDay}.</Alert>
        : late.length === 0 ? <p className="muted">Hakuna aliyechelewa mwezi huu. 👏</p> : <>
          <div className="vk-late">{late.map((x) => (
            <label key={x.id} className={`vk-late-row${x.fine ? ' done' : ''}`}>
              <input type="checkbox" disabled={!!x.fine} checked={pick.includes(x.id)} onChange={(e) => setPick(e.target.checked ? [...pick, x.id] : pick.filter((y) => y !== x.id))} />
              <span><b>{x.name}</b><small>{x.memberNo} · alilipa {tsh(x.byDue)} kabla ya tarehe{Number(x.after) ? ` · ${tsh(x.after)} baadaye` : Number(x.byDue) ? ' · hajakamilisha' : ' · hajalipa'}</small></span>
              {x.fine ? <em>Faini {tsh(x.fine.amount)} · {ST[x.fine.status]}</em> : null}
            </label>))}</div>
          {can.length > 0 && <form onSubmit={(e) => { e.preventDefault(); void run(async () => {
            const r = await vapi<{ created: number }>(`/groups/${g.id}/fines`, { method: 'POST', body: { period: d.period, memberIds: pick, amount: imp.amount ? Number(imp.amount) : undefined, reason: imp.reason || undefined, pin: imp.pin } });
            setImp({ amount: '', reason: '', pin: '' });
            return `Faini ${r.created} zimewekwa na wahusika wamejulishwa kwa SMS`;
          }); }}>
            <div className="vk-actions" style={{ marginTop: 8 }}>
              <Button type="button" variant="ghost" size="sm" onClick={() => setPick(pick.length === can.length ? [] : can.map((x) => x.id))}>{pick.length === can.length ? 'Ondoa wote' : `Chagua wote (${can.length})`}</Button>
            </div>
            <div className="vk-row2">
              <div className="field"><label htmlFor="fi-a">Kiasi (TSh)</label><input id="fi-a" className="input" inputMode="numeric" value={imp.amount} placeholder={String(Number(d.fineAmount))} onChange={(e) => setImp({ ...imp, amount: e.target.value.replace(/\D/g, '') })} /></div>
              <div className="field"><label htmlFor="fi-r">Maelezo (si lazima)</label><input id="fi-r" className="input" value={imp.reason} maxLength={200} onChange={(e) => setImp({ ...imp, reason: e.target.value })} /></div>
            </div>
            <div className="field"><label htmlFor="fi-p">PIN yako</label>
              <input id="fi-p" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={imp.pin} onChange={(e) => setImp({ ...imp, pin: e.target.value.replace(/\D/g, '') })} required /></div>
            <Button type="submit" busy={busy} disabled={!pick.length || imp.pin.length < 4}>Weka faini kwa {pick.length || ''} waliochaguliwa</Button>
          </form>}
        </>}
      </div>}

      <div className="card fp-card">
        <strong>Faini zote</strong>
        <p className="fp-help">Hazijalipwa {tsh(d.totals.unpaid)} · Zimelipwa {tsh(d.totals.paid)} · Zimefutwa {tsh(d.totals.waived)}</p>
        {fines.length === 0 ? <p className="muted">Bado hakuna faini.</p> : <div className="fp-ledger">{fines.map((f) => (
          <div key={f.id} className="fp-led">
            <div><strong>{f.name}</strong><small>{f.memberNo} · {f.label}{f.reason ? ` · ${f.reason}` : ''}{f.waiveReason ? ` · Imefutwa: ${f.waiveReason}` : ''}</small></div>
            <div className="fp-led-r"><strong>{tsh(f.amount)}</strong><small>{ST[f.status]}</small>
              {f.status === 'UNPAID' && <span className="vk-fine-act"><button type="button" className="vk-link" onClick={() => onPay(f, { id: f.memberId, name: f.name, memberNo: f.memberNo })}>Mlipie</button>
                <button type="button" className="vk-link" onClick={() => setWaive(f)}>Futa</button></span>}</div>
          </div>))}</div>}
      </div>

      {waive && <WaiveFine f={waive} onClose={() => setWaive(null)} onDone={(m) => { setWaive(null); setOk(m); load(); }} />}
    </div>
  );
}

function WaiveFine({ f, onClose, onDone }: { f: Row; onClose: () => void; onDone: (m: string) => void }) {
  const [reason, setReason] = useState(''); const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  return (
    <form className="card fp-card" onSubmit={async (e) => { e.preventDefault(); setErr(null); setBusy(true);
      try { await vapi(`/fines/${f.id}/waive`, { method: 'POST', body: { reason, pin } }); onDone(`Faini ya ${f.name} imefutwa na amejulishwa kwa SMS`); }
      catch (x) { setErr((x as Error).message); } finally { setBusy(false); } }}>
      <strong>Futa faini ya {f.name} ({tsh(f.amount)}, {f.label})</strong>
      <div className="field"><label htmlFor="wf-r">Sababu</label><input id="wf-r" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} required /></div>
      <div className="field"><label htmlFor="wf-p">PIN yako</label><input id="wf-p" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} required /></div>
      <Alert>{err}</Alert>
      <div className="vk-actions"><Button type="submit" busy={busy} disabled={reason.trim().length < 3 || pin.length < 4}>Futa faini</Button><Button type="button" variant="ghost" onClick={onClose}>Ghairi</Button></div>
    </form>
  );
}

// ------------------------------ VICOBA TWIGA ------------------------------
const LOAN_ST: Record<string, string> = { PENDING_APPROVAL: 'Inasubiri idhini', APPROVED: 'Imeidhinishwa — CoopLink inatuma', DISBURSED: 'Imetolewa', REPAID: 'Imelipwa yote', REJECTED: 'Imekataliwa', CANCELLED: 'Imeghairiwa' };

/** Mwanachama anaomba mkopo: hadi mara N ya akiba ya hisa; anaona riba na jumla ya kurejesha kabla ya kutuma */
function LoanRequest({ g, v, phone, onClose, onDone }: { g: Row; v: Row; phone: string; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ amount: '', months: '1', reason: '', payoutPhone: phone, pin: '' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const amt = Number(f.amount) || 0, months = Number(f.months) || 1, pct = Number(v.settings.loanInterestPct);
  const interest = Math.round(amt * pct * months / 100);
  const max = Math.min(Number(v.me.maxLoan), Math.max(0, Number(v.funds.loanAvailable)));
  return (
    <form className="card fp-card fp-login" onSubmit={async (e) => {
      e.preventDefault(); setErr(null); setBusy(true);
      try { const r = await vapi<{ loan: Row }>(`/groups/${g.id}/loans`, { method: 'POST', body: { amount: amt, months, reason: f.reason, payoutPhone: f.payoutPhone, pin: f.pin } });
        onDone(`Ombi la mkopo ${r.loan.loanNo} limetumwa kwa viongozi kuidhinisha`); }
      catch (x) { setErr((x as Error).message); } finally { setBusy(false); } }}>
      <h1>Omba mkopo</h1>
      <p className="muted">{g.name}</p>
      <div className="fp-balance"><span>Unaweza kukopa hadi</span><strong>{tsh(max)}</strong><small>Mara {v.settings.loanMultiplier} ya akiba yako ({tsh(v.me.value)}) · mfuko una {tsh(Math.max(0, Number(v.funds.loanAvailable)))}</small></div>
      <div className="field"><label htmlFor="ln-a">Kiasi (TSh)</label><input id="ln-a" className="input fp-big" inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/\D/g, '') })} required /></div>
      <div className="field"><label htmlFor="ln-m">Muda wa kurejesha</label>
        <select id="ln-m" className="input" value={f.months} onChange={(e) => setF({ ...f, months: e.target.value })}>{Array.from({ length: v.settings.loanMaxMonths }, (_, i) => i + 1).map((n) => <option key={n} value={n}>Mwezi {n}</option>)}</select></div>
      {amt > 0 && <div className="vk-loan-sum"><span>Riba ({pct}% × miezi {months})</span><b>{tsh(interest)}</b><span>Utarejesha jumla</span><b>{tsh(amt + interest)}</b></div>}
      <div className="field"><label htmlFor="ln-r">Matumizi ya mkopo</label><input id="ln-r" className="input" value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="mf. mtaji wa biashara" required /></div>
      <div className="field"><label htmlFor="ln-p">Simu ya kupokea mkopo</label><input id="ln-p" className="input" inputMode="tel" value={f.payoutPhone} onChange={(e) => setF({ ...f, payoutPhone: e.target.value })} required /></div>
      <div className="field"><label htmlFor="ln-pin">PIN yako</label><input id="ln-pin" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '') })} required /></div>
      <p className="fp-help">Viongozi wote (isipokuwa wewe ukiwa kiongozi) wataidhinisha kwa PIN zao, kisha CoopLink itakutumia fedha.</p>
      <Alert>{err}</Alert>
      <Button type="submit" busy={busy} disabled={amt < 1000 || amt > max || f.reason.trim().length < 5 || f.pin.length < 4}>Tuma ombi la mkopo</Button>
      <Button type="button" variant="ghost" onClick={onClose}>Rudi</Button>
    </form>
  );
}

/** Mikopo ya kikundi: kila mtu anaona (uwazi); viongozi wanaidhinisha kwa PIN; mkopaji anaweza kughairi kabla ya uamuzi */
function Loans({ v, mine, onChange }: { v: Row; mine: Row; onChange: (m: string) => void }) {
  const [decide, setDecide] = useState<{ l: Row; d: 'APPROVE' | 'REJECT' } | null>(null);
  const [pin, setPin] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const loans = v.loans as Row[];
  if (!loans.length) return <div className="card fp-card fp-empty">Bado hakuna mkopo katika kikundi.</div>;
  return (
    <div className="card fp-list">{loans.map((l) => {
      const canDecide = mine.leader && l.status === 'PENDING_APPROVAL' && l.memberId !== mine.memberId && !(l.decisions as Row[]).some((x) => x.memberId === mine.memberId);
      return (
        <div className="fp-led vk-loan" key={l.id}>
          <div><strong>{l.name}</strong><small>{l.loanNo} · {tsh(l.principal)} kwa miezi {l.months} · riba {tsh(l.interest)} · {l.reason}</small>
            {(l.decisions as Row[]).length > 0 && <small>{(l.decisions as Row[]).map((x) => `${x.decision === 'APPROVE' ? '✓' : '✗'} ${x.name.split(' ')[0]}`).join(' · ')}</small>}
            {l.status === 'DISBURSED' && <small>Amelipa {tsh(l.paid)} · deni {tsh(l.outstanding)}{l.dueDate ? ` · mwisho ${date(l.dueDate)}` : ''}</small>}
            {decide && decide.l.id === l.id && <form className="vk-decide" onSubmit={async (e) => { e.preventDefault(); setErr(null); setBusy(true);
              try { const r = await vapi<{ loan: Row }>(`/loans/${l.id}/decide`, { method: 'POST', body: { decision: decide.d, pin } }); setDecide(null); setPin('');
                onChange(r.loan.status === 'APPROVED' ? `Mkopo ${l.loanNo} umeidhinishwa — CoopLink itatuma fedha` : r.loan.status === 'REJECTED' ? 'Mkopo umekataliwa' : 'Idhini yako imehifadhiwa'); }
              catch (x) { setErr((x as Error).message); } finally { setBusy(false); } }}>
              <input className="input fp-pin" type="password" inputMode="numeric" maxLength={6} placeholder="PIN yako" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoFocus />
              <Button type="submit" size="sm" busy={busy} variant={decide.d === 'REJECT' ? 'danger' : 'primary'} disabled={pin.length < 4}>{decide.d === 'APPROVE' ? 'Idhinisha' : 'Kataa'}</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDecide(null)}>Ghairi</Button>
              {err && <span className="vk-bad">{err}</span>}
            </form>}
          </div>
          <div className="fp-led-r"><strong>{tsh(l.status === 'DISBURSED' ? l.outstanding : l.principal)}</strong><small>{LOAN_ST[l.status] ?? l.status}</small>
            {canDecide && !decide && <span className="vk-fine-act"><button type="button" className="vk-link" onClick={() => setDecide({ l, d: 'APPROVE' })}>Idhinisha</button>
              <button type="button" className="vk-link" onClick={() => setDecide({ l, d: 'REJECT' })}>Kataa</button></span>}
            {l.memberId === mine.memberId && l.status === 'PENDING_APPROVAL' && <button type="button" className="vk-link" onClick={async () => {
              try { await vapi(`/loans/${l.id}/cancel`, { method: 'POST' }); onChange('Ombi la mkopo limeghairiwa'); } catch (x) { onChange((x as Error).message); } }}>Ghairi</button>}
          </div>
        </div>);
    })}</div>
  );
}

/** Mgao wa mwisho wa mzunguko: hesabu kwa uwiano wa hisa; Mwenyekiti anaanzisha, Katibu na Mweka hazina wanaidhinisha */
function ShareoutPanel({ g, v, mine, onClose, onDone }: { g: Row; v: Row; mine: Row; onClose: () => void; onDone: (m: string) => void }) {
  const [pv, setPv] = useState<Row | null>(null);
  const [pin, setPin] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { vapi<Row>(`/groups/${g.id}/shareout/preview`).then(setPv).catch((e) => setErr((e as Error).message)); }, [g.id]);
  const pending = (v.shareouts as Row[]).find((s) => s.status === 'PENDING_APPROVAL');
  const decided = pending && (pending.decisions as Row[]).some((x) => x.memberId === mine.memberId);
  const active = (v.loans as Row[]).filter((l) => ['PENDING_APPROVAL', 'APPROVED', 'DISBURSED'].includes(l.status));
  const run = async (path: string, body: Row, msg: string) => {
    setErr(null); setBusy(true);
    try { await vapi(path, { method: 'POST', body }); onDone(msg); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <button type="button" className="vk-link" onClick={onClose}>← Rudi</button>
      <h1 style={{ margin: 0 }}>Mgao wa mzunguko {v.settings.cycleNo}</h1>
      <p className="muted" style={{ margin: 0 }}>{g.name} · mzunguko ulianza {date(v.settings.cycleStartedAt)}</p>
      <Alert>{err}</Alert>
      {pv && active.length === 0 && <div className="card fp-card">
        <div className="fp-kpis">
          <div><span>Mfuko utakaogawanywa</span><strong>{tsh(pv.distributed)}</strong><small>Hisa {pv.totalShares}</small></div>
          <div><span>Akiba + faida</span><strong>{tsh(pv.savings)}</strong><small>Faida (riba + faini) {tsh(pv.profit)}</small></div>
        </div>
        <div className="fp-ledger">{(pv.lines as Row[]).map((l) => (
          <div className="fp-led" key={l.memberId}><div><strong>{l.name}</strong><small>{l.memberNo} · hisa {l.shares} · akiba {tsh(l.savings)} · faida {tsh(l.profit)}</small></div>
            <div className="fp-led-r"><strong>{tsh(l.payout)}</strong></div></div>))}</div>
        {Number(pv.remainder) > 0 && <p className="fp-help">Shilingi {tsh(pv.remainder)} zinabaki kikundini (kugawanya kwa shilingi kamili).</p>}
      </div>}
      {active.length > 0 && <Alert kind="warn">Mikopo {active.length} bado haijakamilika — hesabu ya mgao itaonekana na mgao utafanyika mikopo yote ikishalipwa.</Alert>}
      {pending ? <div className="card fp-card">
        <strong>Ombi la mgao linasubiri idhini</strong>
        <p className="fp-help">{(pending.decisions as Row[]).map((x) => `✓ ${x.name} (${ROLES[x.role] ?? x.role})`).join(' · ')}</p>
        {mine.leader && !decided && <>
          <div className="field"><label htmlFor="so-p">PIN yako</label><input id="so-p" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></div>
          <div className="vk-actions">
            <Button busy={busy} disabled={pin.length < 4} onClick={() => run(`/shareouts/${pending.id}/decide`, { decision: 'APPROVE', pin }, 'Umeidhinisha mgao')}>Idhinisha mgao</Button>
            <Button variant="danger" busy={busy} disabled={pin.length < 4} onClick={() => run(`/shareouts/${pending.id}/decide`, { decision: 'REJECT', pin }, 'Mgao umekataliwa')}>Kataa</Button>
          </div></>}
      </div> : mine.role === 'MWENYEKITI' && <div className="card fp-card">
        <strong>Anzisha mgao</strong>
        <p className="fp-help">Mfuko wote wa mikopo (hisa + riba + faini) unagawanywa kwa uwiano wa hisa. Katibu na Mweka hazina wakiidhinisha, mzunguko mpya unaanza na CoopLink inamlipa kila mwanachama.</p>
        <div className="field"><label htmlFor="so-c">PIN yako</label><input id="so-c" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></div>
        <Button busy={busy} disabled={pin.length < 4 || active.length > 0 || !pv?.totalShares} onClick={() => run(`/groups/${g.id}/shareouts`, { pin }, 'Mgao umeanzishwa — viongozi wengine wataidhinisha')}>Anzisha mgao</Button>
      </div>}
      {(v.shareouts as Row[]).filter((s) => s.status !== 'PENDING_APPROVAL').map((s) => (
        <div key={s.id} className="card fp-card"><strong>Mzunguko {s.cycleNo}: {({ APPROVED: 'CoopLink inalipa', PAID: 'Umelipwa wote', REJECTED: 'Ulikataliwa', CANCELLED: 'Ulighairiwa' } as Record<string, string>)[s.status] ?? s.status}</strong>
          {s.fund && <p className="fp-help">Uligawanywa {tsh(s.fund)} kwa hisa {s.totalShares} · faida {tsh(s.profit)}</p>}</div>))}
    </div>
  );
}

// =====================================================================
//  v2.18: NAMBA YA KIKUNDI, MAOMBI YA KUJIUNGA, TAARIFA (STATEMENT) NA TAARIFA ZA KINA ZA MWANACHAMA
// =====================================================================

/** Namba ya kikundi (akaunti) — inanakiliwa na kushirikiwa kwa wanaotaka kujiunga */
function AccountNo({ no, code, leader }: { no?: string; code?: string; leader: boolean }) {
  const [copied, setCopied] = useState(false);
  if (!no) return null;
  const digits = no.replace(/\s/g, '');
  const link = `${location.origin}/vikundi?kikundi=${digits}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(leader ? `Jiunge na kikundi chetu kwa namba ${no}: ${link}` : no); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* */ }
  };
  return (
    <div className="vk-acc">
      <span>Akaunti namba</span><b>{no}</b>{code && <><span>· Group ID</span><b>{code}</b></>}
      <button type="button" className="vk-link" onClick={copy}>{copied ? 'Imenakiliwa ✓' : leader ? 'Nakili kiungo cha kujiunga' : 'Nakili'}</button>
    </div>
  );
}

const LEAD_ORDER = ['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'];
/** Mtu yeyote: tafuta kikundi kwa namba yake, ona taarifa za jumla, omba kujiunga */
function FindGroup({ onBack }: { onBack: () => void }) {
  const initial = (() => { try { return new URLSearchParams(location.search).get('kikundi') ?? ''; } catch { return ''; } })();
  const [no, setNo] = useState(initial);
  const [g, setG] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [join, setJoin] = useState(false);
  const [phone, setPhone] = useState(''); const [name, setName] = useState(''); const [note, setNote] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const find = async (e?: FormEvent) => {
    e?.preventDefault(); setErr(null); setG(null); setSent(null); setJoin(false); setBusy(true);
    try { setG((await vapi<{ group: Row }>(`/public/groups/${encodeURIComponent(no.replace(/\D/g, ''))}`)).group); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  useEffect(() => { if (initial.replace(/\D/g, '').length >= 7) find(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { const r = await vapi<{ message: string }>(`/public/groups/${g!.accountNo}/join`, { method: 'POST', body: { phone, name: name || undefined, note: note || undefined } }); setSent(r.message); setJoin(false); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  const freq = g?.contributionAmount ? `${tsh(g.contributionAmount)} ${FREQ[g.contributionFrequency] ?? ''}` : null;
  return (
    <div className="fp-home">
      <form className="card fp-card fp-login" onSubmit={find}>
        <button type="button" className="vk-link" onClick={onBack}>← Rudi</button>
        <div className="vk-hero"><span>COOPLINK VIKUNDI</span><h1>Tafuta kikundi</h1>
          <p className="muted">Weka namba ya kikundi (mfano 1148001) uliyopewa na kiongozi wa kikundi.</p></div>
        <div className="field"><label htmlFor="vk-acc">Namba ya kikundi</label>
          <input id="vk-acc" className="input fp-big" inputMode="numeric" placeholder="1148001" value={no} onChange={(e) => setNo(e.target.value.replace(/[^\d]/g, '').slice(0, 10))} required /></div>
        <Alert>{!g ? err : null}</Alert>
        <Button type="submit" busy={busy && !g} disabled={no.replace(/\D/g, '').length < 7}>Tafuta</Button>
      </form>
      {g && <div className="card fp-card vk-pub">
        <header><strong>{g.name}</strong><span className="muted">{g.typeLabel}</span></header>
        <dl className="vk-dl">
          <dt>Namba ya akaunti</dt><dd><b>{g.accountNoText}</b></dd>
          <dt>Group ID</dt><dd>{g.code}</dd>
          {(g.district || g.region) && <><dt>Eneo</dt><dd>{[g.district, g.region].filter(Boolean).join(', ')}</dd></>}
          <dt>Kilianzishwa</dt><dd>{date(g.createdAt)}</dd>
          <dt>Wanachama</dt><dd><b>{g.members.total}</b> ({g.members.active} hai{g.members.pending ? `, ${g.members.pending} wanasubiri ada` : ''})</dd>
          {[...g.leaders].sort((a: Row, z: Row) => LEAD_ORDER.indexOf(a.role) - LEAD_ORDER.indexOf(z.role)).map((l: Row) => <Fragment key={l.role}><dt>{ROLES[l.role]}</dt><dd>{l.name}</dd></Fragment>)}
          <dt>Ada ya usajili</dt><dd>{tsh(g.joinFee)} (mara moja)</dd>
          {freq && <><dt>Mchango</dt><dd>{freq}</dd></>}
          {g.sharePrice && <><dt>Bei ya hisa</dt><dd>{tsh(g.sharePrice)}</dd></>}
          <dt>Hali</dt><dd>{g.status === 'ACTIVE' ? 'Hai' : 'Kimesimamishwa'}</dd>
        </dl>
        <p className="fp-help">Taarifa za fedha za kikundi zinaonekana kwa wanachama tu.</p>
        {sent && <Alert kind="ok">{sent}</Alert>}
        {!sent && g.status === 'ACTIVE' && !join && <Button onClick={() => { setJoin(true); setErr(null); }}>Omba kujiunga na kikundi hiki</Button>}
        {join && <form onSubmit={submit} className="vk-join">
          <PhoneNameFields phoneLabel="Namba yako ya simu (mobile money)" phone={phone} onPhone={setPhone} name={name} onName={(v) => setName(v)}
            lookup={(p) => vapi<LookupRes>(`/public/groups/${g.accountNo}/name?phone=${encodeURIComponent(p)}`)} autoFocus />
          <div className="field"><label htmlFor="vk-jx">Ujumbe kwa viongozi (hiari)</label>
            <input id="vk-jx" className="input" maxLength={200} placeholder="Mf. Mimi ni jirani wa Mzee Juma" value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <Alert>{err}</Alert>
          <Button type="submit" busy={busy} disabled={phone.trim().length < 9 || !name.trim()}>Tuma ombi</Button>
          <p className="fp-help">Viongozi wakikubali, utapata SMS yenye PIN ya kuingia, kisha utalipa ada ya usajili.</p>
        </form>}
      </div>}
    </div>
  );
}

/** Viongozi: maombi ya kujiunga yaliyotumwa kwa namba ya kikundi */
function JoinRequests({ rows, canDecide, onDone }: { rows: Row[]; canDecide: boolean; onDone: (m: string) => void }) {
  const [open, setOpen] = useState<{ id: string; decision: 'APPROVE' | 'REJECT' } | null>(null);
  const [pin, setPin] = useState(''); const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await vapi<{ message: string; delivery?: { pin: string | null; error?: string | null } }>(`/join-requests/${open!.id}/decide`, { method: 'POST', body: { decision: open!.decision, pin, note: note || undefined } });
      setOpen(null); setPin(''); setNote('');
      onDone(r.delivery?.pin ? `${r.message}. SMS haikutumwa — mpe PIN hii mwenyewe: ${r.delivery.pin}` : r.message);
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="card fp-card vk-reqs">
      <strong>Maombi {rows.length} ya kujiunga na kikundi</strong>
      <div className="fp-cards">{rows.map((r) => (
        <div className="card fp-item" key={r.id}>
          <header><strong>{r.name}</strong><span className="muted">{r.phone}</span></header>
          <p className="muted">{r.nameVerified ? 'Jina limethibitishwa na usajili wa simu' : 'Jina limeandikwa na muombaji (halijathibitishwa)'} · {dateTime(r.createdAt)}</p>
          {r.note && <p>“{r.note}”</p>}
          {open?.id === r.id ? <div className="vk-decide">
            <p><b>{open!.decision === 'APPROVE' ? `Kumsajili ${r.name} kuwa mwanachama` : `Kukataa ombi la ${r.name}`}</b></p>
            {open!.decision === 'REJECT' && <input className="input" placeholder="Sababu (hiari) — itatumwa kwa SMS" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}
            <input className="input fp-pin" type="password" inputMode="numeric" maxLength={6} placeholder="PIN yako" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
            <Alert>{err}</Alert>
            <div className="vk-actions"><Button size="sm" busy={busy} disabled={pin.length < 4} onClick={go}>Thibitisha</Button>
              <Button size="sm" variant="ghost" onClick={() => { setOpen(null); setErr(null); }}>Ghairi</Button></div>
          </div> : !canDecide ? <p className="vk-turn">Inasubiri Mwenyekiti akubali au akatae.</p> : <div className="vk-actions">
            <Button size="sm" onClick={() => { setOpen({ id: r.id, decision: 'APPROVE' }); setPin(''); setErr(null); }}>Kubali</Button>
            <Button size="sm" variant="secondary" onClick={() => { setOpen({ id: r.id, decision: 'REJECT' }); setPin(''); setErr(null); }}>Kataa</Button>
          </div>}
        </div>
      ))}</div>
    </div>
  );
}

const eatDay = (d = new Date()) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
function presetRange(k: string): [string, string] {
  const t = new Date(Date.now() + 3 * 3600_000);
  const y = t.getUTCFullYear(), m = t.getUTCMonth();
  const iso = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm, dd)).toISOString().slice(0, 10);
  if (k === 'last') return [iso(y, m - 1, 1), iso(y, m, 0)];
  if (k === 'q') return [iso(y, m - 2, 1), eatDay()];
  if (k === 'year') return [iso(y, 0, 1), eatDay()];
  if (k === 'all') return [iso(y - 2, m, t.getUTCDate() + 1), eatDay()];
  return [iso(y, m, 1), eatDay()];
}

/** Taarifa (statement) ya kikundi au ya mwanachama kwa tarehe maalum — inachapishwa / kuhifadhiwa kama PDF */
function Statement({ g, mine, members, memberId, onClose }: { g: Row; mine: Row; members: Row[]; memberId: string | null; onClose: () => void }) {
  const [who, setWho] = useState<string>(memberId ?? (mine.status === 'ACTIVE' ? 'GROUP' : mine.memberId));
  const [preset, setPreset] = useState('month');
  const [[from, to], setRange] = useState<[string, string]>(presetRange('month'));
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setD(null); setErr(null);
    if (!from || !to) return;
    vapi<Row>(`/groups/${g.id}/statement?from=${from}&to=${to}${who !== 'GROUP' ? `&memberId=${who}` : ''}`).then(setD).catch((e) => setErr((e as Error).message));
  }, [g.id, who, from, to]);
  useEffect(() => {
    const t = document.title;
    document.title = `Taarifa ${g.code} ${from} hadi ${to}`;
    return () => { document.title = t; };
  }, [g.code, from, to]);
  const choices = mine.leader ? members.filter((m) => m.status !== 'LEFT') : members.filter((m) => m.id === mine.memberId);
  return (
    <div className="vk-report-wrap">
      <div className="no-print vk-report-bar">
        <Button variant="ghost" onClick={onClose}>← Rudi</Button>
        <select className="input" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Taarifa ya">
          {mine.status === 'ACTIVE' && <option value="GROUP">Kikundi chote</option>}
          {choices.map((m) => <option key={m.id} value={m.id}>{m.id === mine.memberId ? `Yangu — ${m.name}` : `${m.name} (${m.memberNo})`}</option>)}
        </select>
        <select className="input" value={preset} onChange={(e) => { setPreset(e.target.value); if (e.target.value !== 'custom') setRange(presetRange(e.target.value)); }} aria-label="Kipindi">
          <option value="month">Mwezi huu</option><option value="last">Mwezi uliopita</option><option value="q">Miezi 3 iliyopita</option><option value="year">Mwaka huu</option><option value="all">Miaka 2 iliyopita</option><option value="custom">Chagua tarehe…</option>
        </select>
        {preset === 'custom' && <>
          <input className="input" type="date" value={from} max={to} onChange={(e) => setRange([e.target.value, to])} aria-label="Kuanzia" />
          <input className="input" type="date" value={to} min={from} max={eatDay()} onChange={(e) => setRange([from, e.target.value])} aria-label="Hadi" />
        </>}
        <Button onClick={() => window.print()} disabled={!d}>Pakua PDF / Chapisha</Button>
      </div>
      {err && <Alert>{err}</Alert>}
      {!d && !err && <Loading />}
      {d && <article className="vk-report">
        <header className="vk-rep-head">
          <div><LogoMark size={34} /></div>
          <div><small>COOPLINK VIKUNDI · {d.scope === 'GROUP' ? 'TAARIFA YA KIKUNDI' : 'TAARIFA YA MWANACHAMA'}</small><h1>{d.scope === 'GROUP' ? d.group.name : d.member.name}</h1>
            <p>{d.scope === 'GROUP' ? `Namba ya kikundi ${d.group.accountNo} · ${d.group.code}` : `${d.member.memberNo} · ${ROLES[d.member.role]} · ${d.group.name} (${d.group.accountNo})`}</p>
            <p>Kipindi: <b>{date(d.from)}</b> hadi <b>{date(d.to)}</b></p></div>
          <div className="vk-rep-meta">Imetolewa: {dateTime(d.generatedAt)}<br />Na: {mine.memberNo}</div>
        </header>
        {d.scope === 'GROUP' ? <>
          <section className="vk-rep-kpis">
            <div><span>Salio la mwanzo</span><strong>{tsh(d.opening)}</strong></div>
            <div><span>Mapato</span><strong>{tsh(d.totalIn)}</strong></div>
            <div><span>Matumizi</span><strong>{tsh(d.totalOut)}</strong></div>
            <div><span>Salio la mwisho</span><strong>{tsh(d.closing)}</strong></div>
          </section>
          {(d.summary as Row[]).length > 0 && <section><h2>Muhtasari kwa aina</h2>
            <table className="vk-rep-table"><thead><tr><th>Aina</th><th className="num">Idadi</th><th className="num">Mapato</th><th className="num">Matumizi</th></tr></thead>
              <tbody>{(d.summary as Row[]).map((r) => <tr key={r.type}><td>{r.label}</td><td className="num">{r.count}</td><td className="num">{Number(r.in) ? tsh(r.in) : '-'}</td><td className="num">{Number(r.out) ? tsh(r.out) : '-'}</td></tr>)}</tbody>
              <tfoot><tr><td colSpan={2}>Jumla</td><td className="num">{tsh(d.totalIn)}</td><td className="num">{tsh(d.totalOut)}</td></tr></tfoot></table></section>}
          <section><h2>Miamala ({(d.lines as Row[]).length})</h2>
            {(d.lines as Row[]).length === 0 ? <p className="muted">Hakuna miamala katika kipindi hiki.</p> :
            <table className="vk-rep-table vk-stmt"><thead><tr><th>Tarehe</th><th>Maelezo</th><th>Kumbukumbu</th><th className="num">Mapato</th><th className="num">Matumizi</th><th className="num">Salio</th></tr></thead>
              <tbody>
                <tr className="vk-open"><td>{date(d.from)}</td><td colSpan={4}>Salio la mwanzo</td><td className="num">{tsh(d.opening)}</td></tr>
                {(d.lines as Row[]).map((l, i) => <tr key={i}><td>{dateTime(l.at)}</td><td>{l.label}{l.who ? ` — ${l.who}` : ''}{l.detail ? ` (${l.detail})` : ''}</td><td>{l.ref ?? '-'}</td>
                  <td className="num">{Number(l.in) ? tsh(l.in) : ''}</td><td className="num">{Number(l.out) ? tsh(l.out) : ''}</td><td className="num">{tsh(l.balance)}</td></tr>)}
              </tbody>
              <tfoot><tr><td colSpan={3}>Salio la mwisho</td><td className="num">{tsh(d.totalIn)}</td><td className="num">{tsh(d.totalOut)}</td><td className="num">{tsh(d.closing)}</td></tr></tfoot></table>}
            {d.truncated && <p className="vk-rep-note">Miamala ni mingi — chagua kipindi kifupi kuona yote.</p>}
            <p className="vk-rep-note">Ada ya usajili ni ya CoopLink, haimo kwenye fedha za kikundi. Fedha ambazo bado hazijatolewa (zimeidhinishwa tu) hazijaingizwa.</p></section>
        </> : <>
          <section className="vk-rep-kpis">
            <div><span>Alicholipa</span><strong>{tsh(d.totalPaid)}</strong></div>
            <div><span>Alichopokea</span><strong>{tsh(d.totalReceived)}</strong></div>
            <div><span>Miamala</span><strong>{(d.lines as Row[]).length}</strong></div>
          </section>
          <section><h2>Miamala</h2>
            {(d.lines as Row[]).length === 0 ? <p className="muted">Hakuna miamala katika kipindi hiki.</p> :
            <table className="vk-rep-table vk-stmt"><thead><tr><th>Tarehe</th><th>Maelezo</th><th>Kumbukumbu</th><th className="num">Amelipa</th><th className="num">Amepokea</th></tr></thead>
              <tbody>{(d.lines as Row[]).map((l, i) => <tr key={i}><td>{dateTime(l.at)}</td><td>{l.label}{l.detail ? ` (${l.detail})` : ''}</td><td>{l.ref ?? '-'}</td>
                <td className="num">{Number(l.paid) ? tsh(l.paid) : ''}</td><td className="num">{Number(l.received) ? tsh(l.received) : ''}</td></tr>)}</tbody>
              <tfoot><tr><td colSpan={3}>Jumla</td><td className="num">{tsh(d.totalPaid)}</td><td className="num">{tsh(d.totalReceived)}</td></tr></tfoot></table>}
          </section>
        </>}
        <footer className="vk-rep-foot"><div>Sahihi ya Mwenyekiti: ______________________</div><div>Sahihi ya Mweka hazina: ______________________</div>
          <small>Taarifa hii imetolewa na mfumo wa CoopLink. Inatokana na malipo yaliyothibitishwa kwa simu na matumizi yaliyotolewa.</small></footer>
      </article>}
    </div>
  );
}

const PAY_ST: Record<string, string> = { ACTIVE: 'Hai', PENDING_FEE: 'Hajalipa ada ya usajili', LEFT: 'Ameondoka' };
/** Taarifa za kina za mwanachama mmoja */
function MemberDetail({ gid, id, vicoba, chair, onRemoved, onClose, onStatement }: { gid: string; id: string; vicoba: boolean; chair: boolean; onRemoved: (m: string) => void; onClose: () => void; onStatement: (id: string) => void }) {
  const [rm, setRm] = useState(false); const [pin, setPin] = useState(''); const [note, setNote] = useState('');
  const [rmBusy, setRmBusy] = useState(false); const [rmErr, setRmErr] = useState<string | null>(null);
  const [d, setD] = useState<Row | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { vapi<Row>(`/groups/${gid}/members/${id}`).then(setD).catch((e) => setErr((e as Error).message)); }, [gid, id]);
  if (err) return <div className="card fp-card"><Alert>{err}</Alert><Button variant="secondary" onClick={onClose}>← Rudi</Button></div>;
  if (!d) return <Loading />;
  const m = d.member, k = d.totals.kinds as Record<string, Row>;
  const months = d.months as Row[];
  const maxM = Math.max(1, ...months.map((x) => Number(x.total)));
  const unpaid = (d.fines as Row[]).filter((f) => f.status === 'UNPAID');
  return (
    <div className="fp-home">
      <section className="fp-hello">
        <div><button type="button" className="vk-link" onClick={onClose}>← Wanachama</button></div>
        <small>{m.memberNo} · {ROLES[m.role]}</small>
        <h1>{m.name}</h1>
        <p className="muted">{m.phone} · {PAY_ST[m.status] ?? m.status}</p>
      </section>
      <div className="card fp-card">
        <dl className="vk-dl">
          <dt>Alisajiliwa</dt><dd>{date(m.registeredAt)}{m.addedBy ? ` na ${m.addedBy}` : ''}</dd>
          <dt>Alilipa ada / kuanza</dt><dd>{m.joinedAt ? date(m.joinedAt) : '—'}</dd>
          {m.leftAt && <><dt>Aliondoka</dt><dd>{date(m.leftAt)}</dd></>}
          <dt>Fedha zake kwa kikundi</dt><dd><b>{tsh(d.totals.groupMoney)}</b></dd>
        </dl>
      </div>
      <div className="vk-mem-kpis">
        {Object.entries(k).map(([kind, x]) => <div key={kind}><span>{x.label}</span><strong>{tsh(x.total)}</strong><small>mara {x.count}{x.last ? ` · ${date(x.last)}` : ''}</small></div>)}
        {Object.keys(k).length === 0 && <div><span>Malipo</span><strong>Bado</strong></div>}
      </div>
      {months.length > 0 && <div className="card fp-card"><strong>{vicoba ? 'Hisa' : 'Michango'} kwa mwezi (miezi 12)</strong>
        <div className="fp-list">{months.map((x) => <div className="fp-led" key={x.month}><div><span>{monthName(x.month)}</span><i className="vk-bar"><b style={{ width: `${(Number(x.total) / maxM) * 100}%` }} /></i></div><div className="fp-led-r"><strong>{tsh(x.total)}</strong></div></div>)}</div></div>}
      {(d.fines as Row[]).length > 0 && <div className="card fp-card"><strong>Faini{unpaid.length ? ` · ${unpaid.length} hazijalipwa` : ''}</strong>
        <div className="fp-list">{(d.fines as Row[]).map((f) => <div className="fp-led" key={f.period}><div><span>{monthName(f.period)}</span><small>{f.reason ?? ''}</small></div>
          <div className="fp-led-r"><strong>{tsh(f.amount)}</strong><small>{f.status === 'PAID' ? `imelipwa ${f.paidAt ? date(f.paidAt) : ''}` : f.status === 'WAIVED' ? 'imefutwa' : 'haijalipwa'}</small></div></div>)}</div></div>}
      {(d.loans as Row[]).length > 0 && <div className="card fp-card"><strong>Mikopo</strong>
        <div className="fp-list">{(d.loans as Row[]).map((l) => <div className="fp-led" key={l.loanNo}><div><span>{l.loanNo} · {LOAN_ST[l.status] ?? l.status}</span><small>{l.disbursedAt ? `ilitolewa ${date(l.disbursedAt)}` : ''}{l.dueDate ? ` · mwisho ${date(l.dueDate)}` : ''}</small></div>
          <div className="fp-led-r"><strong>{tsh(l.principal)}</strong><small>deni {tsh(l.outstanding)}</small></div></div>)}</div></div>}
      {(d.shareouts as Row[]).length > 0 && <div className="card fp-card"><strong>Mgao</strong>
        <div className="fp-list">{(d.shareouts as Row[]).map((s) => <div className="fp-led" key={s.cycleNo}><div><span>Mzunguko {s.cycleNo}</span><small>hisa {s.shares}{s.paidAt ? ` · ilitolewa ${date(s.paidAt)}` : ''}</small></div>
          <div className="fp-led-r"><strong>{tsh(s.payout)}</strong></div></div>)}</div></div>}
      <div className="card fp-card"><strong>Malipo ya karibuni</strong>
        {(d.payments as Row[]).length === 0 ? <p className="muted">Bado hakuna malipo.</p> :
        <div className="fp-list">{(d.payments as Row[]).slice(0, 30).map((p, i) => <div className="fp-led" key={i}><div><span>{p.label}{p.shares ? ` (hisa ${p.shares})` : ''}</span><small>{dateTime(p.at)}{p.receiptNo ? ` · ${p.receiptNo}` : ''}{p.payer ? ` · amelipiwa na ${p.payer}` : ''}</small></div>
          <div className="fp-led-r"><strong>{tsh(p.amount)}</strong></div></div>)}</div>}
      </div>
      <div className="vk-actions"><Button onClick={() => onStatement(m.id)}>Taarifa (statement) ya {m.name.split(' ')[0]}</Button></div>
      {chair && m.role === 'MWANACHAMA' && m.status !== 'LEFT' && <div className="card fp-card vk-remove">
        {!rm ? <Button variant="ghost" onClick={() => { setRm(true); setRmErr(null); }}>Ondoa mjumbe huyu (hajalipa ada)</Button> : <>
          <strong>Kumwondoa {m.name}</strong>
          <p className="muted">Sababu: {m.status === 'PENDING_FEE' ? 'hajalipa ada ya usajili' : 'hajalipa ada ya mwezi (au ana faini ambazo hazijalipwa)'}. Mfumo unahakiki deni kwanza; kama amelipa kila kitu, hataondolewa. Michango yake inabaki kwenye kumbukumbu, naye anajulishwa kwa SMS.</p>
          <input className="input" placeholder="Maelezo (hiari)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          <input className="input fp-pin" type="password" inputMode="numeric" maxLength={6} placeholder="PIN yako" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
          <Alert>{rmErr}</Alert>
          <div className="vk-actions">
            <Button busy={rmBusy} disabled={pin.length < 4} onClick={async () => {
              setRmBusy(true); setRmErr(null);
              try { const r = await vapi<{ message: string }>(`/groups/${gid}/members/${m.id}/leave`, { method: 'POST', body: { reason: m.status === 'PENDING_FEE' ? 'JOIN_FEE' : 'MONTHLY', note: note || undefined, pin } }); onRemoved(r.message); }
              catch (x) { setRmErr((x as Error).message); } finally { setRmBusy(false); }
            }}>Thibitisha kuondoa</Button>
            <Button variant="ghost" onClick={() => setRm(false)}>Ghairi</Button>
          </div>
        </>}
      </div>}
    </div>
  );
}

// =====================================================================
//  v2.20: OMBA MSAADA KWA COOPLINK (viongozi pekee)
// =====================================================================
const HELP_CATS: [string, string][] = [['CHANGE_PHONE', 'Kubadilisha namba ya simu ya mjumbe'], ['CHANGE_LEADER', 'Kubadilisha kiongozi'], ['PIN', 'Tatizo la PIN / kuingia'],
  ['PAYMENT', 'Tatizo la malipo'], ['SMS', 'SMS hazifiki'], ['MEMBER', 'Tatizo la mjumbe'], ['OTHER', 'Mengineyo']];
const HELP_ST: Record<string, string> = { OPEN: 'Limepokelewa', IN_PROGRESS: 'Linashughulikiwa', RESOLVED: 'Limetatuliwa', REJECTED: 'Halikukubaliwa' };
function HelpPortal({ g, members, onClose }: { g: Row; members: Row[]; onClose: () => void }) {
  const [list, setList] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [form, setForm] = useState(false);
  const [f, setF] = useState({ category: 'CHANGE_PHONE', targetMemberId: '', newPhone: '', details: '', pin: '' });
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Record<string, string>>({});
  const load = useCallback(() => { vapi<{ requests: Row[] }>(`/groups/${g.id}/help`).then((r) => setList(r.requests)).catch((e) => setErr((e as Error).message)); }, [g.id]);
  useEffect(load, [load]);
  const needTarget = ['CHANGE_PHONE', 'PIN', 'MEMBER'].includes(f.category);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try {
      const r = await vapi<{ message: string }>(`/groups/${g.id}/help`, { method: 'POST', body: { category: f.category, details: f.details, pin: f.pin,
        targetMemberId: f.targetMemberId || undefined, newPhone: f.category === 'CHANGE_PHONE' ? f.newPhone : undefined } });
      setOk(r.message); setForm(false); setF({ category: 'CHANGE_PHONE', targetMemberId: '', newPhone: '', details: '', pin: '' }); setNewName(''); load();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="fp-home">
      <section className="fp-hello"><div><button type="button" className="vk-link" onClick={onClose}>← {g.name}</button></div>
        <h1>Msaada wa CoopLink</h1><p className="muted">Changamoto yoyote ya kikundi: kubadilisha namba ya mjumbe aliyepoteza simu, kiongozi, PIN, malipo au SMS. Timu ya CoopLink inapokea na kukujibu hapa; utajulishwa kwa SMS.</p></section>
      <Alert kind="ok">{ok}</Alert>
      {!form ? <Button onClick={() => { setForm(true); setErr(null); setOk(null); }}>+ Omba msaada</Button> : (
        <form className="card fp-card fp-login" onSubmit={submit}>
          <div className="field"><label htmlFor="vh-c">Changamoto</label>
            <select id="vh-c" className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{HELP_CATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          {needTarget && <div className="field"><label htmlFor="vh-m">Mjumbe anayehusika</label>
            <select id="vh-m" className="input" value={f.targetMemberId} onChange={(e) => setF({ ...f, targetMemberId: e.target.value })} required={f.category === 'CHANGE_PHONE'}>
              <option value="">— Chagua —</option>{members.filter((m) => m.status !== 'LEFT').map((m) => <option key={m.id} value={m.id}>{m.name} ({m.memberNo}) · {m.phone}</option>)}</select></div>}
          {f.category === 'CHANGE_PHONE' && <PhoneNameFields phoneLabel="Namba mpya ya simu" phone={f.newPhone} onPhone={(v) => setF({ ...f, newPhone: v })} name={newName} onName={(v) => setNewName(v)} lookup={vkLookup} />}
          <div className="field"><label htmlFor="vh-d">Maelezo</label>
            <textarea id="vh-d" className="input" rows={3} maxLength={1000} placeholder={f.category === 'CHANGE_PHONE' ? 'Mf. amepoteza simu yake, sasa anatumia namba hii mpya' : 'Eleza changamoto kwa ufupi'} value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} required /></div>
          <div className="field"><label htmlFor="vh-p">PIN yako</label>
            <input id="vh-p" className="input fp-pin" type="password" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '') })} required /></div>
          <Alert>{err}</Alert>
          <Button type="submit" busy={busy} disabled={f.details.trim().length < 10 || f.pin.length < 4 || (f.category === 'CHANGE_PHONE' && (!f.targetMemberId || f.newPhone.trim().length < 9))}>Tuma kwa CoopLink</Button>
          <Button type="button" variant="ghost" onClick={() => setForm(false)}>Ghairi</Button>
        </form>)}
      {!list ? <Loading /> : list.length === 0 ? <div className="card fp-card fp-empty">Bado hamjaomba msaada.</div> :
        <div className="fp-cards">{list.map((r) => (
          <div className="card fp-item" key={r.id}>
            <header><strong>#{r.requestNo} · {HELP_CATS.find((c) => c[0] === r.category)?.[1] ?? r.category}</strong><span className={`vk-hst s-${r.status}`}>{HELP_ST[r.status] ?? r.status}</span></header>
            {r.category === 'CHANGE_PHONE' && <p className="muted">{r.targetName} → {r.newPhone}{r.newPhoneName ? ` (${r.newPhoneName})` : ''}</p>}
            <div className="vk-thread">{(r.messages as Row[]).map((m, i) => (
              <div key={i} className={`vk-msg ${m.from === 'COOPLINK' ? 'them' : 'me'}`}><small>{m.from === 'COOPLINK' ? `CoopLink · ${m.name}` : m.name} · {dateTime(m.at)}</small><p>{m.text}</p></div>))}</div>
            <div className="vk-reply"><input className="input" placeholder="Andika jibu / maelezo zaidi" value={reply[r.id] ?? ''} onChange={(e) => setReply({ ...reply, [r.id]: e.target.value })} />
              <Button size="sm" disabled={(reply[r.id] ?? '').trim().length < 2} onClick={async () => {
                try { await vapi(`/help/${r.id}/reply`, { method: 'POST', body: { text: reply[r.id] } }); setReply({ ...reply, [r.id]: '' }); load(); } catch (x) { setErr((x as Error).message); }
              }}>Tuma</Button></div>
          </div>))}</div>}
    </div>
  );
}
