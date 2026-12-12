// =====================================================================
//  COOPLINK VIKUNDI — VICOBA TWIGA (v2.15)
//  Kikundi cha aina VICOBA kinatumia HISA badala ya michango ya kawaida:
//   1. Kila wiki mwanachama ananunua hisa 1 hadi N (kikomo cha kikundi, chaguo-msingi 5) kwa bei ya hisa ya kikundi.
//   2. Mfuko wa jamii: mchango mdogo wa kila wiki kwa dharura za wanachama (msaada unatoka hapa, kwa idhini ya viongozi 3).
//   3. Mikopo: hadi mara 3 (au kikomo cha kikundi) ya akiba ya hisa za mwanachama katika mzunguko huu; riba ya kawaida kwa mwezi.
//      Viongozi wote (isipokuwa mkopaji) wanaidhinisha kwa PIN; CoopLink inatuma fedha na kurekodi kumbukumbu halisi;
//      mwanachama anarejesha kwa simu.
//   4. Mgao (mwisho wa mzunguko): mikopo yote ikishalipwa, Mwenyekiti anaanzisha, viongozi wengine 2 wanaidhinisha.
//      Mfuko wa mikopo wote (hisa + riba + faini) unagawanywa kwa uwiano wa hisa. CoopLink inalipa kila mwanachama.
//      Mzunguko mpya unaanza mara mgao ukiidhinishwa.
//   Fedha za VICOBA ni za kikundi — hazichanganywi na mapato ya CoopLink (ada ya usajili tu ndiyo ya CoopLink).
// =====================================================================
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema, type DbOrTx } from '../db';
import { D, fmt2 } from './money';
import { badRequest, conflict, forbidden, notFound } from './errors';
import { assertNoLivePayout, leadersOf, local, smsVk, tsh, vkNext, vkText } from './vikundi';

const G = schema.vikundiGroups;
const M = schema.vikundiMembers;
const VP = schema.vikundiPayments;
const LN = schema.vikundiLoans;
const SO = schema.vikundiShareouts;
type Group = typeof G.$inferSelect;
type Member = typeof M.$inferSelect;
type Loan = typeof LN.$inferSelect;

export const isVicoba = (g: { type: string }) => g.type === 'VICOBA';
export const LOAN_ACTIVE = ['PENDING_APPROVAL', 'APPROVED', 'DISBURSED'] as const;
const OPEN = ['SENDING', 'PENDING'];
const HOUR = 3600_000;
const pos = (v: string | number) => (D(v).lt(0) ? '0.00' : fmt2(v));

/** Mwanzo wa wiki (Jumatatu saa 6 usiku, saa za Afrika Mashariki) */
export function weekStart(d = new Date()) {
  const e = new Date(d.getTime() + 3 * HOUR);
  const back = (e.getUTCDay() + 6) % 7;
  e.setUTCHours(0, 0, 0, 0);
  e.setUTCDate(e.getUTCDate() - back);
  return new Date(e.getTime() - 3 * HOUR);
}

/**
 * Mifuko ya VICOBA.
 *  - Mfuko wa mikopo = hisa zote + marejesho ya mikopo + faini − mikopo iliyotolewa − mgao ulioidhinishwa
 *  - Mfuko wa jamii  = michango ya mfuko wa jamii − msaada uliotolewa
 */
