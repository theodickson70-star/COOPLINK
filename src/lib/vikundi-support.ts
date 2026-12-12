// =====================================================================
//  COOPLINK VIKUNDI — v2.20: MSAADA KWA VIKUNDI (Owner / wafanyakazi wa CoopLink)
//   1. Afya ya kikundi: changamoto zote zinazoonekana kwenye data (hakuna takwimu zilizoandikwa kwa mkono).
//   2. Maombi ya msaada kutoka kwa viongozi wa kikundi (kubadilisha namba, kiongozi, PIN, malipo, SMS...).
//   3. Zana za kutatua: kubadilisha namba ya simu ya mjumbe, kubadilisha kiongozi, kurejesha mjumbe, SMS kwa kikundi.
//   4. Historia ya kila kilichofanyika kwenye kikundi (kumbukumbu za ukaguzi).
// =====================================================================
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '../db';
import { badRequest, conflict, notFound } from './errors';
import { enqueue, scheduleFlush, sendNow } from './sms';
import { staffWith } from './reminders';
import { local, smsVk, vkText, VK_ROLES } from './vikundi';

const M = schema.vikundiMembers;
const PE = schema.vikundiPeople;
const HR = schema.vikundiHelpRequests;

export const HELP_CATEGORIES = {
  CHANGE_PHONE: 'Kubadilisha namba ya simu ya mjumbe',
  CHANGE_LEADER: 'Kubadilisha kiongozi',
  PIN: 'Tatizo la PIN / kuingia',
  PAYMENT: 'Tatizo la malipo',
  SMS: 'SMS hazifiki',
  MEMBER: 'Tatizo la mjumbe',
  OTHER: 'Mengineyo',
} as const;
export type HelpCategory = keyof typeof HELP_CATEGORIES;
export const HELP_STATUS = { OPEN: 'Limepokelewa', IN_PROGRESS: 'Linashughulikiwa', RESOLVED: 'Limetatuliwa', REJECTED: 'Halikukubaliwa' } as const;

/** Wafanyakazi wa CoopLink wenye ruhusa ya vikundi wanajulishwa ombi jipya la msaada */
export async function alertStaffHelp(r: { id: string; requestNo: number; category: string }, groupName: string) {
  const staff = await staffWith('vikundi.manage');
  if (!staff.length) return;
  const text = `CoopLink Vikundi: ombi la msaada #${r.requestNo} (${HELP_CATEGORIES[r.category as HelpCategory] ?? r.category}) kutoka ${groupName}. Fungua Owner > COOPLINK VIKUNDI > Maombi ya msaada.`;
  await enqueue(db, staff.map((u) => ({ kind: 'STAFF_ALERT' as const, phone: u.phone, userId: u.id, text, referenceType: 'VikundiHelpRequest', referenceId: r.id })));
  scheduleFlush(300);
}

// ------------------------------ ZANA ZA KUTATUA ------------------------------
/**
 * Kubadilisha namba ya simu ya mtu (kwenye VIKUNDI VYOTE alivyomo): SMS, kuingia na risiti zote zinakwenda namba mpya.
 * PIN haibadiliki; vikao vyote vya zamani vinafungwa. Namba mpya na ya zamani zote zinajulishwa kwa SMS.
 */
export async function changePersonPhone(personId: string, newPhone: string, o: { by: string; reason: string }) {
  const p = await db.query.vikundiPeople.findFirst({ where: eq(PE.id, personId) });
  if (!p) throw notFound('Mtu');
  if (p.phone === newPhone) throw badRequest('Namba mpya ni ileile ya zamani');
  const taken = await db.query.vikundiPeople.findFirst({ where: eq(PE.phone, newPhone) });
  if (taken) throw conflict(`Namba ${local(newPhone)} tayari inatumiwa na ${taken.name} kwenye CoopLink Vikundi`);
  const old = p.phone;
  await db.transaction(async (tx) => {
    await tx.update(PE).set({ phone: newPhone, tokenVersion: p.tokenVersion + 1, failedPins: 0, lockedUntil: null }).where(eq(PE.id, p.id));
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_PHONE_CHANGED', entity: 'VikundiPerson', entityId: p.id, userId: o.by,
      before: { phone: old }, after: { phone: newPhone, reason: o.reason } });
  });
  const first = p.name.split(' ')[0];
  await sendNow({ kind: 'VIKUNDI_SUPPORT', phone: newPhone, text: `CoopLink Vikundi: ${first}, namba yako imebadilishwa kuwa hii. Ingia cooplink.site/vikundi kwa namba hii na PIN yako ileile.`, referenceType: 'VikundiPerson', referenceId: p.id });
  await sendNow({ kind: 'VIKUNDI_SUPPORT', phone: old, text: `CoopLink Vikundi: ${first}, namba yako ya vikundi imehamishiwa ${local(newPhone)}. Kama si wewe, wasiliana na Mwenyekiti wako au CoopLink mara moja.`, referenceType: 'VikundiPerson', referenceId: p.id });
  return { old, phone: newPhone };
}

