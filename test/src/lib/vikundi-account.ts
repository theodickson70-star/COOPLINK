// =====================================================================
//  COOPLINK VIKUNDI — v2.18: NAMBA YA KIKUNDI (akaunti namba), TAARIFA (statements) na TAARIFA ZA KINA ZA MWANACHAMA
//
//  1. Namba ya kikundi (akaunti namba): 1148000 + namba ya mfululizo ya kikundi (VK-0001 -> 1148001). Haihifadhiwi:
//     haiwezi kutofautiana na msimbo wa kikundi (Group ID).
//     Kazi zake: kutafuta taarifa za jumla za kikundi (bila fedha) na kuomba kujiunga.
//  2. Taarifa ya kikundi (statement): mapato na matumizi kwa kipindi, salio la mwanzo, salio la kila mstari na salio la mwisho.
//     Salio linahesabiwa kwa kanuni zilezile za groupBalance (salio la mwisho la leo = salio la kikundi).
//  3. Taarifa ya mwanachama: alicholipa (kwa aina), alichopokea (mikopo, mgao), faini na historia ya michango kwa mwezi.
// =====================================================================
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db';
import { D, fmt2 } from './money';
import { local } from './vikundi';

// ------------------------------ Namba ya kikundi ------------------------------
function luhn(digits: string) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return String((10 - (sum % 10)) % 10);
}
/**
 * v2.19: namba ya akaunti ya kikundi ni rahisi: 1148001 kwa kikundi cha kwanza, 1148002 kwa cha pili, n.k.
 * (1148000 + namba ya mfululizo ya msimbo wa kikundi VK-0001). Group ID ni msimbo wenyewe (VK-0001).
 */
export const ACCOUNT_BASE = 1_148_000;
export function accountNo(code: string) {
  return String(ACCOUNT_BASE + Number(code.replace(/\D/g, '')));
}
/** Kwa kuonyesha (namba fupi — haigawanywi) */
export const fmtAccount = (a: string) => a;
/** Namba iliyoandikwa -> msimbo wa kikundi (null ikiwa si sahihi) */
export function codeFromAccount(input: string): string | null {
  const d = String(input ?? '').replace(/\D/g, '');
  // namba za zamani (v2.18, tarakimu 10 zinazoanza na 7 + tarakimu ya ukaguzi) bado zinakubaliwa
  if (/^7\d{9}$/.test(d)) {
    if (luhn(d.slice(0, 9)) !== d[9]) return null;
    const n = Number(d.slice(1, 9));
    return n > 0 ? `VK-${String(n).padStart(4, '0')}` : null;
  }
  if (!/^\d{7,9}$/.test(d)) return null;
  const n = Number(d) - ACCOUNT_BASE;
  return n > 0 ? `VK-${String(n).padStart(4, '0')}` : null;
}

// ------------------------------ Tarehe (saa za Afrika Mashariki) ------------------------------
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** [mwanzo, mwisho) wa kipindi kwa saa za EAT; "to" inajumuishwa siku nzima */
export function periodBounds(from: string, to: string) {
  if (!DAY.test(from) || !DAY.test(to)) throw new Error('Tarehe si sahihi');
  const start = new Date(`${from}T00:00:00+03:00`);
  const end = new Date(new Date(`${to}T00:00:00+03:00`).getTime() + 86_400_000);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) throw new Error('Kipindi si sahihi');
  return { start, end };
}

// ------------------------------ Taarifa ya kikundi ------------------------------
export const LEDGER_LABEL: Record<string, string> = {
  CONTRIBUTION: 'Michango', FINE: 'Faini zilizolipwa', SHARES: 'Hisa', SOCIAL: 'Mfuko wa jamii', LOAN_REPAY: 'Marejesho ya mikopo',
  EXPENSE: 'Msaada / matumizi yaliyotolewa', LOAN: 'Mikopo iliyotolewa', SHAREOUT: 'Mgao wa mzunguko', FEE: 'Makato ya kutuma pesa',
};
type Line = { at: string; type: string; ref: string | null; who: string | null; detail: string | null; cr: string; dr: string };

/**
 * Mistari yote ya fedha za kikundi (bila ada ya usajili — hiyo ni mapato ya CoopLink, si fedha za kikundi).
 * F&F: michango + faini − msaada − makato. VICOBA: hisa + jamii + marejesho + faini − mikopo − mgao − msaada − makato.
 */