export async function vicobaFunds(tx: DbOrTx, g: Pick<Group, 'id' | 'cycleNo' | 'sharePrice'>) {
  const [r] = (await tx.execute<{ sharesAll: string; cycleShares: number; cycleValue: string; social: string; repaid: string; fines: string;
    disbursed: string; committed: string; shareout: string; outstanding: string; expensesPaid: string; reserved: string; shareholders: number; loanFees: string; socialFees: string }>(sql`
    select
      coalesce((select sum(amount) from vikundi_payments where group_id = ${g.id} and kind = 'SHARES' and status = 'SUCCEEDED'), 0)::text as "sharesAll",
      coalesce((select sum(shares) from vikundi_payments where group_id = ${g.id} and kind = 'SHARES' and status = 'SUCCEEDED' and cycle_no = ${g.cycleNo}), 0)::int as "cycleShares",
      coalesce((select sum(amount) from vikundi_payments where group_id = ${g.id} and kind = 'SHARES' and status = 'SUCCEEDED' and cycle_no = ${g.cycleNo}), 0)::text as "cycleValue",
      (select count(distinct member_id) from vikundi_payments where group_id = ${g.id} and kind = 'SHARES' and status = 'SUCCEEDED' and cycle_no = ${g.cycleNo})::int as shareholders,
      coalesce((select sum(amount) from vikundi_payments where group_id = ${g.id} and kind = 'SOCIAL' and status = 'SUCCEEDED'), 0)::text as social,
      coalesce((select sum(amount) from vikundi_payments where group_id = ${g.id} and kind = 'LOAN_REPAY' and status = 'SUCCEEDED'), 0)::text as repaid,
      coalesce((select sum(amount) from vikundi_payments where group_id = ${g.id} and kind = 'FINE' and status = 'SUCCEEDED'), 0)::text as fines,
      coalesce((select sum(principal) from vikundi_loans where group_id = ${g.id} and status in ('DISBURSED', 'REPAID')), 0)::text as disbursed,
      coalesce((select sum(principal) from vikundi_loans where group_id = ${g.id} and status = 'APPROVED'), 0)::text as committed,
      coalesce((select sum(total_due - paid) from vikundi_loans where group_id = ${g.id} and status = 'DISBURSED'), 0)::text as outstanding,
      coalesce((select sum(fund) from vikundi_shareouts where group_id = ${g.id} and status in ('APPROVED', 'PAID')), 0)::text as shareout,
      coalesce((select sum(amount) from vikundi_expenses where group_id = ${g.id} and status = 'PAID'), 0)::text as "expensesPaid",
      coalesce((select sum(amount) from vikundi_expenses where group_id = ${g.id} and status = 'APPROVED'), 0)::text as reserved,
      coalesce((select sum(fee) from vikundi_payouts where group_id = ${g.id} and status = 'SUCCEEDED' and fee_from = 'GROUP' and purpose = 'LOAN'), 0)::text as "loanFees",
      coalesce((select sum(fee) from vikundi_payouts where group_id = ${g.id} and status = 'SUCCEEDED' and fee_from = 'GROUP' and purpose <> 'LOAN'), 0)::text as "socialFees"`)).rows;
  // makato ya kutuma: ya mikopo yanabebwa na mfuko wa mikopo; ya msaada na mgao yanabebwa na mfuko wa jamii
  const loanFund = D(r.sharesAll).plus(r.repaid).plus(r.fines).minus(r.disbursed).minus(r.shareout).minus(r.loanFees);
  const socialFund = D(r.social).minus(r.expensesPaid).minus(r.socialFees);
  return {
    cycleNo: g.cycleNo, sharePrice: g.sharePrice ? fmt2(g.sharePrice) : null,
    cycleShares: r.cycleShares, cycleValue: fmt2(r.cycleValue), shareholders: r.shareholders,
    loanFund: fmt2(loanFund), loanAvailable: fmt2(loanFund.minus(r.committed)), loansOut: fmt2(r.outstanding),
    socialFund: fmt2(socialFund), socialAvailable: fmt2(socialFund.minus(r.reserved)), social: fmt2(r.social),
    repaid: fmt2(r.repaid), fines: fmt2(r.fines), expensesPaid: fmt2(r.expensesPaid), reserved: fmt2(r.reserved), fees: fmt2(D(r.loanFees).plus(r.socialFees)),
  };
}

/** Hisa za mwanachama: mzunguko huu, wiki hii, na mkopo wake */
export async function memberShares(tx: DbOrTx, g: Pick<Group, 'id' | 'cycleNo' | 'maxSharesWeek' | 'loanMultiplier'>, memberId: string) {
  const [r] = (await tx.execute<{ shares: number; value: string; week: number }>(sql`
    select coalesce(sum(shares) filter (where status = 'SUCCEEDED' and cycle_no = ${g.cycleNo}), 0)::int as shares,
      coalesce(sum(amount) filter (where status = 'SUCCEEDED' and cycle_no = ${g.cycleNo}), 0)::text as value,
      coalesce(sum(shares) filter (where created_at >= ${weekStart()} and (status = 'SUCCEEDED' or (status in ('SENDING','PENDING') and abandoned_at is null and created_at > now() - interval '10 minutes'))), 0)::int as week
    from vikundi_payments where member_id = ${memberId} and kind = 'SHARES'`)).rows;
  const loan = (await tx.select().from(LN).where(and(eq(LN.memberId, memberId), inArray(LN.status, [...LOAN_ACTIVE]))).limit(1))[0] ?? null;
  return {
    shares: r.shares, value: fmt2(r.value), week: r.week, weekLeft: Math.max(0, g.maxSharesWeek - r.week),
    maxLoan: fmt2(D(r.value).mul(g.loanMultiplier)), loan: loan ? loanView(loan) : null,
  };
}