/** Kubadilisha kiongozi: mjumbe hai anapewa cheo; aliyekuwa nacho anakuwa mjumbe wa kawaida (hafutwi). */
export async function setLeader(groupId: string, role: 'MWENYEKITI' | 'KATIBU' | 'MWEKA_HAZINA', memberId: string, by: string) {
  const g = await db.query.vikundiGroups.findFirst({ where: eq(schema.vikundiGroups.id, groupId) });
  if (!g) throw notFound('Kikundi');
  const t = await db.query.vikundiMembers.findFirst({ where: and(eq(M.id, memberId), eq(M.groupId, groupId)) });
  if (!t || t.status === 'LEFT') throw notFound('Mjumbe');
  if (t.status !== 'ACTIVE') throw badRequest('Kiongozi lazima awe mjumbe hai (aliyelipa ada ya usajili)');
  if (t.role === role) throw badRequest(`Tayari ni ${VK_ROLES[role]}`);
  if (t.role !== 'MWANACHAMA') throw badRequest(`Huyu ni ${VK_ROLES[t.role as keyof typeof VK_ROLES]} — mtu mmoja ana cheo kimoja tu. Mbadilishe kwanza cheo hicho.`);
  const old = await db.query.vikundiMembers.findFirst({ where: and(eq(M.groupId, groupId), eq(M.role, role), inArray(M.status, ['ACTIVE', 'PENDING_FEE'])) });
  const people = await db.select({ id: PE.id, name: PE.name, phone: PE.phone }).from(PE).where(inArray(PE.id, [t.personId, ...(old ? [old.personId] : [])]));
  const nu = people.find((x) => x.id === t.personId)!;
  const ol = old ? people.find((x) => x.id === old.personId) : undefined;
  await db.transaction(async (tx) => {
    if (old) await tx.update(M).set({ role: 'MWANACHAMA' }).where(eq(M.id, old.id));
    await tx.update(M).set({ role }).where(eq(M.id, t.id));
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_LEADER_CHANGED', entity: 'VikundiGroup', entityId: groupId, userId: by,
      before: { role, memberNo: old?.memberNo ?? null, name: ol?.name ?? null }, after: { groupId, role, memberNo: t.memberNo, name: nu.name } });
    await smsVk(tx, 'VIKUNDI_SUPPORT', nu.phone, vkText(g.name, `${nu.name.split(' ')[0]}, sasa wewe ni ${VK_ROLES[role]} wa kikundi. Ingia cooplink.site/vikundi kuona kazi zako.`), t.id);
    if (ol) await smsVk(tx, 'VIKUNDI_SUPPORT', ol.phone, vkText(g.name, `${ol.name.split(' ')[0]}, cheo cha ${VK_ROLES[role]} kimehamishiwa kwa ${nu.name}. Unabaki mjumbe wa kikundi.`), old!.id);
  });
  scheduleFlush(300);
  return { role, member: { id: t.id, name: nu.name, memberNo: t.memberNo }, previous: old ? { id: old.id, name: ol?.name ?? null } : null };
}

/** Kurejesha mjumbe aliyeondolewa (kwa makosa / baada ya kulipa): anarudi hai, au "hajalipa ada" kama hakuwahi kulipa */
export async function restoreMember(memberId: string, by: string) {
  const t = await db.query.vikundiMembers.findFirst({ where: eq(M.id, memberId) });
  if (!t) throw notFound('Mjumbe');
  if (t.status !== 'LEFT') throw badRequest('Mjumbe huyu hajaondolewa');
  const dup = await db.query.vikundiMembers.findFirst({ where: and(eq(M.groupId, t.groupId), eq(M.personId, t.personId), inArray(M.status, ['ACTIVE', 'PENDING_FEE'])) });
  if (dup) throw conflict('Mtu huyu tayari ana uanachama hai kwenye kikundi hiki');
  const status = t.joinedAt ? 'ACTIVE' : 'PENDING_FEE';
  await db.transaction(async (tx) => {
    await tx.update(M).set({ status, leftAt: null, role: 'MWANACHAMA' }).where(eq(M.id, t.id));
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_MEMBER_RESTORED', entity: 'VikundiMember', entityId: t.id, userId: by, after: { groupId: t.groupId, status } });
  });
  return { status };
}

