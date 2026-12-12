// =====================================================================
//  COOPLINK VIKUNDI — kiini (v2.11)
//  Vikundi vya kijamii vinavyochangishana fedha kusaidiana: familia, msiba, ugonjwa, maendeleo, marafiki, dharura.
//
//  Kanuni:
//   1. Owner (CoopLink) anafungua kikundi na viongozi wake. Kiongozi anaongeza wanachama.
//   2. Kila mwanachama analipa ADA YA USAJILI mara moja (mf. TSh 1,240) — ni mapato ya CoopLink, si ya kikundi.
//      Uanachama unakuwa hai ada ikithibitishwa na mtoa huduma wa malipo.
//   3. Michango inalipwa kwa simu kupitia Abliner (TeePay ni akiba tu Abliner ikishindwa). Inarekodiwa TU mtoa huduma akisema "succeeded".
//      Jina la mwanachama linatoka usajili wa mobile money wa namba yake (Abliner Name Lookup) — haliandikwi kwa mkono.
//   4. Matumizi / msaada: fedha zinatolewa TU viongozi WATATU (Mwenyekiti, Katibu, Mweka hazina) wakiidhinisha kwa PIN zao.
//      Aliyeomba anathibitisha ombi kwa PIN yake (idhini ya kwanza); wawili waliobaki wanaidhinisha. Mmoja akikataa, ombi limekataliwa.
//      Wanachama wote wanapata SMS ombi likiidhinishwa na fedha zikitolewa.
//      CoopLink inatuma fedha na kuweka kumbukumbu ya muamala halisi. Hakuna kinachowekwa "imelipwa" bila kumbukumbu hiyo.
//   5. Salio la kikundi = michango iliyofanikiwa − matumizi yaliyolipwa − matumizi yaliyoidhinishwa (yanayosubiri kulipwa).
//      Ombi jipya haliwezi kuzidi salio linalopatikana.
// =====================================================================
import { randomInt, randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { db, schema, type DbOrTx } from '../db';
import { D, fmt2, tshText } from './money';
import { badRequest, conflict, notFound } from './errors';
import { enqueue, scheduleFlush, sendNow, smsEnabled, smsProvider, type SmsMessage } from './sms';
import { SMS_KINDS } from './sms-kinds';
import { getSetting } from './settings';
import { TeePayError } from './teepay';
import { type AblinerTxn } from './abliner';
import { resolvePhoneName } from './name-lookup';
import { onVicobaPaid, vicobaFunds, vicobaPaymentAmount } from './vicoba';
import { AppError } from './errors';
import { anyProvider, buildRequest, fromAbliner, PROVIDER_NAME, providerOrder, readRemote, sendRemote, type Provider, type Remote } from './mobile-pay';

const G = schema.vikundiGroups;
const M = schema.vikundiMembers;
const PE = schema.vikundiPeople;
const VP = schema.vikundiPayments;
const X = schema.vikundiExpenses;
const FN = schema.vikundiFines;
type VPay = typeof VP.$inferSelect;

/** Aina mbili za vikundi: kusaidiana (michango) au VICOBA (hisa, mikopo, mfuko wa jamii na mgao) */
export const VK_TYPES = {
  FRIENDS_FAMILY: 'Friends & Family',
  VICOBA: 'VICOBA Twiga',
} as const;
export const VK_ROLES = { MWENYEKITI: 'Mwenyekiti', KATIBU: 'Katibu', MWEKA_HAZINA: 'Mweka hazina', MWANACHAMA: 'Mjumbe' } as const;
export const LEADER_ROLES = ['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'] as const;
export const VK_CATEGORIES = { MSIBA: 'Msiba', UGONJWA: 'Ugonjwa / matibabu', DHARURA: 'Dharura / janga', MAENDELEO: 'Maendeleo', SHEREHE: 'Sherehe', MENGINEYO: 'Mengineyo' } as const;
export type VkType = keyof typeof VK_TYPES;
export type VkRole = keyof typeof VK_ROLES;
/** Idadi ya viongozi wanaotakiwa kuidhinisha matumizi (wote watatu) */
export const VK_APPROVALS = LEADER_ROLES.length;
/** Urefu wa juu wa SMS moja (AstraCall inakataa ujumbe zaidi ya herufi 160) */
export const SMS_MAX = 160;
/**
 * SMS ya kikundi: "<Jina la kikundi>: <ujumbe>" ndani ya herufi 160.
 * Jina la kikundi linafupishwa kama halitoshi (ujumbe wenyewe haukatwi). Inatumwa kwa sender ID ya COOPLINK.
 */
export function vkText(group: string, body: string) {
  const b = body.replace(/\s+/g, ' ').trim();
  const room = Math.min(40, SMS_MAX - b.length - 2);
  const head = room >= 6 ? group.trim().replace(/\s+/g, ' ').slice(0, room).trim() : '';
  return head ? `${head}: ${b}` : b;
}
const first = (n: string) => n.trim().split(/\s+/)[0];
export const isLeader = (role: string) => (LEADER_ROLES as readonly string[]).includes(role);

export const local = (p?: string | null) => (p && /^255[67]\d{8}$/.test(p) ? '0' + p.slice(3) : p ?? '');
export const tsh = (v: string | number) => tshText(D(v).toDecimalPlaces(0).toString());

/** Namba inayofuata (atomic) — GROUP | RECEIPT | EXPENSE */
export async function vkNext(tx: DbOrTx, key: 'GROUP' | 'RECEIPT' | 'EXPENSE' | 'LOAN') {
  const r = await tx.execute<{ value: number }>(sql`
    insert into vikundi_counters (key, value) values (${key}, 1)
    on conflict (key) do update set value = vikundi_counters.value + 1 returning value`);
  return Number(r.rows[0].value);
}

/** PIN ya mwanzo: tarakimu 4 isiyo dhaifu (inatumwa kwa SMS tu, haionyeshwi kwa mtu yeyote) */
export function newPin() {
  for (;;) {
    const p = String(randomInt(1000, 10000));
    if (!/^(\d)\1+$/.test(p) && !['1234', '2345', '3456', '4567', '5678', '6789', '9876', '8765', '7654', '6543', '5432', '4321'].includes(p)) return p;
  }
}

// ---------------------------------------------------------------------
//  Salio na takwimu
// ---------------------------------------------------------------------
export async function groupBalance(tx: DbOrTx, groupId: string) {
  const g = await tx.query.vikundiGroups.findFirst({ where: eq(G.id, groupId) });
  if (g?.type === 'VICOBA') {
    // VICOBA: salio = mfuko wa mikopo + mfuko wa jamii; msaada (matumizi) unatoka mfuko wa jamii tu
    const f = await vicobaFunds(tx, g);
    return { fees: f.fees, collected: f.cycleValue, fines: f.fines, paid: f.expensesPaid, reserved: f.reserved, balance: fmt2(D(f.loanFund).plus(f.socialFund)),
      available: f.socialAvailable, contributors: f.shareholders, vicoba: f };
  }
  const [r] = (await tx.execute<{ collected: string; fines: string; fees: string; paid: string; reserved: string; contributors: number }>(sql`
    select
      coalesce((select sum(amount - coalesce(fines_amount, 0)) from vikundi_payments where group_id = ${groupId} and kind = 'CONTRIBUTION' and status = 'SUCCEEDED'), 0)::text as collected,
      coalesce((select sum(case when kind = 'FINE' then amount else coalesce(fines_amount, 0) end) from vikundi_payments where group_id = ${groupId} and kind in ('FINE', 'CONTRIBUTION') and status = 'SUCCEEDED'), 0)::text as fines,
      coalesce((select sum(fee) from vikundi_payouts where group_id = ${groupId} and status = 'SUCCEEDED' and fee_from = 'GROUP'), 0)::text as fees,
      coalesce((select sum(amount) from vikundi_expenses where group_id = ${groupId} and status = 'PAID'), 0)::text as paid,
      coalesce((select sum(amount) from vikundi_expenses where group_id = ${groupId} and status = 'APPROVED'), 0)::text as reserved,
      (select count(distinct member_id) from vikundi_payments where group_id = ${groupId} and kind = 'CONTRIBUTION' and status = 'SUCCEEDED')::int as contributors`)).rows;
  // salio = michango + faini zilizolipwa - msaada uliotolewa (faini ni fedha za kikundi)
  // makato ya kutuma pesa (TeePay) yanabebwa na kikundi: yanapunguza salio lake
  const balance = D(r.collected).plus(r.fines).minus(r.paid).minus(r.fees);
  return { fees: fmt2(r.fees), collected: fmt2(r.collected), fines: fmt2(r.fines), paid: fmt2(r.paid), reserved: fmt2(r.reserved), balance: fmt2(balance), available: fmt2(balance.minus(r.reserved)), contributors: r.contributors, vicoba: null };
}

/** Wanachama na jumla ya michango ya kila mmoja (uwazi: kila mwanachama anaona) */
export async function memberTotals(tx: DbOrTx, groupId: string) {
  return (await tx.execute<{ id: string; memberNo: string; name: string; phone: string; role: string; status: string; joinedAt: string | null; total: string; count: number; last: string | null }>(sql`
    select m.id, m.member_no as "memberNo", p.name, p.phone, m.role, m.status, m.joined_at as "joinedAt",
      coalesce(sum(v.amount - coalesce(v.fines_amount, 0)) filter (where v.kind = 'CONTRIBUTION' and v.status = 'SUCCEEDED'), 0)::text as total,
      count(v.id) filter (where v.kind = 'CONTRIBUTION' and v.status = 'SUCCEEDED')::int as count,
      max(v.paid_at) filter (where v.kind = 'CONTRIBUTION' and v.status = 'SUCCEEDED') as last
    from vikundi_members m join vikundi_people p on p.id = m.person_id
    left join vikundi_payments v on v.member_id = m.id
    where m.group_id = ${groupId}
    group by m.id, p.name, p.phone
    order by case m.role when 'MWENYEKITI' then 0 when 'KATIBU' then 1 when 'MWEKA_HAZINA' then 2 else 3 end, m.member_no`)).rows;
}

// ---------------------------------------------------------------------
//  Kuongeza mwanachama (Owner au kiongozi)
// ---------------------------------------------------------------------
export async function addMember(tx: DbOrTx, o: { groupId: string; name: string; phone: string; role: VkRole; byUserId?: string; byMemberId?: string; verified?: boolean }) {
  const g = await tx.query.vikundiGroups.findFirst({ where: eq(G.id, o.groupId) });
  if (!g) throw notFound('Kikundi');
  if (g.status !== 'ACTIVE') throw badRequest('Kikundi kimesimamishwa');
  const name = o.name.trim().replace(/\s+/g, ' ');
  if (!o.verified && name.split(' ').length < 2) throw badRequest('Weka jina kamili (jina la kwanza na la mwisho)');
  let person = await tx.query.vikundiPeople.findFirst({ where: eq(PE.phone, o.phone) });
  let pin: string | null = null;
  const bcrypt = await import('bcryptjs');
  if (!person) {
    pin = newPin();
    [person] = await tx.insert(PE).values({ phone: o.phone, name, pinHash: await bcrypt.default.hash(pin, 10) }).returning();
  } else if (person.pinMustChange) {
    // hajawahi kuingia (hajui PIN ya mwanzo, au SMS yake haikufika): anapewa PIN mpya kwenye SMS hii
    pin = newPin();
    [person] = await tx.update(PE).set({ pinHash: await bcrypt.default.hash(pin, 10), tokenVersion: person.tokenVersion + 1, failedPins: 0, lockedUntil: null }).where(eq(PE.id, person.id)).returning();
  }
  const dup = await tx.query.vikundiMembers.findFirst({ where: and(eq(M.groupId, g.id), eq(M.personId, person.id)) });
  if (dup && dup.status !== 'LEFT') throw conflict(`${local(o.phone)} tayari ni mwanachama wa kikundi hiki (${dup.memberNo})`);
  if (o.role !== 'MWANACHAMA') {
    const holder = await tx.query.vikundiMembers.findFirst({ where: and(eq(M.groupId, g.id), eq(M.role, o.role), inArray(M.status, ['ACTIVE', 'PENDING_FEE'])) });
    if (holder) throw conflict(`Kikundi tayari kina ${VK_ROLES[o.role]}`);
  }
  let member;
  if (dup) {
    [member] = await tx.update(M).set({ status: 'PENDING_FEE', role: o.role, leftAt: null, joinedAt: null }).where(eq(M.id, dup.id)).returning();
  } else {
    const n = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from vikundi_members where group_id = ${g.id}`)).rows[0].n + 1;
    [member] = await tx.insert(M).values({
      groupId: g.id, personId: person.id, memberNo: `${g.code}-${String(n).padStart(2, '0')}`, role: o.role,
      addedByUserId: o.byUserId ?? null, addedByMemberId: o.byMemberId ?? null,
    }).returning();
  }
  return { member, person, pin, group: g };
}

/**
 * Jina la mwanachama kutoka usajili wa mobile money wa namba yake (Abliner Name Lookup).
 * Namba isiyosajiliwa -> kosa. Huduma ikiwa imezimwa/haipatikani: jina lililoandikwa linakubaliwa (ili kazi isisimame).
 */
export async function vkName(phone: string, typed?: string | null, label = 'Namba') {
  const r = await resolvePhoneName(phone);
  if (r.status === 'FOUND') return { name: r.name, verified: true };
  if (r.status === 'NOT_FOUND') throw badRequest(`${label} ${local(r.phone)} haijasajiliwa kwenye mobile money, kwa hiyo jina haliwezi kupatikana. Hakikisha namba ni sahihi.`);
  if (typed?.trim()) return { name: typed.trim().replace(/\s+/g, ' '), verified: false };
  if (r.status === 'UNAVAILABLE') throw new AppError(503, 'NAME_LOOKUP_UNAVAILABLE', 'Huduma ya majina haipatikani kwa sasa. Andika jina kamili au jaribu tena baada ya muda mfupi.');
  throw badRequest(`Weka jina kamili la mwenye ${label.toLowerCase()} ${local(phone)}`);
}

/**
 * SMS ya kukaribishwa (BAADA ya muamala kukamilika): jinsi ya kuingia, PIN (kwa mtu mpya tu) na ada ya usajili.
 * Inatumwa moja kwa moja (sendNow) ili PIN isikae kwenye foleni; kumbukumbu inaandika "****" badala ya PIN.
 * SMS ikishindwa/imezimwa, PIN inarudishwa ili aliyesajili ampe mhusika mara moja (lazima aibadilishe akiingia).
 */
export async function sendWelcome(r: { member: { id: string; memberNo: string }; person: { phone: string; name: string }; pin: string | null; group: { name: string; joinFee: string } }) {
  const text = vkText(r.group.name, `Karibu ${first(r.person.name)}, umesajiliwa mwanachama ${r.member.memberNo}. ${r.pin ? `PIN ${r.pin}` : 'Tumia PIN yako'}. Ingia cooplink.site/vikundi, lipa ada ${tsh(r.group.joinFee)}.`);
  const d = await sendNow({ kind: 'VIKUNDI_ACCESS', phone: r.person.phone, text, logText: r.pin ? text.replace(` PIN ${r.pin}`, ' PIN ****') : text, referenceType: 'VikundiMember', referenceId: r.member.id });
  return { status: d.status, error: d.error ?? null, pin: d.status === 'SENT' ? null : r.pin };
}

/**
 * Kutuma upya SMS ya uanachama na PIN MPYA (PIN ya zamani inafutwa; lazima aibadilishe akiingia).
 * screen = true: PIN haitumwi kwa SMS — inaonyeshwa kwa Owner (baada ya kuthibitisha nenosiri) ampe mhusika mwenyewe.
 */
export async function resendAccess(memberId: string, o: { screen?: boolean } = {}) {
  const m = await db.query.vikundiMembers.findFirst({ where: eq(M.id, memberId) });
  if (!m || m.status === 'LEFT') throw notFound('Mwanachama');
  const g = (await db.query.vikundiGroups.findFirst({ where: eq(G.id, m.groupId) }))!;
  const p = (await db.query.vikundiPeople.findFirst({ where: eq(PE.id, m.personId) }))!;
  const pin = newPin();
  const bcrypt = await import('bcryptjs');
  const [person] = await db.update(PE).set({ pinHash: await bcrypt.default.hash(pin, 10), pinMustChange: true, tokenVersion: p.tokenVersion + 1, failedPins: 0, lockedUntil: null })
    .where(eq(PE.id, p.id)).returning();
  if (o.screen) return { status: 'SCREEN' as const, error: null, pin, member: m, phone: person.phone };
  const d = await sendWelcome({ member: m, person, pin, group: g });
  return { ...d, member: m, phone: person.phone };
}

/** SMS za vikundi zinazoweza kutumwa tena (hazina siri). VIKUNDI_ACCESS haimo: PIN yake imefichwa kwenye kumbukumbu — tumia "PIN mpya". */
const RETRY_KINDS = ['VIKUNDI_RECEIPT', 'VIKUNDI_PAY_ALERT', 'VIKUNDI_NEW_MEMBER', 'VIKUNDI_MEMBER_REMOVED', 'VIKUNDI_SUPPORT', 'VIKUNDI_JOIN_REQUEST', 'VIKUNDI_CONTRIB_ALL', 'VIKUNDI_EXPENSE', 'VIKUNDI_FINE', 'VIKUNDI_LOAN'] as const;
/** Owner: SMS za vikundi zilizoshindwa (siku 7) zinarudishwa kwenye foleni na kutumwa tena (ujumbe mrefu unagawanywa) */
export async function retryFailedVikundiSms() {
  const r = await db.execute<{ id: string }>(sql`update sms_logs set status = 'QUEUED', error = null, send_after = null, updated_at = now()
    where kind in (${sql.join(RETRY_KINDS.map((k) => sql`${k}`), sql`, `)}) and status = 'FAILED' and created_at > now() - interval '7 days' returning id`);
  scheduleFlush(200);
  return r.rows.length;
}
const VK_KINDS = ['VIKUNDI_ACCESS', 'VIKUNDI_RECEIPT', 'VIKUNDI_PAY_ALERT', 'VIKUNDI_NEW_MEMBER', 'VIKUNDI_MEMBER_REMOVED', 'VIKUNDI_SUPPORT', 'VIKUNDI_JOIN_REQUEST', 'VIKUNDI_CONTRIB_ALL', 'VIKUNDI_EXPENSE', 'VIKUNDI_FINE', 'VIKUNDI_LOAN'] as const;
/**
 * Afya ya SMS za vikundi (Owner): swichi kuu, aina zilizozimwa, mtoa huduma, na SMS za karibuni (zilizosubiri / zilizoshindwa na sababu).
 * groupId: SMS za kikundi hicho tu (kwa namba za wanachama wake).
 */
export async function vikundiSmsHealth(groupId?: string) {
  const [sw, ev] = await Promise.all([getSetting('switches', { fresh: true }), getSetting('sms.events', { fresh: true })]);
  const phones = groupId ? (await db.execute<{ phone: string }>(sql`select p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id where m.group_id = ${groupId}`)).rows.map((r) => r.phone) : null;
  if (phones && !phones.length) phones.push('-');
  const scope = phones ? sql`and phone in (${sql.join(phones.map((p) => sql`${p}`), sql`, `)})` : sql``;
  const kinds = sql.join(VK_KINDS.map((k) => sql`${k}`), sql`, `);
  const [c] = (await db.execute<{ sent: number; delivered: number; queued: number; waiting: number; failed: number; skipped: number }>(sql`
    select count(*) filter (where status = 'SENT')::int as sent, count(*) filter (where status = 'DELIVERED')::int as delivered,
      count(*) filter (where status = 'QUEUED' and (send_after is null or send_after <= now()))::int as queued,
      count(*) filter (where status = 'QUEUED' and send_after > now())::int as waiting,
      count(*) filter (where status = 'FAILED')::int as failed, count(*) filter (where status = 'SKIPPED')::int as skipped
    from sms_logs where kind in (${kinds}) and created_at > now() - interval '7 days' ${scope}`)).rows;
  const errors = (await db.execute<{ error: string; n: number; last: string }>(sql`
    select error, count(*)::int as n, max(created_at) as last from sms_logs
    where kind in (${kinds}) and status in ('FAILED', 'SKIPPED') and error is not null and created_at > now() - interval '7 days' ${scope}
    group by error order by max(created_at) desc limit 5`)).rows;
  const [rt] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from sms_logs where kind in (${sql.join(RETRY_KINDS.map((k) => sql`${k}`), sql`, `)})
    and status = 'FAILED' and created_at > now() - interval '7 days' ${scope}`)).rows;
  return {
    mainSwitch: !!sw.sms, provider: smsProvider(), retryable: rt.n,
    disabled: VK_KINDS.filter((k) => !ev[k]).map((k) => ({ kind: k, label: SMS_KINDS[k].label })),
    last7Days: c, errors,
  };
}