export function loanView(l: Loan) {
  return { id: l.id, loanNo: l.loanNo, memberId: l.memberId, principal: fmt2(l.principal), interestPct: fmt2(l.interestPct), months: l.months, interest: fmt2(l.interest),
    totalDue: fmt2(l.totalDue), paid: fmt2(l.paid), outstanding: fmt2(D(l.totalDue).minus(l.paid)), status: l.status, reason: l.reason, payoutPhone: local(l.payoutPhone),
    decisions: l.decisions, createdAt: l.createdAt, approvedAt: l.approvedAt, disbursedAt: l.disbursedAt, disbursedRef: l.disbursedRef, dueDate: l.dueDate, repaidAt: l.repaidAt, cycleNo: l.cycleNo };
}

// ------------------------------ MALIPO (hisa, mfuko wa jamii, marejesho) ------------------------------
/** Kiasi cha malipo ya VICOBA kabla ya kutuma ombi kwa mtoa huduma (inakataa yasiyoruhusiwa) */
export async function vicobaPaymentAmount(o: { kind: 'SHARES' | 'SOCIAL' | 'LOAN_REPAY'; shares?: number; amount?: string; loanId?: string }, m: Member, g: Group) {
  if (!isVicoba(g)) throw badRequest('Malipo haya ni ya vikundi vya VICOBA tu');
  if (m.status !== 'ACTIVE') throw badRequest(m.status === 'PENDING_FEE' ? `Ada ya usajili (${tsh(g.joinFee)}) ilipwe kwanza` : 'Uanachama huu haupo hai');
  if (o.kind === 'SHARES') {
    if (!g.sharePrice) throw badRequest('Bei ya hisa ya kikundi bado haijawekwa');
    const n = Number(o.shares ?? 0);
    if (!Number.isInteger(n) || n < 1 || n > g.maxSharesWeek) throw badRequest(`Nunua hisa 1 hadi ${g.maxSharesWeek} kwa wiki`);
    const s = await memberShares(db, g, m.id);
    if (n > s.weekLeft) throw badRequest(s.weekLeft ? `Wiki hii unaweza kununua hisa ${s.weekLeft} tu (kikomo ni ${g.maxSharesWeek} kwa wiki)` : `Umeshanunua hisa ${g.maxSharesWeek} wiki hii. Subiri wiki ijayo.`);
    return { amount: fmt2(D(g.sharePrice).mul(n)), shares: n, loanId: null };
  }
  if (o.kind === 'SOCIAL') {
    const a = g.socialFundAmount ? D(g.socialFundAmount) : D(o.amount ?? 0);
    if (!a.isFinite() || a.lt(500) || a.gt(1_000_000) || !a.isInteger()) throw badRequest('Mchango wa mfuko wa jamii uwe shilingi kamili kuanzia TSh 500');
    return { amount: fmt2(a), shares: null, loanId: null };
  }
  const l = o.loanId ? await db.query.vikundiLoans.findFirst({ where: and(eq(LN.id, o.loanId), eq(LN.memberId, m.id)) }) : null;
  if (!l) throw notFound('Mkopo');
  if (l.status !== 'DISBURSED') throw conflict(l.status === 'REPAID' ? 'Mkopo huu umeshalipwa wote' : 'Mkopo huu bado haujatolewa');
  const left = D(l.totalDue).minus(l.paid);
  const a = D(o.amount ?? left);
  if (!a.isFinite() || !a.isInteger() || a.lte(0) || a.gt(left)) throw badRequest(`Kiasi kiwe shilingi kamili hadi deni lililobaki (${tsh(fmt2(left))})`);
  if (a.lt(500) && !a.eq(left)) throw badRequest('Rejesho lisipungue TSh 500 (isipokuwa deni lililobaki ni dogo zaidi)');
  return { amount: fmt2(a), shares: null, loanId: l.id };
}