// ------------------------------ AFYA YA KIKUNDI ------------------------------
export type Issue = { code: string; level: 'high' | 'medium' | 'low'; count: number; text: string; hint: string };
type Counts = {
  id: string; status: string; ageDays: number; pendingFeeOld: number; stuckPayments: number; expApprovedOld: number; expPendingOld: number;
  loansToSend: number; payoutUnknown: number; payoutFailed: number; joinPendingOld: number; unpaidFines: number; unpaidFinesSum: string;
  helpOpen: number; smsFailed: number; smsHeld: number; lastContribDays: number | null; leaders: string[]; leadersNoLogin: number;
};

/** Changamoto za kikundi kimoja au vyote (kwa SQL moja) */
export async function groupHealth(groupId?: string): Promise<Record<string, Issue[]>> {
  const where = groupId ? sql`where g.id = ${groupId}` : sql``;
  const rows = (await db.execute<Counts>(sql`
    with ph as (select m.group_id, p.phone from vikundi_members m join vikundi_people p on p.id = m.person_id where m.status <> 'LEFT')
    select g.id, g.status, extract(day from now() - g.created_at)::int as "ageDays",
      (select count(*) from vikundi_members m where m.group_id = g.id and m.status = 'PENDING_FEE' and m.created_at < now() - interval '7 days')::int as "pendingFeeOld",
      (select count(*) from vikundi_payments v where v.group_id = g.id and v.status in ('SENDING', 'PENDING') and v.abandoned_at is null and v.created_at < now() - interval '30 minutes')::int as "stuckPayments",
      (select count(*) from vikundi_expenses x where x.group_id = g.id and x.status = 'APPROVED' and coalesce(x.approved_at, x.created_at) < now() - interval '24 hours')::int as "expApprovedOld",
      (select count(*) from vikundi_expenses x where x.group_id = g.id and x.status = 'PENDING_APPROVAL' and x.created_at < now() - interval '3 days')::int as "expPendingOld",
      (select count(*) from vikundi_loans l where l.group_id = g.id and l.status = 'APPROVED' and coalesce(l.approved_at, l.created_at) < now() - interval '24 hours')::int as "loansToSend",
      (select count(*) from vikundi_payouts po where po.group_id = g.id and po.status in ('UNKNOWN', 'SENDING', 'PENDING') and po.updated_at < now() - interval '15 minutes')::int as "payoutUnknown",
      (select count(*) from vikundi_payouts po where po.group_id = g.id and po.status = 'FAILED' and po.created_at > now() - interval '7 days'
        and not exists (select 1 from vikundi_payouts p2 where p2.purpose = po.purpose and p2.ref_id = po.ref_id and coalesce(p2.line_member_id::text, '') = coalesce(po.line_member_id::text, '') and p2.status <> 'FAILED'))::int as "payoutFailed",
      (select count(*) from vikundi_join_requests j where j.group_id = g.id and j.status = 'PENDING' and j.created_at < now() - interval '48 hours')::int as "joinPendingOld",
      (select count(*) from vikundi_fines f where f.group_id = g.id and f.status = 'UNPAID')::int as "unpaidFines",
      (select coalesce(sum(amount), 0) from vikundi_fines f where f.group_id = g.id and f.status = 'UNPAID')::text as "unpaidFinesSum",
      (select count(*) from vikundi_help_requests h where h.group_id = g.id and h.status in ('OPEN', 'IN_PROGRESS'))::int as "helpOpen",
      (select count(*) from sms_logs s where s.status = 'FAILED' and s.created_at > now() - interval '7 days' and s.kind like 'VIKUNDI%' and s.phone in (select phone from ph where ph.group_id = g.id))::int as "smsFailed",
      (select count(*) from sms_logs s where s.status = 'QUEUED' and s.error is not null and s.kind like 'VIKUNDI%' and s.phone in (select phone from ph where ph.group_id = g.id))::int as "smsHeld",
      (select extract(day from now() - max(v.paid_at))::int from vikundi_payments v where v.group_id = g.id and v.status = 'SUCCEEDED' and v.kind in ('CONTRIBUTION', 'SHARES')) as "lastContribDays",
      array(select m.role from vikundi_members m where m.group_id = g.id and m.status in ('ACTIVE', 'PENDING_FEE') and m.role <> 'MWANACHAMA') as leaders,
      (select count(*) from vikundi_members m join vikundi_people p on p.id = m.person_id where m.group_id = g.id and m.status <> 'LEFT' and m.role <> 'MWANACHAMA'
        and p.last_login_at is null and m.created_at < now() - interval '3 days')::int as "leadersNoLogin"
    from vikundi_groups g ${where}`)).rows;
  const out: Record<string, Issue[]> = {};
  for (const r of rows) {
    const L: Issue[] = [];
    const add = (code: string, level: Issue['level'], count: number, text: string, hint: string) => { if (count > 0) L.push({ code, level, count, text, hint }); };
    if (r.status !== 'ACTIVE') add('SUSPENDED', 'high', 1, 'Kikundi kimesimamishwa', 'Kirejeshe kama changamoto imetatuliwa');
    add('PAYOUT_UNKNOWN', 'high', r.payoutUnknown, `Malipo ${r.payoutUnknown} ya kutuma hayajathibitishwa na mtoa huduma`, 'Dawati la malipo: "Kagua" au "Thibitisha matokeo"');
    add('PAYOUT_FAILED', 'high', r.payoutFailed, `Malipo ${r.payoutFailed} ya kutuma yameshindwa`, 'Dawati la malipo: tuma tena au lipa kwa mkono');
    add('EXP_APPROVED', 'high', r.expApprovedOld, `Maombi ${r.expApprovedOld} ya msaada yameidhinishwa zaidi ya saa 24 lakini hayajalipwa`, 'Dawati la malipo');
    add('LOANS', 'high', r.loansToSend, `Mikopo ${r.loansToSend} imeidhinishwa lakini haijatumwa`, 'Dawati la malipo');
    add('HELP', 'high', r.helpOpen, `Maombi ${r.helpOpen} ya msaada kutoka kwa viongozi`, 'Kichupo "Maombi ya msaada"');
    add('SMS_HELD', 'medium', r.smsHeld, `SMS ${r.smsHeld} zinasubiri (salio la SMS / kikomo cha kasi)`, 'Ongeza salio la SMS kwa mtoa huduma — zitatumwa zenyewe');
    add('SMS_FAILED', 'medium', r.smsFailed, `SMS ${r.smsFailed} zimeshindwa siku 7 zilizopita`, '"Tuma tena SMS zilizoshindwa"');
    add('STUCK_PAY', 'medium', r.stuckPayments, `Malipo ${r.stuckPayments} ya wajumbe yamekwama (zaidi ya dakika 30)`, 'Fungua kikundi > Malipo > "Kagua"');
    add('EXP_PENDING', 'medium', r.expPendingOld, `Maombi ${r.expPendingOld} ya kutoa pesa yamekaa zaidi ya siku 3 bila uamuzi wa viongozi`, 'Wakumbushe viongozi');
    add('JOIN_OLD', 'medium', r.joinPendingOld, `Maombi ${r.joinPendingOld} ya kujiunga hayajajibiwa (zaidi ya saa 48)`, 'Mkumbushe Mwenyekiti');
    const missing = (['MWENYEKITI', 'KATIBU', 'MWEKA_HAZINA'] as const).filter((x) => !r.leaders.includes(x));
    add('LEADER_MISSING', 'high', missing.length, `Hakuna ${missing.map((x) => VK_ROLES[x]).join(', ')}`, 'Zana: "Badilisha kiongozi"');
    add('LEADER_NO_LOGIN', 'medium', r.leadersNoLogin, `Viongozi ${r.leadersNoLogin} hawajawahi kuingia kwenye portal`, 'Tuma PIN upya / wapigie simu');
    add('PENDING_FEE', 'low', r.pendingFeeOld, `Wajumbe ${r.pendingFeeOld} hawajalipa ada ya usajili kwa zaidi ya siku 7`, 'Mwenyekiti anaweza kuwalipia au kuwaondoa');
    add('FINES', 'low', r.unpaidFines, `Faini ${r.unpaidFines} hazijalipwa (TSh ${Number(r.unpaidFinesSum).toLocaleString('en-US')})`, 'Zinajiongeza kwenye mchango ujao');
    if (r.ageDays >= 30 && (r.lastContribDays === null || r.lastContribDays >= 30)) add('INACTIVE', 'medium', 1, r.lastContribDays === null ? 'Hakuna mchango hata mmoja tangu kikundi kianzishwe' : `Hakuna mchango kwa siku ${r.lastContribDays}`, 'Wasiliana na viongozi');
    const rank = { high: 0, medium: 1, low: 2 };
    out[r.id] = L.sort((a, b) => rank[a.level] - rank[b.level]);
  }
  return out;
}