/** Hali ya SMS ya mwisho ya kuingia (uanachama / PIN) kwa kila namba — Owner tu */
export async function lastAccessSms(phones: string[]) {
  if (!phones.length) return {} as Record<string, { status: string; error: string | null; at: string }>;
  const rows = (await db.execute<{ phone: string; status: string; error: string | null; at: string }>(sql`
    select distinct on (phone) phone, status::text as status, error, created_at as at from sms_logs
    where kind = 'VIKUNDI_ACCESS' and phone in ${sql.raw(`(${phones.map((x) => `'${x.replace(/[^0-9]/g, '')}'`).join(',')})`)}
    order by phone, created_at desc`)).rows;
  return Object.fromEntries(rows.map((r) => [r.phone, { status: r.status, error: r.error, at: r.at }]));
}

// ---------------------------------------------------------------------
//  Malipo ya simu (ada ya usajili / mchango)
// ---------------------------------------------------------------------
const OPEN = ['SENDING', 'PENDING'];
type PayKind = 'JOIN_FEE' | 'CONTRIBUTION' | 'FINE' | 'SHARES' | 'SOCIAL' | 'LOAN_REPAY';
export const PAY_KIND_LABEL: Record<PayKind, string> = { JOIN_FEE: 'Ada ya usajili', CONTRIBUTION: 'Mchango', FINE: 'Faini', SHARES: 'Hisa', SOCIAL: 'Mfuko wa jamii', LOAN_REPAY: 'Rejesho la mkopo' };
const STALE_MS = 10 * 60_000;