/** Malipo ya VICOBA yamethibitishwa: hisa zinaingia mzunguko wa sasa, mkopo unapunguzwa; risiti kwa SMS */
export async function onVicobaPaid(tx: DbOrTx, p: typeof VP.$inferSelect, m: Member, g: Group, person: { name: string; phone: string }, amount: string, receiptNo: string, by: string) {
  const first = person.name.split(' ')[0];
  if (p.kind === 'SHARES') {
    // hisa zinahesabiwa kwenye mzunguko uliopo wakati malipo yanathibitishwa (si wakati ombi lilitumwa)
    await tx.update(VP).set({ cycleNo: g.cycleNo }).where(eq(VP.id, p.id));
    const s = await memberShares(tx, g, m.id);
    await smsVk(tx, 'VIKUNDI_RECEIPT', person.phone, vkText(g.name, `${first}, hisa ${p.shares} (${tsh(amount)}) zimenunuliwa${by}, risiti ${receiptNo}. Hisa zako mzunguko huu: ${s.shares} (${tsh(s.value)}).`), p.id);
  } else if (p.kind === 'SOCIAL') {
    const f = await vicobaFunds(tx, g);
    await smsVk(tx, 'VIKUNDI_RECEIPT', person.phone, vkText(g.name, `${first}, mchango wa mfuko wa jamii ${tsh(amount)} umepokelewa${by}, risiti ${receiptNo}. Mfuko wa jamii: ${tsh(f.socialFund)}.`), p.id);
  } else if (p.kind === 'LOAN_REPAY' && p.loanId) {
    const [l] = await tx.update(LN).set({ paid: sql`${LN.paid} + ${amount}` }).where(eq(LN.id, p.loanId)).returning();
    const left = D(l.totalDue).minus(l.paid);
    if (left.lte(0) && l.status === 'DISBURSED') await tx.update(LN).set({ status: 'REPAID', repaidAt: new Date() }).where(eq(LN.id, l.id));
    await smsVk(tx, 'VIKUNDI_RECEIPT', person.phone, vkText(g.name, left.lte(0)
      ? `${first}, umerejesha ${tsh(amount)}${by}, risiti ${receiptNo}. Mkopo ${l.loanNo} umekamilika. Asante!`
      : `${first}, umerejesha ${tsh(amount)}${by} mkopo ${l.loanNo}, risiti ${receiptNo}. Deni lililobaki ${tsh(fmt2(left))}.`), p.id);
  }
}

// ------------------------------ MIKOPO ------------------------------
/** Viongozi wanaotakiwa kuidhinisha mkopo: wote watatu isipokuwa mkopaji mwenyewe */
async function loanApprovers(tx: DbOrTx, groupId: string, borrowerId: string) {
  return (await leadersOf(tx, groupId)).filter((l) => l.id !== borrowerId);
}