function ledgerSql(groupId: string, vicoba: boolean) {
  const kinds = vicoba ? sql`('SHARES', 'SOCIAL', 'LOAN_REPAY', 'FINE')` : sql`('CONTRIBUTION', 'FINE')`;
  const vicobaParts = vicoba ? sql`
    union all
    select coalesce(l.disbursed_at, l.approved_at, l.created_at), 'LOAN', l.loan_no, p.name, l.disbursed_ref, 0, l.principal
      from vikundi_loans l join vikundi_members m on m.id = l.member_id join vikundi_people p on p.id = m.person_id
      where l.group_id = ${groupId} and l.status in ('DISBURSED', 'REPAID')
    union all
    select coalesce(s.approved_at, s.created_at), 'SHAREOUT', concat('Mzunguko ', s.cycle_no), null, null, 0, coalesce(s.fund, 0)
      from vikundi_shareouts s where s.group_id = ${groupId} and s.status in ('APPROVED', 'PAID')` : sql``;
  return sql`
    select coalesce(v.paid_at, v.created_at) as at, v.kind as type, v.receipt_no as ref, p.name as who,
      case when v.kind = 'SHARES' and v.shares is not null then concat('hisa ', v.shares) else null end as detail,
      case when v.kind = 'CONTRIBUTION' then v.amount - coalesce(v.fines_amount, 0) else v.amount end as cr, 0 as dr
      from vikundi_payments v join vikundi_members m on m.id = v.member_id join vikundi_people p on p.id = m.person_id
      where v.group_id = ${groupId} and v.status = 'SUCCEEDED' and v.kind in ${kinds}
    union all
    select coalesce(v.paid_at, v.created_at), 'FINE', v.receipt_no, p.name, 'pamoja na mchango', v.fines_amount, 0
      from vikundi_payments v join vikundi_members m on m.id = v.member_id join vikundi_people p on p.id = m.person_id
      where v.group_id = ${groupId} and v.status = 'SUCCEEDED' and v.kind = 'CONTRIBUTION' and coalesce(v.fines_amount, 0) > 0
    union all
    select coalesce(x.paid_at, x.approved_at, x.created_at), 'EXPENSE', x.expense_no, x.beneficiary_name, x.paid_ref, 0, x.amount
      from vikundi_expenses x where x.group_id = ${groupId} and x.status = 'PAID'
    union all
    select coalesce(po.completed_at, po.updated_at), 'FEE', po.provider, null, po.purpose, 0, po.fee
      from vikundi_payouts po where po.group_id = ${groupId} and po.status = 'SUCCEEDED' and po.fee_from = 'GROUP' and coalesce(po.fee, 0) > 0
    ${vicobaParts}`;
}

export async function groupStatement(tx: DbOrTx, g: { id: string; type: string }, from: string, to: string) {
  const { start, end } = periodBounds(from, to);
  const L = ledgerSql(g.id, g.type === 'VICOBA');
  const [open] = (await tx.execute<{ bal: string }>(sql`select coalesce(sum(cr - dr), 0)::text as bal from (${L}) t where at < ${start}`)).rows;
  const rows = (await tx.execute<Line>(sql`select at, type, ref, who, detail, cr::text as cr, dr::text as dr from (${L}) t
    where at >= ${start} and at < ${end} order by at, type limit 3001`)).rows;
  const truncated = rows.length > 3000;
  let bal = D(open.bal);
  let tin = D(0), tout = D(0);
  const sums: Record<string, { in: ReturnType<typeof D>; out: ReturnType<typeof D>; n: number }> = {};
  const lines = rows.slice(0, 3000).map((r) => {
    bal = bal.plus(r.cr).minus(r.dr);
    tin = tin.plus(r.cr); tout = tout.plus(r.dr);
    const s = (sums[r.type] ??= { in: D(0), out: D(0), n: 0 });
    s.in = s.in.plus(r.cr); s.out = s.out.plus(r.dr); s.n++;
    return { at: r.at, type: r.type, label: LEDGER_LABEL[r.type] ?? r.type, ref: r.ref, who: r.who, detail: r.detail, in: fmt2(r.cr), out: fmt2(r.dr), balance: fmt2(bal) };
  });
  return {
    from, to, opening: fmt2(open.bal), totalIn: fmt2(tin), totalOut: fmt2(tout), closing: fmt2(bal), truncated,
    summary: Object.entries(sums).map(([type, s]) => ({ type, label: LEDGER_LABEL[type] ?? type, in: fmt2(s.in), out: fmt2(s.out), count: s.n })),
    lines,
  };
}