// ------------------------------ HISTORIA ------------------------------
const ACTION_LABEL: Record<string, string> = {
  VIKUNDI_GROUP_CREATED: 'Kikundi kimefunguliwa', VIKUNDI_MEMBER_ADD: 'Mjumbe ameongezwa', VIKUNDI_MEMBER_LEFT: 'Mjumbe ameondolewa', VIKUNDI_MEMBER_RESTORED: 'Mjumbe amerejeshwa',
  VIKUNDI_JOIN_REQUEST: 'Ombi la kujiunga', VIKUNDI_JOIN_REJECT: 'Ombi la kujiunga limekataliwa', VIKUNDI_CONTRIBUTION_PAID: 'Mchango umelipwa', VIKUNDI_JOIN_FEE_PAID: 'Ada ya usajili imelipwa',
  VIKUNDI_FINE_PAID: 'Faini imelipwa', VIKUNDI_FINE_AUTO: 'Faini ya moja kwa moja', VIKUNDI_FINES_IMPOSED: 'Faini zimewekwa', VIKUNDI_FINE_RULE_SET: 'Kanuni ya faini imewekwa',
  VIKUNDI_PAYOUT_SENT: 'Pesa imetumwa', VIKUNDI_PAYOUT_RESOLVED: 'Matokeo ya malipo yamethibitishwa', VIKUNDI_PHONE_CHANGED: 'Namba ya simu imebadilishwa',
  VIKUNDI_LEADER_CHANGED: 'Kiongozi amebadilishwa', VIKUNDI_HELP_CREATED: 'Ombi la msaada', VIKUNDI_HELP_UPDATED: 'Ombi la msaada limejibiwa', VIKUNDI_GROUP_SMS: 'CoopLink imetuma SMS kwa kikundi',
  VIKUNDI_STATUS: 'Hali ya kikundi imebadilishwa', VIKUNDI_SHARES_PAID: 'Hisa zimenunuliwa', VIKUNDI_SOCIAL_PAID: 'Mfuko wa jamii', VIKUNDI_LOAN_REPAY_PAID: 'Rejesho la mkopo',
};
export async function groupHistory(groupId: string, limit = 300) {
  const rows = (await db.execute<{ id: string; action: string; entity: string; entityId: string | null; after: Record<string, unknown> | null; before: Record<string, unknown> | null; createdAt: string; userName: string | null; ip: string | null }>(sql`
    select a.id, a.action, a.entity, a.entity_id as "entityId", a.after, a.before, a.created_at as "createdAt", u.full_name as "userName", a.ip
    from audit_logs a left join users u on u.id = a.user_id
    where a.action like 'VIKUNDI%' and (
      a.entity_id = ${groupId} or a.after->>'groupId' = ${groupId}::text
      or a.entity_id in (select id::text from vikundi_members where group_id = ${groupId})
      or a.entity_id in (select person_id::text from vikundi_members where group_id = ${groupId})
      or a.entity_id in (select id::text from vikundi_expenses where group_id = ${groupId})
      or a.entity_id in (select id::text from vikundi_payouts where group_id = ${groupId})
      or a.entity_id in (select id::text from vikundi_loans where group_id = ${groupId})
      or a.entity_id in (select id::text from vikundi_help_requests where group_id = ${groupId}))
    order by a.created_at desc limit ${limit}`)).rows;
  return rows.map((r) => ({ ...r, label: ACTION_LABEL[r.action] ?? r.action.replace(/^VIKUNDI_/, '').replace(/_/g, ' ').toLowerCase(), by: r.userName ?? (r.after?.byMember as string | undefined) ?? null }));
}