export async function requestLoan(m: Member, g: Group, b: { amount: number; months: number; reason: string; payoutPhone: string }) {
  if (!isVicoba(g)) throw badRequest('Mikopo ni ya vikundi vya VICOBA tu');
  if (g.status !== 'ACTIVE') throw badRequest('Kikundi kimesimamishwa');
  if (m.status !== 'ACTIVE') throw badRequest('Uanachama wako haupo hai');
  if (!g.loanInterestPct) throw badRequest('Riba ya mikopo ya kikundi bado haijawekwa');
  if (!Number.isInteger(b.months) || b.months < 1 || b.months > g.loanMaxMonths) throw badRequest(`Muda wa mkopo uwe mwezi 1 hadi ${g.loanMaxMonths}`);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_groups where id = ${g.id} for update`);
    const active = await tx.select({ id: LN.id }).from(LN).where(and(eq(LN.memberId, m.id), inArray(LN.status, [...LOAN_ACTIVE]))).limit(1);
    if (active.length) throw conflict('Una mkopo ambao bado haujakamilika. Maliza kwanza kabla ya kuomba mwingine.');
    const pendingSo = await tx.select({ id: SO.id }).from(SO).where(and(eq(SO.groupId, g.id), eq(SO.status, 'PENDING_APPROVAL'))).limit(1);
    if (pendingSo.length) throw conflict('Mgao wa mzunguko unasubiri idhini — mikopo mipya inasimama kwa sasa');
    const s = await memberShares(tx, g, m.id);
    const amt = D(b.amount);
    if (!amt.isInteger() || amt.lt(1000)) throw badRequest('Kiasi cha mkopo kiwe shilingi kamili kuanzia TSh 1,000');
    if (amt.gt(s.maxLoan)) throw badRequest(`Unaweza kukopa hadi ${tsh(s.maxLoan)} (mara ${g.loanMultiplier} ya akiba yako ya hisa ${tsh(s.value)})`);
    const f = await vicobaFunds(tx, g);
    if (amt.gt(f.loanAvailable)) throw badRequest(`Mfuko wa mikopo una ${tsh(pos(f.loanAvailable))} tu kwa sasa`);
    const approvers = await loanApprovers(tx, g.id, m.id);
    if (approvers.length < 2) throw badRequest('Kikundi kinahitaji viongozi hai wa kuidhinisha mkopo');
    const interest = amt.mul(g.loanInterestPct!).mul(b.months).div(100).toDecimalPlaces(0);
    const loanNo = `VKL-${String(await vkNext(tx, 'LOAN')).padStart(6, '0')}`;
    const [l] = await tx.insert(LN).values({ groupId: g.id, memberId: m.id, loanNo, cycleNo: g.cycleNo, principal: fmt2(amt), interestPct: fmt2(g.loanInterestPct!),
      months: b.months, interest: fmt2(interest), totalDue: fmt2(amt.plus(interest)), reason: b.reason, payoutPhone: b.payoutPhone }).returning();
    const who = (await tx.execute<{ name: string }>(sql`select p.name from vikundi_people p where p.id = ${m.personId}`)).rows[0].name;
    await smsVk(tx, 'VIKUNDI_LOAN', approvers.map((a) => a.phone), vkText(g.name, `${who} ameomba mkopo ${tsh(fmt2(amt))} kwa miezi ${b.months} (${loanNo}). Idhinisha au kataa: cooplink.site/vikundi`), l.id);
    return l;
  });
}

export async function decideLoan(leader: Member, leaderName: string, loanId: string, decision: 'APPROVE' | 'REJECT', note?: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_loans where id = ${loanId} for update`);
    const l = await tx.query.vikundiLoans.findFirst({ where: eq(LN.id, loanId) });
    if (!l || l.groupId !== leader.groupId) throw notFound('Mkopo');
    if (!['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'].includes(leader.role) || leader.status !== 'ACTIVE') throw forbidden('Viongozi tu wanaidhinisha mikopo');
    if (l.memberId === leader.id) throw forbidden('Huwezi kuidhinisha mkopo wako mwenyewe');
    if (l.status !== 'PENDING_APPROVAL') throw conflict('Mkopo huu si wa kusubiri idhini tena');
    const decisions = (l.decisions as { memberId: string; decision: string }[]) ?? [];
    if (decisions.some((d) => d.memberId === leader.id)) throw conflict('Tayari umetoa uamuzi wako');
    const next = [...decisions, { memberId: leader.id, name: leaderName, role: leader.role, decision, note: note ?? null, at: new Date().toISOString() }];
    const g = (await tx.query.vikundiGroups.findFirst({ where: eq(G.id, l.groupId) }))!;
    const approvers = await loanApprovers(tx, g.id, l.memberId);
    const borrower = (await tx.execute<{ name: string; phone: string }>(sql`select p.name, p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id where m.id = ${l.memberId}`)).rows[0];
    let status = l.status;
    if (decision === 'REJECT') status = 'REJECTED';
    else if (approvers.every((a) => next.some((d) => d.memberId === a.id && d.decision === 'APPROVE'))) {
      const f = await vicobaFunds(tx, g);
      if (D(l.principal).gt(f.loanAvailable)) throw conflict(`Mfuko wa mikopo una ${tsh(pos(f.loanAvailable))} tu — mkopo hauwezi kuidhinishwa sasa`);
      status = 'APPROVED';
    }
    const [u] = await tx.update(LN).set({ decisions: next, status, approvedAt: status === 'APPROVED' ? new Date() : null }).where(eq(LN.id, l.id)).returning();
    if (status === 'APPROVED') {
      await smsVk(tx, 'VIKUNDI_LOAN', [borrower.phone, ...approvers.map((a) => a.phone)], vkText(g.name, `Mkopo ${l.loanNo} wa ${borrower.name} ${tsh(l.principal)} umeidhinishwa na viongozi. CoopLink itatuma fedha kwa ${local(l.payoutPhone)}.`), l.id);
    } else if (status === 'REJECTED') {
      await smsVk(tx, 'VIKUNDI_LOAN', borrower.phone, vkText(g.name, `${borrower.name.split(' ')[0]}, ombi lako la mkopo ${l.loanNo} (${tsh(l.principal)}) limekataliwa na ${leaderName.split(' ')[0]}.`), l.id);
    }
    return u;
  });
}