async function sendCreate(p: VPay): Promise<{ p: VPay; definitive: boolean }> {
  const r = await sendRemote(p.provider as Provider, p.request, p.idempotencyKey);
  if (r.ok) {
    const [u] = await db.update(VP).set({ teepayId: r.remote.id ?? p.teepayId, reference: r.remote.reference ?? p.reference, status: r.remote.status === 'FAILED' ? 'FAILED' : 'PENDING',
      statusDetail: r.remote.detail ?? null, lastError: null, lastSyncedAt: new Date() }).where(eq(VP.id, p.id)).returning();
    return { p: u, definitive: r.remote.status === 'FAILED' };
  }
  const [u] = await db.update(VP).set({ status: r.failed ? 'FAILED' : 'SENDING', lastError: r.message, lastSyncedAt: new Date() }).where(eq(VP.id, p.id)).returning();
  return { p: u, definitive: r.definitive };
}

/** Mwanachama anaomba kulipa: ombi la PIN linatumwa kwenye simu (yake au nyingine). */
export async function requestVikundiPayment(o: { memberId: string; kind: 'JOIN_FEE' | 'CONTRIBUTION' | 'FINE' | 'SHARES' | 'SOCIAL' | 'LOAN_REPAY'; amount?: string; phone: string; byMemberId: string; note?: string; payerName?: string; fineId?: string; shares?: number; loanId?: string }) {
  if (!anyProvider()) throw badRequest('Malipo kwa simu bado hayajawashwa na CoopLink. Jaribu tena baadaye.');
  if (!(await getSetting('switches')).mobilePayments) throw badRequest('Malipo kwa simu yamesitishwa kwa muda na CoopLink. Jaribu tena baadaye.');
  const m = await db.query.vikundiMembers.findFirst({ where: eq(M.id, o.memberId) });
  if (!m) throw notFound('Mwanachama');
  const g = (await db.query.vikundiGroups.findFirst({ where: eq(G.id, m.groupId) }))!;
  if (g.status !== 'ACTIVE') throw badRequest('Kikundi kimesimamishwa. Wasiliana na CoopLink.');
  const person = (await db.query.vikundiPeople.findFirst({ where: eq(PE.id, m.personId) }))!;
  let amount: string;
  let fineId: string | null = null;
  let shares: number | null = null, loanId: string | null = null;
  let finesAmount: string | null = null, fineIds: string[] | null = null;
  if (o.kind === 'SHARES' || o.kind === 'SOCIAL' || o.kind === 'LOAN_REPAY') {
    const v = await vicobaPaymentAmount({ kind: o.kind, shares: o.shares, amount: o.amount, loanId: o.loanId }, m, g);
    amount = v.amount; shares = v.shares; loanId = v.loanId;
  } else if (o.kind === 'FINE') {
    const f = o.fineId ? await db.query.vikundiFines.findFirst({ where: and(eq(FN.id, o.fineId), eq(FN.memberId, m.id)) }) : null;
    if (!f) throw notFound('Faini');
    if (f.status !== 'UNPAID') throw conflict(f.status === 'PAID' ? 'Faini hii tayari imelipwa' : 'Faini hii imefutwa na Mwenyekiti');
    amount = fmt2(f.amount);
    fineId = f.id;
  } else if (o.kind === 'JOIN_FEE') {
    if (m.status !== 'PENDING_FEE') throw conflict('Ada ya usajili tayari imelipwa');
    amount = fmt2(g.joinFee);
  } else {
    if (g.type === 'VICOBA') throw badRequest('Kikundi cha VICOBA kinanunua hisa — tumia "Nunua hisa" au mfuko wa jamii');
    if (m.status !== 'ACTIVE') throw badRequest(m.status === 'PENDING_FEE' ? `Ada ya usajili (${tsh(g.joinFee)}) ilipwe kwanza` : 'Uanachama huu haupo hai');
    const a = D(o.amount ?? 0);
    if (!a.isFinite() || a.lt(500) || a.gt(5_000_000) || !a.isInteger()) throw badRequest('Kiasi cha mchango kiwe shilingi kamili kati ya TSh 500 na TSh 5,000,000');
    // v2.19: faini ambazo hazijalipwa zinajiongeza moja kwa moja kwenye mchango (zinalipwa pamoja, kwa muamala mmoja)
    const fines = await db.select().from(FN).where(and(eq(FN.memberId, m.id), eq(FN.status, 'UNPAID')));
    const fsum = fines.reduce((t, f) => t.plus(f.amount), D(0));
    if (fsum.gt(0)) { finesAmount = fmt2(fsum); fineIds = fines.map((f) => f.id); }
    amount = fmt2(a.plus(fsum));
  }
  const [last] = await db.select().from(VP).where(eq(VP.memberId, m.id)).orderBy(sql`${VP.createdAt} desc`).limit(1);
  if (last && OPEN.includes(last.status) && !last.abandonedAt && Date.now() - last.createdAt.getTime() < STALE_MS) {
    throw conflict(`Ombi la malipo la ${tsh(last.amount)} kwenda ${local(last.phone)} bado linasubiri. Thibitisha kwa PIN ya simu, au ghairi ombi kisha ujaribu tena.`);
  }
  const order = await providerOrder(last ?? null, 'ABLINER');
  if (!order.length) throw badRequest('Malipo kwa simu hayapatikani kwa sasa');
  const payerName = o.payerName ?? person.name;
  const payer = { phone: o.phone, name: payerName, email: `vikundi+${m.memberNo.toLowerCase()}@cooplink.site` };
  const desc = `COOPLINK VIKUNDI ${PAY_KIND_LABEL[o.kind]} - ${g.name} (${m.memberNo})`;
  const create = async (provider: Provider) => {
    const id = randomUUID(); const key = `cooplink_vk_${id.replace(/-/g, '')}`;
    const [p] = await db.insert(VP).values({ id, groupId: g.id, memberId: m.id, kind: o.kind, amount, provider, phone: o.phone, payerName,
      idempotencyKey: key, request: buildRequest(provider, amount, payer, desc, key), note: o.note?.slice(0, 200) ?? null, createdByMemberId: o.byMemberId, fineId, shares, loanId, finesAmount, fineIds, cycleNo: g.type === 'VICOBA' ? g.cycleNo : null }).returning();
    return p;
  };
  let cur = await create(order[0]);
  for (let i = 0; ; i++) {
    const r = await sendCreate(cur);
    const next = order[i + 1];
    if (!(r.p.status === 'FAILED' && r.definitive && next)) return r.p;
    console.warn(`[vikundi] ${PROVIDER_NAME[cur.provider as Provider]} imeshindwa — inajaribu ${PROVIDER_NAME[next]}`);
    cur = await create(next);
  }
}