// ------------------------------ Mwanachama ------------------------------
const PAY_LABEL: Record<string, string> = {
  JOIN_FEE: 'Ada ya usajili (CoopLink)', CONTRIBUTION: 'Mchango', FINE: 'Faini', SHARES: 'Hisa', SOCIAL: 'Mfuko wa jamii', LOAN_REPAY: 'Marejesho ya mkopo',
};

/** Taarifa ya kina ya mwanachama mmoja (mwenyewe au kiongozi anayemtazama) */
export async function memberDetail(tx: DbOrTx, groupId: string, memberId: string, fullPhone: boolean) {
  const [m] = (await tx.execute<{ id: string; memberNo: string; name: string; phone: string; role: string; status: string; joinedAt: string | null; leftAt: string | null; createdAt: string; addedBy: string | null }>(sql`
    select m.id, m.member_no as "memberNo", p.name, p.phone, m.role, m.status, m.joined_at as "joinedAt", m.left_at as "leftAt", m.created_at as "createdAt",
      (select ap.name from vikundi_members am join vikundi_people ap on ap.id = am.person_id where am.id = m.added_by_member_id) as "addedBy"
    from vikundi_members m join vikundi_people p on p.id = m.person_id where m.id = ${memberId} and m.group_id = ${groupId}`)).rows;
  if (!m) return null;
  const [byKind, months, fines, loans, payments] = await Promise.all([
    tx.execute<{ kind: string; total: string; n: number; last: string | null }>(sql`select kind, sum(amt)::text as total, count(*)::int as n, max(at) as last from (
        select kind, case when kind = 'CONTRIBUTION' then amount - coalesce(fines_amount, 0) else amount end as amt, coalesce(paid_at, created_at) as at
          from vikundi_payments where member_id = ${memberId} and status = 'SUCCEEDED'
        union all
        select 'FINE', fines_amount, coalesce(paid_at, created_at) from vikundi_payments
          where member_id = ${memberId} and status = 'SUCCEEDED' and kind = 'CONTRIBUTION' and coalesce(fines_amount, 0) > 0) t group by kind`),
    // michango ya kila mwezi (miezi 12 iliyopita, saa za EAT)
    tx.execute<{ month: string; total: string }>(sql`select to_char(coalesce(paid_at, created_at) at time zone 'Africa/Dar_es_Salaam', 'YYYY-MM') as month, sum(amount - coalesce(fines_amount, 0))::text as total
      from vikundi_payments where member_id = ${memberId} and status = 'SUCCEEDED' and kind in ('CONTRIBUTION', 'SHARES')
        and coalesce(paid_at, created_at) > now() - interval '13 months' group by 1 order by 1`),
    tx.execute<{ period: string; amount: string; status: string; reason: string | null; paidAt: string | null }>(sql`select period, amount::text, status, reason, paid_at as "paidAt"
      from vikundi_fines where member_id = ${memberId} order by period desc limit 24`),
    tx.execute<{ loanNo: string; principal: string; totalDue: string; paid: string; status: string; disbursedAt: string | null; dueDate: string | null }>(sql`select loan_no as "loanNo", principal::text, total_due::text as "totalDue", paid::text, status, disbursed_at as "disbursedAt", due_date as "dueDate"
      from vikundi_loans where member_id = ${memberId} order by created_at desc limit 20`),
    tx.execute<{ kind: string; amount: string; shares: number | null; receiptNo: string | null; at: string; payer: string | null; finesAmount: string | null }>(sql`select v.kind, v.amount::text, v.shares, v.fines_amount::text as "finesAmount", v.receipt_no as "receiptNo", coalesce(v.paid_at, v.created_at) as at,
      case when v.created_by_member_id is not null and v.created_by_member_id <> v.member_id then (select pp.name from vikundi_members pm join vikundi_people pp on pp.id = pm.person_id where pm.id = v.created_by_member_id) end as payer
      from vikundi_payments v where v.member_id = ${memberId} and v.status = 'SUCCEEDED' order by coalesce(v.paid_at, v.created_at) desc limit 100`),
  ]);
  const shareoutRows = (await tx.execute<{ cycleNo: number; line: { memberId: string; payout: string; shares: number; paidAt?: string | null; paidRef?: string | null } }>(sql`
    select s.cycle_no as "cycleNo", l as line from vikundi_shareouts s, jsonb_array_elements(coalesce(s.lines, '[]'::jsonb)) l
    where s.group_id = ${groupId} and s.status in ('APPROVED', 'PAID') and l->>'memberId' = ${memberId}`)).rows;
  const kinds = Object.fromEntries(byKind.rows.map((r) => [r.kind, { label: PAY_LABEL[r.kind] ?? r.kind, total: fmt2(r.total), count: r.n, last: r.last }]));
  const groupMoney = byKind.rows.filter((r) => r.kind !== 'JOIN_FEE').reduce((a, r) => a.plus(r.total), D(0));
  const ph = local(m.phone);
  return {
    member: { id: m.id, memberNo: m.memberNo, name: m.name, role: m.role, status: m.status, joinedAt: m.joinedAt, leftAt: m.leftAt, registeredAt: m.createdAt, addedBy: m.addedBy,
      phone: fullPhone ? ph : `${ph.slice(0, 4)}•••${ph.slice(-2)}` },
    totals: { groupMoney: fmt2(groupMoney), kinds },
    months: months.rows.map((r) => ({ month: r.month, total: fmt2(r.total) })),
    fines: fines.rows.map((f) => ({ ...f, amount: fmt2(f.amount) })),
    loans: loans.rows.map((l) => ({ ...l, principal: fmt2(l.principal), totalDue: fmt2(l.totalDue), paid: fmt2(l.paid), outstanding: fmt2(D(l.totalDue).minus(l.paid)) })),
    shareouts: shareoutRows.map((r) => ({ cycleNo: r.cycleNo, shares: r.line.shares, payout: fmt2(r.line.payout ?? 0), paidAt: r.line.paidAt ?? null, paidRef: r.line.paidRef ?? null })),
    payments: payments.rows.map((p) => ({ ...p, label: PAY_LABEL[p.kind] ?? p.kind, amount: fmt2(p.amount) })),
  };
}