/** CoopLink imetuma mkopo (kumbukumbu halisi ya muamala inahitajika) */
export async function markLoanDisbursed(loanId: string, o: { method: string; reference: string; userId: string | null; viaPayoutId?: string }, outer?: DbOrTx) {
  const run = async (tx: DbOrTx) => {
    await tx.execute(sql`select 1 from vikundi_loans where id = ${loanId} for update`);
    const l = await tx.query.vikundiLoans.findFirst({ where: eq(LN.id, loanId) });
    if (!l) throw notFound('Mkopo');
    if (l.status !== 'APPROVED') throw conflict(l.status === 'DISBURSED' ? 'Mkopo huu umeshatumwa' : 'Mkopo huu haujaidhinishwa na viongozi');
    if (!o.viaPayoutId) await assertNoLivePayout(tx, 'LOAN', l.id);
    const g = (await tx.query.vikundiGroups.findFirst({ where: eq(G.id, l.groupId) }))!;
    const now = new Date();
    const due = new Date(now); due.setUTCMonth(due.getUTCMonth() + l.months);
    const [u] = await tx.update(LN).set({ status: 'DISBURSED', disbursedAt: now, disbursedRef: o.reference, disbursedMethod: o.method, disbursedByUserId: o.userId, dueDate: due }).where(eq(LN.id, l.id)).returning();
    const b = (await tx.execute<{ name: string; phone: string }>(sql`select p.name, p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id where m.id = ${l.memberId}`)).rows[0];
    const d = `${due.getUTCDate()}/${due.getUTCMonth() + 1}/${due.getUTCFullYear()}`;
    await smsVk(tx, 'VIKUNDI_LOAN', b.phone, vkText(g.name, `${b.name.split(' ')[0]}, mkopo ${l.loanNo} ${tsh(l.principal)} umetumwa, kumb. ${o.reference}. Rejesha ${tsh(l.totalDue)} kufikia ${d}.`), l.id);
    return { loan: u, group: g };
  };
  return outer ? run(outer) : db.transaction(run);
}

// ------------------------------ MGAO WA MZUNGUKO ------------------------------
/** Hesabu ya mgao: mfuko wa mikopo wote unagawanywa kwa uwiano wa hisa za mzunguko huu (shilingi kamili; kinachobaki kinabaki kikundini) */
export async function computeShareout(tx: DbOrTx, g: Group) {
  const f = await vicobaFunds(tx, g);
  const rows = (await tx.execute<{ memberId: string; memberNo: string; name: string; phone: string; shares: number; savings: string }>(sql`
    select m.id as "memberId", m.member_no as "memberNo", p.name, p.phone, coalesce(sum(v.shares), 0)::int as shares, coalesce(sum(v.amount), 0)::text as savings
    from vikundi_members m join vikundi_people p on p.id = m.person_id
    join vikundi_payments v on v.member_id = m.id and v.kind = 'SHARES' and v.status = 'SUCCEEDED' and v.cycle_no = ${g.cycleNo}
    where m.group_id = ${g.id} group by m.id, p.name, p.phone order by m.member_no`)).rows;
  const total = rows.reduce((t, r) => t + r.shares, 0);
  const fund = D(pos(f.loanFund));
  const lines = rows.map((r) => {
    const payout = total ? fund.mul(r.shares).div(total).toDecimalPlaces(0, 1) : D(0); // 1 = ROUND_DOWN
    return { memberId: r.memberId, memberNo: r.memberNo, name: r.name, phone: local(r.phone), shares: r.shares, savings: fmt2(r.savings),
      profit: fmt2(payout.minus(r.savings)), payout: fmt2(payout), paidAt: null as string | null, paidRef: null as string | null };
  });
  const distributed = lines.reduce((t, l) => t.plus(l.payout), D(0));
  const savings = lines.reduce((t, l) => t.plus(l.savings), D(0));
  return { cycleNo: g.cycleNo, totalShares: total, fund: fmt2(fund), distributed: fmt2(distributed), savings: fmt2(savings), profit: fmt2(distributed.minus(savings)),
    remainder: fmt2(fund.minus(distributed)), lines, funds: f };
}

async function shareoutBlockers(tx: DbOrTx, groupId: string) {
  const open = await tx.select({ loanNo: LN.loanNo, status: LN.status }).from(LN).where(and(eq(LN.groupId, groupId), inArray(LN.status, [...LOAN_ACTIVE])));
  return open.length ? `Mikopo ${open.length} bado haijakamilika (${open.slice(0, 3).map((o) => o.loanNo).join(', ')}) — mgao unafanyika mikopo yote ikishalipwa` : null;
}