/** Soma hali kwa mtoa huduma; yakifanikiwa: rekodi (mara moja tu), toa risiti, washa uanachama, tuma SMS. */
export async function syncVikundiPayment(id: string, hint?: Remote) {
  let [p] = await db.select().from(VP).where(eq(VP.id, id));
  if (!p) throw notFound('Malipo');
  if (p.status === 'SENDING') p = (await sendCreate(p)).p;
  if (p.status !== 'PENDING') return p;
  let c: Remote | null;
  try { c = (await readRemote(p.provider, p.idempotencyKey, p.reference)) ?? hint ?? null; } catch (e) {
    if (!hint) { await db.update(VP).set({ lastError: `${(e as TeePayError).code ?? 'error'}: ${(e as Error).message}`.slice(0, 600), lastSyncedAt: new Date() }).where(eq(VP.id, p.id)); throw e; }
    c = hint;
  }
  if (!c || c.status === 'PENDING') { const [u] = await db.update(VP).set({ lastSyncedAt: new Date(), lastError: null }).where(eq(VP.id, p.id)).returning(); return u; }
  if (c.status === 'FAILED') {
    const [u] = await db.update(VP).set({ status: 'FAILED', statusDetail: c.detail ?? null, lastSyncedAt: new Date() }).where(and(eq(VP.id, p.id), eq(VP.status, 'PENDING'))).returning();
    return u ?? p;
  }
  const remote = c;
  const done = await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_payments where id = ${p.id} for update`);
    const [cur] = await tx.select().from(VP).where(eq(VP.id, p.id));
    if (cur.status === 'SUCCEEDED') return cur;
    // kiasi kilicholipwa kweli (kwa mtoa huduma); kikitofautiana na ombi, kiasi halisi ndicho kinarekodiwa
    const amount = remote.amount ? fmt2(remote.amount) : cur.amount;
    const receiptNo = `VKR-${String(await vkNext(tx, 'RECEIPT')).padStart(6, '0')}`;
    const [u] = await tx.update(VP).set({ status: 'SUCCEEDED', amount, statusDetail: null, channel: remote.channel ?? null, reference: cur.reference ?? remote.reference ?? null,
      providerFee: remote.providerFee ?? null, paidAt: new Date(), receiptNo, lastError: null, lastSyncedAt: new Date() }).where(eq(VP.id, cur.id)).returning();
    const m = (await tx.query.vikundiMembers.findFirst({ where: eq(M.id, cur.memberId) }))!;
    const g = (await tx.query.vikundiGroups.findFirst({ where: eq(G.id, cur.groupId) }))!;
    const person = (await tx.query.vikundiPeople.findFirst({ where: eq(PE.id, m.personId) }))!;
    if (cur.kind === 'JOIN_FEE' && m.status === 'PENDING_FEE') await tx.update(M).set({ status: 'ACTIVE', joinedAt: new Date() }).where(eq(M.id, m.id));
    // faini imelipwa (hata kama ilifutwa wakati malipo yakiendelea — fedha zimeshapokelewa)
    let fine: typeof FN.$inferSelect | undefined;
    if (cur.kind === 'FINE' && cur.fineId) [fine] = await tx.update(FN).set({ status: 'PAID', paidPaymentId: cur.id, paidAt: new Date() }).where(and(eq(FN.id, cur.fineId), sql`${FN.status} <> 'PAID'`)).returning();
    // v2.19: faini zilizojiongeza kwenye mchango zinalipwa pamoja nao
    if (cur.kind === 'CONTRIBUTION' && cur.fineIds?.length) {
      await tx.update(FN).set({ status: 'PAID', paidPaymentId: cur.id, paidAt: new Date() }).where(and(inArray(FN.id, cur.fineIds), sql`${FN.status} <> 'PAID'`));
    }
    await tx.insert(schema.auditLogs).values({ action: `VIKUNDI_${cur.kind === 'CONTRIBUTION' ? 'CONTRIBUTION' : cur.kind}_PAID`, entity: 'VikundiPayment', entityId: cur.id,
      after: { groupId: g.id, memberNo: m.memberNo, amount, receiptNo, provider: cur.provider, reference: u.reference } });
    const first = person.name.split(' ')[0];
    // Mwenyekiti amemlipia: mwanachama anajulishwa nani amelipa
    const by = cur.createdByMemberId && cur.createdByMemberId !== m.id && cur.payerName ? ` na ${cur.payerName.split(' ')[0]}` : '';
    if (cur.kind === 'JOIN_FEE') {
      await smsVk(tx, 'VIKUNDI_RECEIPT', person.phone, vkText(g.name, `${first}, ada ${tsh(amount)} imelipwa${by}, risiti ${receiptNo}. Sasa ni mwanachama hai ${m.memberNo}. Karibu!`), u.id);
    } else if (cur.kind === 'SHARES' || cur.kind === 'SOCIAL' || cur.kind === 'LOAN_REPAY') {
      await onVicobaPaid(tx, u, m, g, person, amount, receiptNo, by);
    } else if (cur.kind === 'FINE') {
      const bal = await groupBalance(tx, g.id);
      await smsVk(tx, 'VIKUNDI_RECEIPT', person.phone, vkText(g.name, `${first}, faini ${tsh(amount)}${fine ? ` ya ${monthLabel(fine.period)}` : ''} imelipwa${by}, risiti ${receiptNo}. Salio la kikundi ${tsh(bal.balance)}.`), u.id);
    } else {
      const bal = await groupBalance(tx, g.id);
      const mine = (await tx.execute<{ t: string }>(sql`select coalesce(sum(amount - coalesce(fines_amount, 0)),0)::text as t from vikundi_payments where member_id = ${m.id} and kind = 'CONTRIBUTION' and status = 'SUCCEEDED'`)).rows[0].t;
      const fp = D(cur.finesAmount ?? 0);
      const what = fp.gt(0) ? `mchango ${tsh(fmt2(D(amount).minus(fp)))} na faini ${tsh(fmt2(fp))}` : `mchango ${tsh(amount)}`;
      await smsVk(tx, 'VIKUNDI_RECEIPT', person.phone, vkText(g.name, `${first}, ${what} umelipwa${by}, risiti ${receiptNo}. Jumla yako ${tsh(mine)}. Salio la kikundi ${tsh(bal.balance)}.`), u.id);
    }
    // mchango: wanachama wote hai wanajulishwa (isipokuwa aliyelipa / aliyelipiwa — wao wana risiti)
    const payerPhone = cur.createdByMemberId && cur.createdByMemberId !== m.id ? (await leadersOf(tx, g.id)).find((l) => l.id === cur.createdByMemberId)?.phone : undefined;
    let toAll = false;
    if (cur.kind === 'CONTRIBUTION') {
      const all = (await activePhones(tx, g.id)).filter((p) => p !== person.phone && p !== payerPhone);
      const bal = await groupBalance(tx, g.id);
      toAll = await smsVk(tx, 'VIKUNDI_CONTRIB_ALL', all, vkText(g.name, `${person.name} (${m.memberNo}) amechangia ${tsh(fmt2(D(amount).minus(cur.finesAmount ?? 0)))}${by}. Salio la kikundi sasa ${tsh(bal.balance)}. Asante kwa kuchangia!`), u.id);
    }
    // viongozi (Mwenyekiti, Katibu, Mweka hazina) wanajulishwa kila malipo — isipokuwa aliyelipa/aliyelipiwa mwenyewe.
    // Mchango ukishatangazwa kwa wanachama wote, viongozi hawapati SMS ya pili.
    const leaders = toAll ? [] : (await leadersOf(tx, g.id)).filter((l) => l.id !== m.id && l.id !== cur.createdByMemberId).map((l) => l.phone);
    if (leaders.length) {
      const bal = await groupBalance(tx, g.id);
      const what = PAY_KIND_LABEL[cur.kind as PayKind]?.toLowerCase() ?? 'mchango';
      await smsVk(tx, 'VIKUNDI_PAY_ALERT', leaders, vkText(g.name, `${person.name} (${m.memberNo}) amelipa ${what} ${tsh(amount)}${by}, risiti ${receiptNo}. Salio la kikundi ${tsh(bal.balance)}.`), u.id);
    }
    return u;
  });
  // SMS zilizowekwa kwenye foleni ndani ya muamala zinatumwa mara baada ya commit (si kusubiri kazi ya kila dakika)
  scheduleFlush(300);
  return done;
}

type VkKind = 'VIKUNDI_RECEIPT' | 'VIKUNDI_EXPENSE' | 'VIKUNDI_PAY_ALERT' | 'VIKUNDI_NEW_MEMBER' | 'VIKUNDI_MEMBER_REMOVED' | 'VIKUNDI_SUPPORT' | 'VIKUNDI_JOIN_REQUEST' | 'VIKUNDI_CONTRIB_ALL' | 'VIKUNDI_FINE' | 'VIKUNDI_LOAN';
const REF_TYPE: Record<VkKind, string> = { VIKUNDI_RECEIPT: 'VikundiPayment', VIKUNDI_PAY_ALERT: 'VikundiPayment', VIKUNDI_CONTRIB_ALL: 'VikundiPayment', VIKUNDI_NEW_MEMBER: 'VikundiMember', VIKUNDI_JOIN_REQUEST: 'VikundiJoinRequest', VIKUNDI_MEMBER_REMOVED: 'VikundiMember', VIKUNDI_SUPPORT: 'VikundiHelpRequest', VIKUNDI_EXPENSE: 'VikundiExpense', VIKUNDI_FINE: 'VikundiFine', VIKUNDI_LOAN: 'VikundiLoan' };
export async function smsVk(tx: DbOrTx, kind: VkKind, phone: string | string[], text: string, refId: string) {
  if (!(await smsEnabled(kind))) return false;
  const phones = [...new Set(Array.isArray(phone) ? phone : [phone])];
  if (!phones.length) return false;
  await enqueue(tx, phones.map((ph): SmsMessage => ({ kind, phone: ph, text, referenceType: REF_TYPE[kind], referenceId: refId })));
  return true;
}

/** Mwanachama mpya amesajiliwa: wanachama wote hai (isipokuwa yeye) wanajulishwa */
export async function smsNewMember(tx: DbOrTx, r: { member: { id: string; memberNo: string }; person: { phone: string; name: string }; group: { id: string; name: string } }) {
  const all = (await activePhones(tx, r.group.id)).filter((p) => p !== r.person.phone);
  await smsVk(tx, 'VIKUNDI_NEW_MEMBER', all, vkText(r.group.name, `Mwanachama mpya: ${r.person.name} (${r.member.memberNo}) amesajiliwa kwenye kikundi. Karibu!`), r.member.id);
}

/** Webhook ya TeePay: reference ya collection */
export async function syncVikundiByReference(reference: string) {
  const [p] = await db.select({ id: VP.id }).from(VP).where(eq(VP.reference, reference));
  if (!p) return null;
  return syncVikundiPayment(p.id);
}
/** Webhook ya Abliner */
export async function syncVikundiAbliner(data: AblinerTxn | undefined) {
  if (!data) return null;
  const keys = [data.customer_reference, data.reference, data.id].filter(Boolean) as string[];
  if (!keys.length) return null;
  const [p] = await db.select({ id: VP.id }).from(VP).where(and(eq(VP.provider, 'ABLINER'), or(inArray(VP.idempotencyKey, keys), inArray(VP.reference, keys), inArray(VP.teepayId, keys)))).limit(1);
  if (!p) return null;
  return syncVikundiPayment(p.id, fromAbliner(data));
}

/** Kazi ya nyuma: hakiki malipo yaliyokaa bila jibu (webhook ikikosekana). */
export async function runVikundiSweep() {
  const rows = await db.select({ id: VP.id }).from(VP).where(and(inArray(VP.status, OPEN), lt(VP.createdAt, new Date(Date.now() - 2 * 60_000)), sql`${VP.createdAt} > now() - interval '3 days'`)).limit(200);
  let n = 0;
  for (const r of rows) { try { await syncVikundiPayment(r.id); n++; } catch { /* itajaribiwa tena */ } }
  return n;
}

/** Ombi ambalo push yake haikufika — linaghairiwa upande wetu (bado linahakikiwa; likilipwa baadaye linarekodiwa). */
export async function abandonVikundiPayment(id: string) {
  try { await syncVikundiPayment(id); } catch { /* mtoa huduma hapatikani */ }
  await db.update(VP).set({ abandonedAt: new Date() }).where(and(eq(VP.id, id), inArray(VP.status, OPEN), isNull(VP.abandonedAt)));
  const [p] = await db.select().from(VP).where(eq(VP.id, id));
  return p;
}

// ---------------------------------------------------------------------
//  Matumizi / msaada
// ---------------------------------------------------------------------
export async function leadersOf(tx: DbOrTx, groupId: string) {
  return (await tx.execute<{ id: string; role: string; name: string; phone: string }>(sql`
    select m.id, m.role, p.name, p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id
    where m.group_id = ${groupId} and m.status = 'ACTIVE' and m.role in ('MWENYEKITI','KATIBU','MWEKA_HAZINA')`)).rows;
}
export async function activePhones(tx: DbOrTx, groupId: string) {
  return (await tx.execute<{ phone: string }>(sql`select p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id where m.group_id = ${groupId} and m.status = 'ACTIVE'`)).rows.map((r) => r.phone);
}

const catOf = (c: string) => VK_CATEGORIES[c as keyof typeof VK_CATEGORIES] ?? c;
/** Ombi jipya: viongozi wanaotakiwa kuidhinisha wanajulishwa */
export async function smsExpenseRequested(tx: DbOrTx, e: typeof X.$inferSelect, g: typeof G.$inferSelect, byName: string) {
  const others = (await leadersOf(tx, g.id)).filter((l) => l.id !== e.requestedByMemberId).map((l) => l.phone);
  if (others.length) await smsVk(tx, 'VIKUNDI_EXPENSE', others, vkText(g.name, `${first(byName)} ameomba ${tsh(e.amount)} (${catOf(e.category)}) kwa ${e.beneficiaryName}, ${e.expenseNo}. Idhinisha cooplink.site/vikundi`), e.id);
}
/** Viongozi watatu wameidhinisha: wanachama wote wanajulishwa */
export async function smsExpenseApproved(tx: DbOrTx, e: typeof X.$inferSelect, g: typeof G.$inferSelect) {
  await smsVk(tx, 'VIKUNDI_EXPENSE', await activePhones(tx, g.id), vkText(g.name, `${tsh(e.amount)} kwa ${e.beneficiaryName} (${catOf(e.category)}) limeidhinishwa na viongozi ${VK_APPROVALS}. Fedha zitatumwa.`), e.id);
}
/** Kiongozi amekataa: viongozi wanajulishwa */
export async function smsExpenseRejected(tx: DbOrTx, e: typeof X.$inferSelect, g: typeof G.$inferSelect, byName: string, toAll = false) {
  await smsVk(tx, 'VIKUNDI_EXPENSE', toAll ? await activePhones(tx, g.id) : (await leadersOf(tx, g.id)).map((l) => l.phone), vkText(g.name, `Ombi ${e.expenseNo} la ${tsh(e.amount)} kwa ${e.beneficiaryName} limekataliwa na ${first(byName)}.`), e.id);
}
/** Fedha zimetolewa: wanachama wote wanajulishwa pamoja na salio jipya */
export async function smsExpensePaid(tx: DbOrTx, e: typeof X.$inferSelect, g: typeof G.$inferSelect) {
  const bal = await groupBalance(tx, g.id);
  await smsVk(tx, 'VIKUNDI_EXPENSE', await activePhones(tx, g.id), vkText(g.name, `${tsh(e.amount)} zimetolewa kwa ${e.beneficiaryName} (${catOf(e.category)}), kumb. ${e.paidRef}. Salio la kikundi sasa: ${tsh(bal.balance)}.`), e.id);
}

/** Takwimu za mwanachama mmoja: mwezi huu (saa za Afrika Mashariki) na jumla tangu ajiunge */
export async function myStats(tx: DbOrTx, memberId: string) {
  const [r] = (await tx.execute<{ month: string; total: string; count: number }>(sql`
    select coalesce(sum(amount - coalesce(fines_amount, 0)) filter (where date_trunc('month', paid_at at time zone 'Africa/Dar_es_Salaam') = date_trunc('month', now() at time zone 'Africa/Dar_es_Salaam')), 0)::text as month,
      coalesce(sum(amount - coalesce(fines_amount, 0)), 0)::text as total, count(*)::int as count
    from vikundi_payments where member_id = ${memberId} and kind = 'CONTRIBUTION' and status = 'SUCCEEDED'`)).rows;
  return { month: fmt2(r.month), total: fmt2(r.total), count: r.count };
}


// ------------------------------ FAINI ZA KUCHELEWA ------------------------------
const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
/** "2026-12" -> "Desemba 2026" */
export const monthLabel = (ym: string) => { const [y, mo] = ym.split('-').map(Number); return `${MONTHS_SW[mo - 1]} ${y}`; };
/** Mwezi wa sasa kwa saa za Afrika Mashariki (YYYY-MM) */
export const eatMonth = (d = new Date()) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 7);
/** Mwisho wa tarehe ya kulipa: saa 5:59 usiku (EAT) ya siku ya mwisho ya kipindi = saa sita usiku inayofuata */
export function fineDeadline(period: string, dueDay: number) {
  const [y, mo] = period.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, dueDay, 21, 0, 0)); // 00:00 EAT ya siku inayofuata
}
function periodStart(period: string) { const [y, mo] = period.split('-').map(Number); return new Date(Date.UTC(y, mo - 1, 1, -3, 0, 0)); }
function periodEnd(period: string) { const [y, mo] = period.split('-').map(Number); return new Date(Date.UTC(y, mo, 1, -3, 0, 0)); }

/**
 * Waliochelewa mchango wa mwezi (period): wanachama hai waliojiunga kabla ya tarehe ya mwisho, ambao kufikia tarehe hiyo
 * hawakuwa wamelipa mchango wa kawaida wote (au hawakulipa kabisa, kama kikundi hakina kiasi cha kawaida).
 */
export async function lateMembers(groupId: string, period: string) {
  const g = (await db.query.vikundiGroups.findFirst({ where: eq(G.id, groupId) }))!;
  if (!g.fineDueDay) return { configured: false as const, period, label: monthLabel(period) };
  const due = fineDeadline(period, g.fineDueDay);
  const need = g.contributionAmount && g.contributionFrequency === 'MONTHLY' ? D(g.contributionAmount) : null;
  const rows = (await db.execute<{ id: string; memberNo: string; name: string; phone: string; role: string; joinedAt: string; byDue: string; after: string; lastAfter: string | null }>(sql`
    select m.id, m.member_no as "memberNo", p.name, p.phone, m.role, m.joined_at as "joinedAt",
      coalesce(sum(v.amount - coalesce(v.fines_amount, 0)) filter (where v.paid_at >= ${periodStart(period)} and v.paid_at < ${due}), 0)::text as "byDue",
      coalesce(sum(v.amount - coalesce(v.fines_amount, 0)) filter (where v.paid_at >= ${due} and v.paid_at < ${periodEnd(period)}), 0)::text as "after",
      max(v.paid_at) filter (where v.paid_at >= ${due} and v.paid_at < ${periodEnd(period)}) as "lastAfter"
    from vikundi_members m join vikundi_people p on p.id = m.person_id
    left join vikundi_payments v on v.member_id = m.id and v.kind in ('CONTRIBUTION', 'SHARES') and v.status = 'SUCCEEDED'
    where m.group_id = ${groupId} and m.status = 'ACTIVE' and m.joined_at < ${due}
    group by m.id, p.name, p.phone order by m.member_no`)).rows;
  const fines = await db.select().from(FN).where(and(eq(FN.groupId, groupId), eq(FN.period, period)));
  const late = rows.filter((r) => (need ? D(r.byDue).lt(need) : D(r.byDue).lte(0))).map((r) => {
    const f = fines.find((x) => x.memberId === r.id);
    return { ...r, phone: local(r.phone), byDue: fmt2(r.byDue), after: fmt2(r.after),
      fine: f ? { id: f.id, amount: fmt2(f.amount), status: f.status } : null };
  });
  return { configured: true as const, period, label: monthLabel(period), dueDay: g.fineDueDay, deadline: due, passed: Date.now() >= due.getTime(),
    fineAmount: g.fineAmount ? fmt2(g.fineAmount) : null, expected: need ? fmt2(need) : null, due: rows.length, late };
}

/** Faini za mwanachama ambazo hazijalipwa */
export async function unpaidFines(memberId: string) {
  return (await db.select().from(FN).where(and(eq(FN.memberId, memberId), eq(FN.status, 'UNPAID'))).orderBy(FN.period))
    .map((f) => ({ id: f.id, period: f.period, label: monthLabel(f.period), amount: fmt2(f.amount), reason: f.reason, createdAt: f.createdAt }));
}

/**
 * v2.19 FAINI ZA MOJA KWA MOJA: tarehe ya mwisho ya kulipa mchango ikipita, kila mjumbe aliyechelewa anatozwa faini
 * iliyopangwa na Mwenyekiti — bila mtu kubonyeza. Inahusu tu vipindi ambavyo tarehe yake ya mwisho ilikuwa BAADA ya
 * kanuni ya faini kuwekwa (hakuna faini za nyuma). Mjumbe anajulishwa kwa SMS; faini inajiongeza kwenye mchango wake ujao.
 */
export async function applyAutoFines(groupId: string) {
  const g = await db.query.vikundiGroups.findFirst({ where: eq(G.id, groupId) });
  if (!g || g.status !== 'ACTIVE' || !g.fineDueDay || !g.fineAmount || !g.fineSetAt) return 0;
  const by = g.fineSetByMemberId ?? (await leadersOf(db, g.id)).find((l) => l.role === 'MWENYEKITI')?.id;
  if (!by) return 0;
  const cur = eatMonth();
  const [y, mo] = cur.split('-').map(Number);
  const prev = new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7);
  let n = 0;
  for (const period of [prev, cur]) {
    const due = fineDeadline(period, g.fineDueDay);
    if (Date.now() < due.getTime() || due.getTime() <= g.fineSetAt.getTime()) continue;
    const late = await lateMembers(g.id, period);
    if (!late.configured) continue;
    for (const x of late.late.filter((r) => !r.fine)) {
      await db.transaction(async (tx) => {
        const [f] = await tx.insert(FN).values({ groupId: g.id, memberId: x.id, period, amount: fmt2(g.fineAmount!), reason: 'Faini ya moja kwa moja: tarehe ya mwisho ilipita', imposedByMemberId: by })
          .onConflictDoNothing().returning();
        if (!f) return;
        n++;
        await smsFine(tx, x.phone.startsWith('0') ? `255${x.phone.slice(1)}` : x.phone, g.name, `${x.name.split(' ')[0]}, faini ${tsh(f.amount)} kwa kuchelewa mchango wa ${monthLabel(period)}. Itaongezwa kwenye mchango wako ujao.`, f.id);
        await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_FINE_AUTO', entity: 'VikundiFine', entityId: f.id, after: { groupId: g.id, memberNo: x.memberNo, period, amount: f.amount } });
      });
    }
  }
  if (n) scheduleFlush(300);
  return n;
}
/** Vikundi vyote (kazi ya kila saa) */
export async function runAutoFines() {
  const gs = await db.select({ id: G.id }).from(G).where(and(eq(G.status, 'ACTIVE'), sql`${G.fineDueDay} is not null and ${G.fineAmount} is not null`));
  let n = 0;
  for (const g of gs) { try { n += await applyAutoFines(g.id); } catch (e) { console.warn('[vikundi] faini za moja kwa moja:', (e as Error).message); } }
  return n;
}

/** SMS ya faini (kwa sender ID ya COOPLINK, ndani ya herufi 160) */
export async function smsFine(tx: DbOrTx, phone: string | string[], group: string, body: string, refId: string) {
  await smsVk(tx, 'VIKUNDI_FINE', phone, vkText(group, body), refId);
}


/**
 * Msaada/matumizi yamelipwa (kwa mkono na mfanyakazi wa Fedha, au na mfumo kupitia TeePay).
 * Inahitaji idhini ya viongozi wote 3 na salio la kutosha. Wanachama wote wanajulishwa kwa SMS.
 */
export async function markExpensePaid(tx: DbOrTx, id: string, o: { method: string; reference: string; note?: string | null; userId: string | null; viaPayoutId?: string }) {
  await tx.execute(sql`select 1 from vikundi_expenses where id = ${id} for update`);
  const e = await tx.query.vikundiExpenses.findFirst({ where: eq(X.id, id) });
  if (!e) throw notFound('Ombi');
  if (e.status !== 'APPROVED') throw conflict(e.status === 'PAID' ? 'Tayari limelipwa' : 'Ombi hili halijaidhinishwa na viongozi wa kikundi');
  const g = (await tx.query.vikundiGroups.findFirst({ where: eq(G.id, e.groupId) }))!;
  assertExpensePolicy(e, g);
  if (!o.viaPayoutId) await assertNoLivePayout(tx, 'EXPENSE', id);
  const bal = await groupBalance(tx, g.id);
  // VICOBA: msaada unatoka mfuko wa jamii tu (mfuko wa mikopo ni wa hisa za wanachama)
  const cash = bal.vicoba ? bal.vicoba.socialFund : bal.balance;
  if (!o.viaPayoutId && Number(cash) < Number(e.amount)) throw badRequest(`${bal.vicoba ? 'Mfuko wa jamii' : 'Salio la kikundi'} (TSh ${cash}) halitoshi kulipa ombi hili`);
  const [u] = await tx.update(X).set({ status: 'PAID', paidAt: new Date(), paidRef: o.reference, paidMethod: o.method, paidNote: o.note ?? null, paidByUserId: o.userId })
    .where(eq(X.id, id)).returning();
  await smsExpensePaid(tx, u, g);
  return { expense: u, before: e, group: g };
}

/** Malipo ya TeePay yanayoendelea au yaliyofanikiwa kwa kitu hiki — malipo ya mkono yanazuiwa ili pesa isitoke mara mbili */
export async function assertNoLivePayout(tx: DbOrTx, purpose: 'EXPENSE' | 'LOAN' | 'SHAREOUT', refId: string, lineMemberId?: string) {
  const [r] = (await tx.execute<{ status: string }>(sql`select status from vikundi_payouts where purpose = ${purpose} and ref_id = ${refId}
    and coalesce(line_member_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(${lineMemberId ?? null}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
    and status <> 'FAILED' limit 1`)).rows;
  if (r) throw conflict(r.status === 'SUCCEEDED' ? 'Malipo haya yameshatumwa na mfumo kupitia TeePay' : 'Mfumo unatuma malipo haya kupitia TeePay sasa hivi — subiri matokeo kabla ya kulipa kwa mkono');
}


// ------------------------------ FRIENDS & FAMILY: utaratibu wa kutoa pesa (v2.16) ------------------------------
//  1. Katibu anaanzisha ombi (fomu + PIN).  2. Mweka hazina anakagua: anaidhinisha au kukataa.
//  3. Wajumbe wote wanapata SMS ya uamuzi wa Mweka hazina.  4. Mwenyekiti anaidhinisha au kukataa.
//  5. Mwenyekiti akipitisha: ombi linakwenda CoopLink (Dawati la malipo / TeePay) na wajumbe wote wanajulishwa.
export const FF_STEPS = ['MWEKA_HAZINA', 'MWENYEKITI'] as const;
/** Nani anafuata kuamua ombi la Friends & Family (null = wote wameidhinisha) */
export function ffNextRole(decisions: { role?: string; decision: string }[]) {
  return FF_STEPS.find((r) => !decisions.some((d) => d.role === r && d.decision === 'APPROVE')) ?? null;
}
const catLabel = (c: string) => VK_CATEGORIES[c as keyof typeof VK_CATEGORIES] ?? c;
/** Ombi jipya au hatua mpya: kiongozi anayefuata anajulishwa kuingia kuamua */
export async function smsExpenseToRole(tx: DbOrTx, e: typeof X.$inferSelect, g: typeof G.$inferSelect, role: string) {
  const l = (await leadersOf(tx, g.id)).find((x) => x.role === role);
  if (l) await smsVk(tx, 'VIKUNDI_EXPENSE', l.phone, vkText(g.name, `Ombi ${e.expenseNo}: ${tsh(e.amount)} (${catLabel(e.category)}) kwa ${e.beneficiaryName} linasubiri uamuzi wako. Ingia cooplink.site/vikundi`), e.id);
}
/** Uamuzi wa Mweka hazina: wajumbe wote wanajulishwa */
export async function smsExpenseStep(tx: DbOrTx, e: typeof X.$inferSelect, g: typeof G.$inferSelect, approved: boolean) {
  await smsVk(tx, 'VIKUNDI_EXPENSE', await activePhones(tx, g.id), vkText(g.name, approved
    ? `Mweka hazina ameidhinisha ombi ${e.expenseNo}: ${tsh(e.amount)} kwa ${e.beneficiaryName} (${catLabel(e.category)}). Sasa linasubiri Mwenyekiti.`
    : `Mweka hazina amekataa ombi ${e.expenseNo}: ${tsh(e.amount)} kwa ${e.beneficiaryName}. Fedha hazitatolewa.`), e.id);
}


/**
 * Kanuni za ulinzi kabla pesa ya msaada haijatoka (kwa mkono au kupitia TeePay):
 *  - Friends & Family: Katibu ndiye aliyeomba, kisha Mweka hazina NA Mwenyekiti wameidhinisha (watu watatu tofauti), kwa mpangilio huo.
 *  - VICOBA: viongozi watatu tofauti wameidhinisha.
 */
export function assertExpensePolicy(e: typeof X.$inferSelect, g: typeof G.$inferSelect) {
  const ds = ((e.decisions as { memberId: string; role?: string; decision: string }[]) ?? []);
  const ok = ds.filter((d) => d.decision === 'APPROVE');
  if (new Set(ok.map((d) => d.memberId)).size < VK_APPROVALS) throw conflict(`Ombi hili lina idhini ${new Set(ok.map((d) => d.memberId)).size} tu — fedha zinatolewa viongozi wote ${VK_APPROVALS} wakiidhinisha`);
  if (g.type !== 'VICOBA') {
    const order = ok.map((d) => d.role);
    if (order[0] !== 'KATIBU' || order.indexOf('MWEKA_HAZINA') < 1 || order.indexOf('MWENYEKITI') < order.indexOf('MWEKA_HAZINA'))
      throw conflict('Ombi hili halikupita utaratibu: Katibu -> Mweka hazina -> Mwenyekiti');
  }
}