/** Taarifa ya mwanachama kwa kipindi: alicholipa na alichopokea */
export async function memberStatement(tx: DbOrTx, groupId: string, memberId: string, from: string, to: string) {
  const { start, end } = periodBounds(from, to);
  const rows = (await tx.execute<{ at: string; type: string; ref: string | null; detail: string | null; paid: string; received: string }>(sql`
    select * from (
      select coalesce(v.paid_at, v.created_at) as at, v.kind as type, v.receipt_no as ref,
        case when v.kind = 'SHARES' and v.shares is not null then concat('hisa ', v.shares)
          when coalesce(v.fines_amount, 0) > 0 then concat('pamoja na faini TSh ', to_char(v.fines_amount, 'FM999,999,990')) else null end as detail, v.amount::text as paid, '0' as received
        from vikundi_payments v where v.member_id = ${memberId} and v.status = 'SUCCEEDED'
      union all
      select coalesce(l.disbursed_at, l.created_at), 'LOAN', l.loan_no, l.disbursed_ref, '0', l.principal::text
        from vikundi_loans l where l.member_id = ${memberId} and l.status in ('DISBURSED', 'REPAID')
      union all
      select coalesce((ln->>'paidAt')::timestamptz, s.approved_at, s.created_at), 'SHAREOUT', concat('Mzunguko ', s.cycle_no), ln->>'paidRef', '0', coalesce(ln->>'payout', '0')
        from vikundi_shareouts s, jsonb_array_elements(coalesce(s.lines, '[]'::jsonb)) ln
        where s.group_id = ${groupId} and s.status in ('APPROVED', 'PAID') and ln->>'memberId' = ${memberId}
    ) t where at >= ${start} and at < ${end} order by at limit 2000`)).rows;
  let paid = D(0), received = D(0);
  const lines = rows.map((r) => {
    paid = paid.plus(r.paid); received = received.plus(r.received);
    return { at: r.at, type: r.type, label: PAY_LABEL[r.type] ?? LEDGER_LABEL[r.type] ?? r.type, ref: r.ref, detail: r.detail, paid: fmt2(r.paid), received: fmt2(r.received) };
  });
  return { from, to, totalPaid: fmt2(paid), totalReceived: fmt2(received), lines };
}