export async function requestShareout(chair: Member, chairName: string, g: Group) {
  if (!isVicoba(g)) throw badRequest('Mgao ni wa vikundi vya VICOBA tu');
  if (chair.role !== 'MWENYEKITI' || chair.status !== 'ACTIVE') throw forbidden('Mgao unaanzishwa na Mwenyekiti');
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_groups where id = ${g.id} for update`);
    const block = await shareoutBlockers(tx, g.id);
    if (block) throw conflict(block);
    const pending = await tx.select({ id: SO.id }).from(SO).where(and(eq(SO.groupId, g.id), eq(SO.status, 'PENDING_APPROVAL'))).limit(1);
    if (pending.length) throw conflict('Kuna ombi la mgao linalosubiri idhini tayari');
    const c = await computeShareout(tx, g);
    if (!c.totalShares) throw badRequest('Hakuna hisa zilizonunuliwa katika mzunguko huu');
    const [s] = await tx.insert(SO).values({ groupId: g.id, cycleNo: g.cycleNo, requestedByMemberId: chair.id,
      decisions: [{ memberId: chair.id, name: chairName, role: chair.role, decision: 'APPROVE', note: 'Ameanzisha', at: new Date().toISOString() }] }).returning();
    const others = (await leadersOf(tx, g.id)).filter((l) => l.id !== chair.id).map((l) => l.phone);
    await smsVk(tx, 'VIKUNDI_LOAN', others, vkText(g.name, `Mwenyekiti ameanzisha mgao wa mzunguko ${g.cycleNo}: ${tsh(c.distributed)} kwa hisa ${c.totalShares}. Idhinisha: cooplink.site/vikundi`), s.id);
    return { shareout: s, preview: c };
  });
}

export async function decideShareout(leader: Member, leaderName: string, id: string, decision: 'APPROVE' | 'REJECT') {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_shareouts where id = ${id} for update`);
    const s = await tx.query.vikundiShareouts.findFirst({ where: eq(SO.id, id) });
    if (!s || s.groupId !== leader.groupId) throw notFound('Mgao');
    if (!['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'].includes(leader.role) || leader.status !== 'ACTIVE') throw forbidden('Viongozi tu wanaidhinisha mgao');
    if (s.status !== 'PENDING_APPROVAL') throw conflict('Mgao huu si wa kusubiri idhini tena');
    const decisions = (s.decisions as { memberId: string; decision: string }[]) ?? [];
    if (decisions.some((d) => d.memberId === leader.id)) throw conflict('Tayari umetoa uamuzi wako');
    const next = [...decisions, { memberId: leader.id, name: leaderName, role: leader.role, decision, note: null, at: new Date().toISOString() }];
    await tx.execute(sql`select 1 from vikundi_groups where id = ${s.groupId} for update`);
    const g = (await tx.query.vikundiGroups.findFirst({ where: eq(G.id, s.groupId) }))!;
    const leaders = await leadersOf(tx, g.id);
    if (decision === 'REJECT') {
      const [u] = await tx.update(SO).set({ decisions: next, status: 'REJECTED' }).where(eq(SO.id, s.id)).returning();
      await smsVk(tx, 'VIKUNDI_LOAN', leaders.map((l) => l.phone), vkText(g.name, `Mgao wa mzunguko ${s.cycleNo} umekataliwa na ${leaderName.split(' ')[0]}. Mzunguko unaendelea.`), s.id);
      return u;
    }
    if (!leaders.every((l) => next.some((d) => d.memberId === l.id && d.decision === 'APPROVE'))) {
      const [u] = await tx.update(SO).set({ decisions: next }).where(eq(SO.id, s.id)).returning();
      return u;
    }
    // viongozi wote wameidhinisha: hesabu ya mwisho, mzunguko mpya unaanza
    const block = await shareoutBlockers(tx, g.id);
    if (block) throw conflict(block);
    const c = await computeShareout(tx, g);
    const [u] = await tx.update(SO).set({ decisions: next, status: 'APPROVED', approvedAt: new Date(), totalShares: c.totalShares, fund: c.distributed, savings: c.savings, profit: c.profit, lines: c.lines })
      .where(eq(SO.id, s.id)).returning();
    await tx.update(G).set({ cycleNo: g.cycleNo + 1, cycleStartedAt: new Date(), updatedAt: new Date() }).where(eq(G.id, g.id));
    for (const l of c.lines) {
      const phone = '255' + l.phone.slice(1);
      await smsVk(tx, 'VIKUNDI_LOAN', phone, vkText(g.name, `${l.name.split(' ')[0]}, mgao wa mzunguko ${s.cycleNo}: utapokea ${tsh(l.payout)} (hisa ${l.shares}, akiba ${tsh(l.savings)}, faida ${tsh(l.profit)}).`), s.id);
    }
    return u;
  });
}

/** CoopLink imemlipa mwanachama mgao wake (kumbukumbu halisi ya muamala) */
export async function markShareoutLinePaid(id: string, memberId: string, o: { reference: string; method: string; viaPayoutId?: string }, outer?: DbOrTx) {
  const run = async (tx: DbOrTx) => {
    await tx.execute(sql`select 1 from vikundi_shareouts where id = ${id} for update`);
    const s = await tx.query.vikundiShareouts.findFirst({ where: eq(SO.id, id) });
    if (!s) throw notFound('Mgao');
    if (s.status !== 'APPROVED') throw conflict(s.status === 'PAID' ? 'Mgao wote umeshalipwa' : 'Mgao huu haujaidhinishwa');
    const lines = (s.lines as { memberId: string; name: string; phone: string; payout: string; paidAt: string | null; paidRef: string | null; paidMethod?: string }[]) ?? [];
    const line = lines.find((l) => l.memberId === memberId);
    if (!line) throw notFound('Mwanachama kwenye mgao');
    if (line.paidAt) throw conflict('Mgao wa mwanachama huyu umeshalipwa');
    if (!o.viaPayoutId) await assertNoLivePayout(tx, 'SHAREOUT', s.id, memberId);
    line.paidAt = new Date().toISOString(); line.paidRef = o.reference; line.paidMethod = o.method;
    const done = lines.every((l) => l.paidAt || D(l.payout).lte(0));
    const [u] = await tx.update(SO).set({ lines, status: done ? 'PAID' : 'APPROVED', paidAt: done ? new Date() : null }).where(eq(SO.id, s.id)).returning();
    const g = (await tx.query.vikundiGroups.findFirst({ where: eq(G.id, s.groupId) }))!;
    await smsVk(tx, 'VIKUNDI_LOAN', '255' + line.phone.slice(1), vkText(g.name, `${line.name.split(' ')[0]}, mgao wako ${tsh(line.payout)} wa mzunguko ${s.cycleNo} umetumwa, kumb. ${o.reference}. Asante!`), s.id);
    return { shareout: u, line, group: g };
  };
  return outer ? run(outer) : db.transaction(run);
}

/** Hali ya VICOBA kwa portal / Owner */
export async function vicobaState(g: Group, memberId?: string) {
  const [funds, loans, shareouts] = await Promise.all([
    vicobaFunds(db, g),
    db.execute(sql`select l.*, m.member_no as "memberNo", p.name from vikundi_loans l join vikundi_members m on m.id = l.member_id join vikundi_people p on p.id = m.person_id
      where l.group_id = ${g.id} order by l.created_at desc limit 200`),
    db.select().from(SO).where(eq(SO.groupId, g.id)).orderBy(sql`${SO.createdAt} desc`).limit(20),
  ]);
  const loanRows = (loans.rows as Record<string, unknown>[]).map((r) => ({
    id: r.id, loanNo: r.loan_no, memberId: r.member_id, memberNo: r.memberNo, name: r.name, principal: fmt2(r.principal as string), interest: fmt2(r.interest as string),
    interestPct: fmt2(r.interest_pct as string), months: r.months, totalDue: fmt2(r.total_due as string), paid: fmt2(r.paid as string),
    outstanding: fmt2(D(r.total_due as string).minus(r.paid as string)), status: r.status, reason: r.reason, payoutPhone: local(r.payout_phone as string),
    decisions: r.decisions, createdAt: r.created_at, approvedAt: r.approved_at, disbursedAt: r.disbursed_at, disbursedRef: r.disbursed_ref, dueDate: r.due_date, repaidAt: r.repaid_at,
  }));
  const shareRows = (await db.execute<{ memberId: string; shares: number; value: string }>(sql`select member_id as "memberId", coalesce(sum(shares), 0)::int as shares, coalesce(sum(amount), 0)::text as value
    from vikundi_payments where group_id = ${g.id} and kind = 'SHARES' and status = 'SUCCEEDED' and cycle_no = ${g.cycleNo} group by 1`)).rows;
  return {
    memberShares: shareRows,
    settings: { sharePrice: g.sharePrice, maxSharesWeek: g.maxSharesWeek, socialFundAmount: g.socialFundAmount, loanMultiplier: g.loanMultiplier,
      loanInterestPct: g.loanInterestPct, loanMaxMonths: g.loanMaxMonths, cycleNo: g.cycleNo, cycleStartedAt: g.cycleStartedAt ?? g.createdAt },
    funds, loans: loanRows, shareouts,
    me: memberId ? await memberShares(db, g, memberId) : null,
  };
}
