// =====================================================================
//  COOPLINK VIKUNDI — kutuma pesa kwa simu na MFUMO WENYEWE (v2.16 TeePay · v2.17 Abliner, chaguo-msingi)
//  v2.17: michango ya vikundi inakusanywa kupitia Abliner, kwa hiyo salio lipo Abliner — pesa zinatoka hapo.
//  Baada ya viongozi kuidhinisha (msaada, mkopo wa VICOBA, mgao), mfumo:
//   1. unaomba bei (quote) ya kutuma kwa TeePay — haisogezi pesa;
//   2. unatuma kwa idempotency key ya kudumu (iliyotokana na rekodi yetu) — kurudia hakutumi mara mbili;
//   3. unaweka "Imelipwa" TU TeePay ikisema `succeeded` (jibu, webhook payout.completed, au kusoma tena).
//  Ikishindikana: ombi linabaki kwenye Dawati la malipo, wafanyakazi wa Fedha wanapata SMS, na wanaweza kulipa kwa mkono.
//  Malipo ya mkono yanazuiwa wakati mfumo unatuma (assertNoLivePayout), ili pesa isitoke mara mbili.
// =====================================================================
import crypto from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema, type DbOrTx } from '../db';
import { D, fmt2 } from './money';
import { badRequest, conflict, notFound } from './errors';
import { getSetting } from './settings';
import { asciiText } from './mobile-pay';
import { ABLINER_MIN_PAYOUT, AblinerError, ablinerBalance, ablinerConfig, ablinerStatus, createWithdrawal, findWithdrawal, previewWithdrawal } from './abliner';
import { TeePayError, createDisbursement, fromMinor, getDisbursement, payoutStatus, quoteDisbursement, teepayConfig, toMinor } from './teepay';
import { enqueue, scheduleFlush } from './sms';
import { staffWith } from './reminders';
import { assertExpensePolicy, groupBalance, local, markExpensePaid, tsh } from './vikundi';
import { markLoanDisbursed, markShareoutLinePaid } from './vicoba';

const PO = schema.vikundiPayouts;
export type PayoutPurpose = 'EXPENSE' | 'LOAN' | 'SHAREOUT';
type Row = typeof PO.$inferSelect;
const PURPOSE_LABEL: Record<PayoutPurpose, string> = { EXPENSE: 'Msaada', LOAN: 'Mkopo', SHAREOUT: 'Mgao' };
export type PayoutProvider = 'ABLINER' | 'TEEPAY';
export const PROVIDER_LABEL: Record<PayoutProvider, string> = { ABLINER: 'Abliner', TEEPAY: 'TeePay' };
export const providerReady = (p: PayoutProvider) => (p === 'ABLINER' ? ablinerConfig().enabled : teepayConfig().enabled);
const plabel = (row: Row) => PROVIDER_LABEL[(row.provider as PayoutProvider) ?? 'TEEPAY'] ?? row.provider;
/** Malipo yasiyopatikana kwa mtoa huduma baada ya muda huu yanahitaji mfanyakazi kukagua dashboard yake na kuthibitisha */
const LOST_AFTER_MS = 15 * 60_000;
const to255 = (p: string) => (p.startsWith('0') ? `255${p.slice(1)}` : p.replace(/^\+/, ''));

/** Kinacholipwa: lazima kiwe kimeidhinishwa na viongozi na bado hakijalipwa */
async function target(tx: DbOrTx, purpose: PayoutPurpose, refId: string, lineMemberId?: string | null) {
  if (purpose === 'EXPENSE') {
    const e = await tx.query.vikundiExpenses.findFirst({ where: eq(schema.vikundiExpenses.id, refId) });
    if (!e) throw notFound('Ombi');
    if (e.status !== 'APPROVED') throw conflict(e.status === 'PAID' ? 'Ombi hili limeshalipwa' : 'Ombi hili halijaidhinishwa na viongozi wote');
    const g = (await tx.query.vikundiGroups.findFirst({ where: eq(schema.vikundiGroups.id, e.groupId) }))!;
    assertExpensePolicy(e, g); // utaratibu wa idhini umefuatwa
    const bal = await groupBalance(tx, e.groupId);
    const cash = bal.vicoba ? bal.vicoba.socialFund : bal.balance;
    if (D(cash).lt(e.amount)) throw badRequest(`${bal.vicoba ? 'Mfuko wa jamii' : 'Salio la kikundi'} (TSh ${cash}) halitoshi kulipa ombi hili`);
    return { groupId: e.groupId, name: e.beneficiaryName, phone: to255(e.payoutPhone), amount: fmt2(e.amount), label: e.expenseNo };
  }
  if (purpose === 'LOAN') {
    const l = await tx.query.vikundiLoans.findFirst({ where: eq(schema.vikundiLoans.id, refId) });
    if (!l) throw notFound('Mkopo');
    if (l.status !== 'APPROVED') throw conflict(l.status === 'DISBURSED' ? 'Mkopo huu umeshatumwa' : 'Mkopo huu haujaidhinishwa na viongozi');
    const p = (await tx.execute<{ name: string }>(sql`select p.name from vikundi_members m join vikundi_people p on p.id = m.person_id where m.id = ${l.memberId}`)).rows[0];
    return { groupId: l.groupId, name: p.name, phone: to255(l.payoutPhone), amount: fmt2(l.principal), label: l.loanNo };
  }
  const s = await tx.query.vikundiShareouts.findFirst({ where: eq(schema.vikundiShareouts.id, refId) });
  if (!s) throw notFound('Mgao');
  if (s.status !== 'APPROVED') throw conflict(s.status === 'PAID' ? 'Mgao wote umeshalipwa' : 'Mgao huu haujaidhinishwa');
  const line = ((s.lines as { memberId: string; name: string; phone: string; payout: string; paidAt: string | null }[]) ?? []).find((l) => l.memberId === lineMemberId);
  if (!line) throw notFound('Mwanachama kwenye mgao');
  if (line.paidAt) throw conflict('Mgao wa mwanachama huyu umeshalipwa');
  if (D(line.payout).lte(0)) throw badRequest('Mwanachama huyu hana mgao wa kulipwa');
  return { groupId: s.groupId, name: line.name, phone: to255(line.phone), amount: fmt2(line.payout), label: `mgao mzunguko ${s.cycleNo}` };
}

/**
 * Anzisha malipo kupitia TeePay.
 *  - AUTO: baada ya idhini ya mwisho; inafanya kazi TU swichi ya Owner ikiwa wazi na kiasi kiko ndani ya kikomo.
 *  - USER: mfanyakazi wa Fedha amebonyeza "Tuma kwa TeePay" (nenosiri limehakikiwa na route).
 */
export async function startPayout(purpose: PayoutPurpose, refId: string, o: { lineMemberId?: string | null; trigger: 'AUTO' | 'USER'; userId?: string | null }) {
  const cfg = await getSetting('vikundi', { fresh: true });
  const provider: PayoutProvider = cfg.payoutProvider === 'TEEPAY' ? 'TEEPAY' : 'ABLINER';
  if (!providerReady(provider)) {
    if (o.trigger === 'AUTO') return { skipped: 'NOT_CONFIGURED' as const };
    throw badRequest(provider === 'ABLINER' ? 'Abliner haijawekwa (ABLINER_API_KEY / ABLINER_WEBHOOK_SECRET hazipo kwenye Railway)' : 'TeePay haijawekwa (TEEPAY_API_KEY haipo kwenye Railway)');
  }
  if (o.trigger === 'AUTO' && !cfg.autoPayout) return { skipped: 'OFF' as const };
  const row = await db.transaction(async (tx) => {
    const t = await target(tx, purpose, refId, o.lineMemberId);
    const g = await tx.query.vikundiGroups.findFirst({ where: eq(schema.vikundiGroups.id, t.groupId) });
    if (g?.status !== 'ACTIVE') throw badRequest('Kikundi kimesimamishwa');
    if (o.trigger === 'AUTO' && D(t.amount).gt(cfg.autoPayoutMax)) return null; // kiasi kikubwa: kinasubiri mfanyakazi wa Fedha
    if (o.trigger === 'AUTO') {
      // kikomo cha kila siku kwa kikundi (saa za Afrika Mashariki): zaidi ya hapo, mfanyakazi wa Fedha anaamua
      const [d] = (await tx.execute<{ t: string }>(sql`select coalesce(sum(amount), 0)::text as t from vikundi_payouts where group_id = ${t.groupId} and status <> 'FAILED'
        and created_at >= date_trunc('day', now() at time zone 'Africa/Dar_es_Salaam') at time zone 'Africa/Dar_es_Salaam'`)).rows;
      if (D(d.t).plus(t.amount).gt(cfg.groupDailyMax ?? 1_000_000)) return null;
    }
    const live = await tx.select({ id: PO.id }).from(PO).where(and(eq(PO.purpose, purpose), eq(PO.refId, refId),
      sql`coalesce(${PO.lineMemberId}, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(${o.lineMemberId ?? null}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`${PO.status} <> 'FAILED'`)).limit(1);
    if (live.length) throw conflict('Malipo haya tayari yanatumwa au yametumwa na mfumo');
    const [r] = await tx.insert(PO).values({ groupId: t.groupId, purpose, refId, lineMemberId: o.lineMemberId ?? null, name: t.name, phone: t.phone, amount: t.amount,
      feeFrom: cfg.payoutFeeFrom, provider, idempotencyKey: `cl_vkpo_${crypto.randomUUID()}`, trigger: o.trigger, userId: o.userId ?? null, statusDetail: t.label }).returning();
    return r;
  });
  if (!row) return { skipped: 'ABOVE_MAX' as const };
  return { payout: await quoteAndSend(row) };
}

async function quoteAndSend(row: Row): Promise<Row> {
  if (row.provider === 'ABLINER') return ablinerQuoteAndSend(row);
  const name = asciiText(row.name, 100) || 'Mwanachama CoopLink';
  const narration = asciiText(`CoopLink Vikundi ${PURPOSE_LABEL[row.purpose as PayoutPurpose]} ${row.statusDetail ?? ''}`, 120);
  // mpokeaji anapata kiasi kamili kilichoidhinishwa — hakuna kinachokatwa kwake
  const amount = D(row.amount);
  let q;
  try {
    q = (await quoteDisbursement(Number(toMinor(fmt2(amount))), name, row.phone, narration)).data;
  } catch (e) {
    return fail(row, `Bei ya kutuma haikupatikana: ${(e as Error).message}`); // hakuna pesa iliyotoka
  }
  const fee = D(fromMinor(q.total_minor)).minus(fromMinor(q.amount_minor));
  // kiasi kinachotumwa ni kile kile kilichoidhinishwa (TeePay haibadilishi kiasi)
  if (!D(fromMinor(q.amount_minor)).eq(amount)) return fail(row, 'Kiasi cha TeePay hakilingani na kilichoidhinishwa — hakuna kilichotumwa');
  if (row.feeFrom === 'GROUP') {
    // makato yanabebwa na kikundi: fedha za kikundi lazima zitoshe kiasi + ada (hakuna kutoa zaidi ya fedha za kikundi)
    const room = await groupRoom(row);
    if (D(room).lt(fee)) return fail(row, `Fedha za kikundi hazitoshi kulipa makato ya kutuma (TSh ${fmt2(fee)}); zinazopatikana TSh ${fmt2(room)}`);
  }
  const [sending] = await db.update(PO).set({ status: 'SENDING', quoteId: q.id, amount: fmt2(amount), fee: fmt2(fee), total: fromMinor(q.total_minor), updatedAt: new Date() })
    .where(and(eq(PO.id, row.id), eq(PO.status, 'QUOTING'))).returning();
  if (!sending) return (await db.query.vikundiPayouts.findFirst({ where: eq(PO.id, row.id) }))!;
  return send(sending);
}

/** Tuma (au rudia kwa key ileile). Jibu la 202, timeout au 5xx = matokeo hayajulikani (UNKNOWN), si kushindwa. */
async function send(row: Row): Promise<Row> {
  try {
    const r = await createDisbursement(row.quoteId!, row.idempotencyKey);
    const d = r.data;
    if (r.status === 202 && !d?.public_reference) return mark(row, { status: 'UNKNOWN', lastError: 'TeePay haijathibitisha bado (202)' });
    return apply(row, d.public_reference, d.status, d.status_detail);
  } catch (e) {
    const err = e as TeePayError;
    if (err instanceof TeePayError && err.permanent) {
      // 409 ya quote iliyoisha kwa key ambayo haikuwahi kutumwa = haikutumwa; makosa mengine ya 4xx pia hayakutuma pesa
      return fail(row, err.code === 'payout_not_authorized' ? 'Akaunti ya TeePay haijaruhusiwa kutuma pesa (payout_not_authorized) — wasiliana na TeePay' : err.message);
    }
    return mark(row, { status: 'UNKNOWN', lastError: err.message }); // itahakikiwa tena na kazi ya kila dakika chache
  }
}

// ---------------------------------------------------------------------
//  ABLINER (v2.17) — ukaguzi wote kabla pesa haijatoka:
//   1. kiasi ni shilingi kamili na si chini ya kiwango cha Abliner (TSh 5,000);
//   2. bei (preview) ya Abliner: kiasi kinachomfikia mpokeaji = kiasi kilichoidhinishwa, hakuna zaidi;
//   3. makato yanabebwa na kikundi: fedha za KIKUNDI HICHO lazima zitoshe kiasi + makato;
//   4. salio la akaunti ya Abliner lazima litoshe jumla itakayokatwa (salio hili halionyeshwi kwa vikundi);
//   5. kutuma kwa Idempotency-Key + reference ya kudumu; matokeo yasiyojulikana HAYARUDIWI kiotomatiki.
// ---------------------------------------------------------------------
async function ablinerQuoteAndSend(row: Row): Promise<Row> {
  const amount = D(row.amount);
  if (!amount.isInteger()) return fail(row, 'Abliner inatuma shilingi kamili tu — kiasi kina senti; lipa kwa mkono');
  if (amount.lt(ABLINER_MIN_PAYOUT)) return fail(row, `Kiasi ni chini ya kiwango cha chini cha Abliner (TSh ${ABLINER_MIN_PAYOUT}); lipa kwa mkono`);
  let q;
  try {
    q = await previewWithdrawal(amount.toNumber());
  } catch (e) {
    return fail(row, `Bei ya kutuma haikupatikana: ${(e as Error).message}`); // hakuna pesa iliyotoka
  }
  if (!D(q.amount).eq(amount)) return fail(row, 'Kiasi cha Abliner hakilingani na kilichoidhinishwa — hakuna kilichotumwa');
  const fee = D(q.fee), total = D(q.total);
  if (fee.lt(0) || !total.eq(amount.plus(fee))) return fail(row, 'Bei ya Abliner si sahihi (jumla ≠ kiasi + ada) — hakuna kilichotumwa');
  if (row.feeFrom === 'GROUP') {
    const room = await groupRoom(row);
    if (D(room).lt(fee)) return fail(row, `Fedha za kikundi hazitoshi kulipa makato ya kutuma (TSh ${fmt2(fee)}); zinazopatikana TSh ${fmt2(room)}`);
  }
  try {
    const bal = await ablinerBalance();
    if (D(bal).lt(total)) return fail(row, `Salio la akaunti ya Abliner halitoshi (linahitajika TSh ${fmt2(total)}) — ongeza salio au lipa kwa mkono`);
  } catch (e) {
    return fail(row, `Salio la Abliner halikusomeka: ${(e as Error).message}`);
  }
  const [sending] = await db.update(PO).set({ status: 'SENDING', amount: fmt2(amount), fee: fmt2(fee), total: fmt2(total), updatedAt: new Date() })
    .where(and(eq(PO.id, row.id), eq(PO.status, 'QUOTING'))).returning();
  if (!sending) return (await db.query.vikundiPayouts.findFirst({ where: eq(PO.id, row.id) }))!;
  try {
    const r = await createWithdrawal({ amount: amount.toNumber(), recipient: sending.phone, reference: sending.idempotencyKey }, sending.idempotencyKey);
    const t = r.data;
    if (!t?.id) return mark(sending, { status: 'UNKNOWN', lastError: 'Abliner haikurudisha kitambulisho cha muamala — inahakikiwa' });
    return apply(sending, t.id, t.status, t.message);
  } catch (e) {
    const err = e as AblinerError;
    // Makosa haya yanamaanisha ombi HALIKUTEKELEZWA (hakuna pesa iliyotoka): 400/401/402/403/404/422/429/503
    if (err instanceof AblinerError && [400, 401, 402, 403, 404, 422, 429, 503].includes(err.status)) {
      const why = err.code === 'insufficient_funds' ? 'Salio la Abliner halitoshi (insufficient_funds)'
        : err.code === 'daily_limit_exceeded' ? 'Kikomo cha siku cha Abliner kimefikiwa' : err.message;
      return fail(sending, `Abliner: ${why}`);
    }
    // 409 (request_in_progress / idempotency_conflict), 5xx, mtandao: huenda imetumwa — inahakikiwa, HAIRUDIWI
    return mark(sending, { status: 'UNKNOWN', lastError: err.message });
  }
}

/** Soma hali ya malipo ya Abliner. Haipatikani baada ya dakika 15 -> wafanyakazi wakague dashboard ya Abliner na kuthibitisha. */
async function ablinerSync(row: Row): Promise<Row> {
  let t;
  try {
    t = await findWithdrawal({ id: row.reference, key: row.idempotencyKey });
  } catch (e) {
    return mark(row, { lastError: (e as Error).message });
  }
  if (t) return apply(row, t.id, t.status, t.message);
  if (Date.now() - row.updatedAt.getTime() < LOST_AFTER_MS || row.status === 'SUCCEEDED') return row;
  const msg = 'Haijapatikana Abliner — kagua dashboard ya Abliner kisha thibitisha matokeo hapa';
  if (row.lastError === msg) return row; // tayari wamejulishwa
  const u = await mark(row, { status: 'UNKNOWN', lastError: msg });
  await alertStaff(row, 'hayajathibitishwa na Abliner. Kagua dashboard na uthibitishe kwenye Dawati la malipo');
  return u;
}

/** Fedha za kikundi zinazoweza kubeba makato (baada ya kiasi chenyewe, ambacho tayari kimehifadhiwa) */
async function groupRoom(row: Row) {
  const bal = await groupBalance(db, row.groupId);
  if (!bal.vicoba) return bal.available; // Friends & Family: salio − maombi yaliyoidhinishwa (kiasi hiki kimo)
  return row.purpose === 'LOAN' ? bal.vicoba.loanAvailable : bal.vicoba.socialAvailable;
}

async function mark(row: Row, set: Partial<Row>) {
  const [u] = await db.update(PO).set({ ...set, lastSyncedAt: new Date(), updatedAt: new Date() }).where(eq(PO.id, row.id)).returning();
  return u;
}

/** Hali kutoka kwa mtoa huduma -> rekodi yetu */
async function apply(row: Row, reference: string | undefined, rawStatus: string | undefined, detail?: string): Promise<Row> {
  const st = row.provider === 'ABLINER' ? ablinerStatus(rawStatus) : payoutStatus(rawStatus);
  if (String(rawStatus).toLowerCase() === 'reversed' && row.status === 'SUCCEEDED') return reverse(row, reference);
  if (row.status === 'SUCCEEDED' || row.status === 'FAILED') return row; // hali ya mwisho haibadilishwi (isipokuwa reversed)
  if (st === 'SUCCEEDED') return complete(row, reference ?? row.reference ?? '');
  if (st === 'FAILED') return fail(row, `${plabel(row)}: ${rawStatus}${detail ? ` (${detail})` : ''}`, reference);
  return mark(row, { status: 'PENDING', reference: reference ?? row.reference, lastError: null });
}

/** Mtoa huduma amethibitisha: kitu kinawekwa "Imelipwa" kwa kumbukumbu yake; SMS zinatumwa kama kwa malipo ya mkono */
async function complete(row: Row, reference: string, by?: { userId: string; note: string }): Promise<Row> {
  const ref = `${row.provider ?? 'TEEPAY'} ${reference}`.trim();
  const how = by ? by.note : `Imetumwa na mfumo kupitia ${plabel(row)}`;
  let note: string | null = null;
  const u = await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from vikundi_payouts where id = ${row.id} for update`);
    const cur = (await tx.query.vikundiPayouts.findFirst({ where: eq(PO.id, row.id) }))!;
    if (cur.status === 'SUCCEEDED') return cur;
    const [x] = await tx.update(PO).set({ status: 'SUCCEEDED', reference: reference || cur.reference, completedAt: new Date(), lastError: null, lastSyncedAt: new Date(), updatedAt: new Date() })
      .where(eq(PO.id, row.id)).returning();
    try {
      await tx.execute(sql`savepoint vkpo`);
      if (row.purpose === 'EXPENSE') await markExpensePaid(tx, row.refId, { method: 'MOBILE_MONEY', reference: ref, note: how, userId: by?.userId ?? row.userId, viaPayoutId: row.id });
      else if (row.purpose === 'LOAN') await markLoanDisbursed(row.refId, { method: 'MOBILE_MONEY', reference: ref, userId: by?.userId ?? row.userId, viaPayoutId: row.id }, tx);
      else await markShareoutLinePaid(row.refId, row.lineMemberId!, { method: 'MOBILE_MONEY', reference: ref, viaPayoutId: row.id }, tx);
      await tx.execute(sql`release savepoint vkpo`);
    } catch (e) {
      // pesa imeshatoka: rekodi inabaki SUCCEEDED; wafanyakazi wanajulishwa warekebishe kwa mkono
      await tx.execute(sql`rollback to savepoint vkpo`);
      note = (e as Error).message;
      await tx.update(PO).set({ lastError: `Imetumwa lakini haikuwekwa kwenye rekodi: ${note}` }).where(eq(PO.id, row.id));
    }
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_PAYOUT_SENT', entity: 'VikundiPayout', entityId: row.id, userId: by?.userId ?? row.userId,
      after: { purpose: row.purpose, refId: row.refId, amount: row.amount, fee: row.fee, reference, trigger: row.trigger, provider: row.provider, confirmedBy: by ? 'STAFF' : 'PROVIDER' } });
    return x;
  });
  scheduleFlush(300);
  if (note) await alertStaff(row, `imetumwa (${plabel(row)} ${reference}) lakini rekodi haikukamilika: ${note}`);
  return u;
}

async function fail(row: Row, message: string, reference?: string): Promise<Row> {
  const u = await mark(row, { status: 'FAILED', lastError: message.slice(0, 500), reference: reference ?? row.reference });
  await db.insert(schema.auditLogs).values({ action: 'VIKUNDI_PAYOUT_FAILED', entity: 'VikundiPayout', entityId: row.id, userId: row.userId, after: { purpose: row.purpose, refId: row.refId, amount: row.amount, message } });
  await alertStaff(row, `yameshindwa: ${message.slice(0, 60)}. Lipa kwenye Dawati la malipo`);
  return u;
}

/** Mtoa huduma amerudisha pesa (reversed) baada ya kufanikiwa: kitu kinarudi kwenye Dawati la malipo */
async function reverse(row: Row, reference?: string): Promise<Row> {
  const u = await db.transaction(async (tx) => {
    const [x] = await tx.update(PO).set({ status: 'FAILED', statusDetail: 'REVERSED', lastError: `${plabel(row)} imerudisha malipo (reversed)`, updatedAt: new Date() }).where(eq(PO.id, row.id)).returning();
    if (row.purpose === 'EXPENSE') await tx.update(schema.vikundiExpenses).set({ status: 'APPROVED', paidAt: null, paidRef: null, paidMethod: null }).where(and(eq(schema.vikundiExpenses.id, row.refId), eq(schema.vikundiExpenses.status, 'PAID')));
    else if (row.purpose === 'LOAN') await tx.update(schema.vikundiLoans).set({ status: 'APPROVED', disbursedAt: null, disbursedRef: null, dueDate: null })
      .where(and(eq(schema.vikundiLoans.id, row.refId), eq(schema.vikundiLoans.status, 'DISBURSED'), sql`${schema.vikundiLoans.paid} = 0`));
    else {
      const s = await tx.query.vikundiShareouts.findFirst({ where: eq(schema.vikundiShareouts.id, row.refId) });
      const lines = ((s?.lines as { memberId: string; paidAt: string | null; paidRef: string | null }[]) ?? []).map((l) => (l.memberId === row.lineMemberId ? { ...l, paidAt: null, paidRef: null } : l));
      if (s) await tx.update(schema.vikundiShareouts).set({ lines, status: 'APPROVED', paidAt: null }).where(eq(schema.vikundiShareouts.id, s.id));
    }
    await tx.insert(schema.auditLogs).values({ action: 'VIKUNDI_PAYOUT_REVERSED', entity: 'VikundiPayout', entityId: row.id, after: { purpose: row.purpose, refId: row.refId, reference } });
    return x;
  });
  await alertStaff(row, `yamerudishwa na ${plabel(row)} (reversed). Yamerudi kwenye Dawati la malipo`);
  return u;
}

async function alertStaff(row: Row, what: string) {
  const staff = await staffWith('vikundi.payout');
  if (!staff.length) return;
  const text = `CoopLink Vikundi: Malipo ya ${PURPOSE_LABEL[row.purpose as PayoutPurpose].toLowerCase()} ${tsh(row.amount)} kwa ${row.name.split(' ')[0]} ${local(row.phone)} ${what}`;
  await enqueue(db, staff.map((u) => ({ kind: 'STAFF_ALERT' as const, phone: u.phone, userId: u.id, text, referenceType: 'VikundiPayout', referenceId: row.id })));
  scheduleFlush(300);
}

/** Soma tena hali kutoka TeePay (webhook, kazi ya kila dakika, au mfanyakazi) */
export async function syncPayout(id: string) {
  const row = await db.query.vikundiPayouts.findFirst({ where: eq(PO.id, id) });
  if (!row) throw notFound('Malipo');
  if (row.status === 'FAILED') return row;
  if (row.status === 'QUOTING') {
    // quote haikukamilika (mf. seva ilizimika): hakuna kilichotumwa
    if (Date.now() - row.createdAt.getTime() > 5 * 60_000) return fail(row, 'Ombi la bei halikukamilika — hakuna pesa iliyotumwa');
    return row;
  }
  if (row.provider === 'ABLINER') return ablinerSync(row);
  if (row.reference) {
    try {
      const d = (await getDisbursement(row.reference)).data;
      return apply(row, d.public_reference ?? row.reference, d.status, d.status_detail);
    } catch (e) {
      return mark(row, { lastError: (e as Error).message });
    }
  }
  // SENDING / UNKNOWN bila kumbukumbu: rudia kwa key ileile (TeePay inarudisha malipo ya awali kama yalitumwa)
  return send(row);
}

export async function syncPayoutByReference(reference: string) {
  const row = await db.query.vikundiPayouts.findFirst({ where: and(eq(PO.reference, reference), eq(PO.provider, 'TEEPAY')) });
  return row ? syncPayout(row.id) : null;
}

/**
 * Webhook ya Abliner (withdrawal.* au transaction.* ya kutuma): tafuta malipo yetu kwa id ya Abliner au reference yetu,
 * kisha SOMA TENA hali kutoka Abliner (hatutegemei payload peke yake). Inarudisha null kama si malipo ya vikundi.
 */
export async function syncAblinerPayoutWebhook(data: { id?: string; reference?: string; customer_reference?: string } | undefined) {
  if (!data) return null;
  const keys = [data.reference, data.customer_reference].filter((x): x is string => !!x && x.startsWith('cl_vkpo_'));
  const row = (keys.length ? await db.query.vikundiPayouts.findFirst({ where: and(eq(PO.provider, 'ABLINER'), inArray(PO.idempotencyKey, keys)) }) : undefined)
    ?? (data.id ? await db.query.vikundiPayouts.findFirst({ where: and(eq(PO.provider, 'ABLINER'), eq(PO.reference, String(data.id))) }) : undefined);
  if (!row) return null;
  if (row.status === 'FAILED') {
    // ULINZI: malipo tuliyoyaweka "yameshindwa" lakini Abliner inasema yametumwa — yarekodi, au wajulishe wafanyakazi mara moja
    const t = await findWithdrawal({ id: row.reference ?? (data.id ? String(data.id) : null), key: row.idempotencyKey });
    if (t && ablinerStatus(t.status) === 'SUCCEEDED') {
      try {
        return await complete({ ...row, status: 'SENDING' }, t.id);
      } catch {
        await alertStaff(row, `YALIYOWEKWA KUSHINDWA yametumwa na Abliner (${t.id}). Huenda yamelipwa mara mbili — kagua sasa`);
      }
    }
    return row;
  }
  if (!row.reference && data.id) await db.update(PO).set({ reference: String(data.id) }).where(eq(PO.id, row.id));
  return syncPayout(row.id);
}

/**
 * Mfanyakazi wa Fedha anathibitisha matokeo ya malipo ambayo mtoa huduma hajathibitisha (baada ya kukagua dashboard yake).
 * ULINZI: inaruhusiwa tu kwa malipo yasiyo na hali ya mwisho na yaliyokaa zaidi ya dakika 15; kabla ya kuthibitisha,
 * mfumo unasoma tena kwa mtoa huduma — akitoa hali ya mwisho, hiyo ndiyo inayotumika, si ya mfanyakazi.
 */
export async function resolvePayout(id: string, o: { outcome: 'SUCCEEDED' | 'FAILED'; reference?: string; note: string; userId: string }) {
  let row = await db.query.vikundiPayouts.findFirst({ where: eq(PO.id, id) });
  if (!row) throw notFound('Malipo');
  if (!['SENDING', 'PENDING', 'UNKNOWN'].includes(row.status)) throw conflict('Malipo haya tayari yana hali ya mwisho');
  if (Date.now() - row.updatedAt.getTime() < LOST_AFTER_MS && Date.now() - row.createdAt.getTime() < LOST_AFTER_MS) {
    throw conflict('Subiri angalau dakika 15 — mfumo bado unahakiki na mtoa huduma');
  }
  row = await syncPayout(row.id);
  if (row.status === 'SUCCEEDED' || row.status === 'FAILED') {
    if (row.status !== o.outcome) throw conflict(`${plabel(row)} imeripoti "${row.status === 'SUCCEEDED' ? 'imetumwa' : 'imeshindwa'}" — uthibitisho wako haukutumika`);
    return row;
  }
  if (o.outcome === 'SUCCEEDED') {
    if (!o.reference?.trim()) throw badRequest('Weka kumbukumbu ya muamala kutoka dashboard ya mtoa huduma');
    return complete(row, o.reference.trim(), { userId: o.userId, note: `Imethibitishwa na mfanyakazi: ${o.note}`.slice(0, 300) });
  }
  return fail(row, `Imethibitishwa na mfanyakazi kuwa haikutumwa: ${o.note}`.slice(0, 400));
}

/** Kazi ya kila dakika chache: malipo ambayo matokeo yake hayajajulikana */
export async function runPayoutSweep() {
  if (!teepayConfig().enabled && !ablinerConfig().enabled) return 0;
  const rows = await db.select({ id: PO.id }).from(PO).where(and(inArray(PO.status, ['QUOTING', 'SENDING', 'PENDING', 'UNKNOWN']), sql`${PO.updatedAt} < now() - interval '1 minute'`)).limit(50);
  for (const r of rows) await syncPayout(r.id).catch((e) => console.error('[vikundi-payout] sync:', (e as Error).message));
  return rows.length;
}

/** Baada ya idhini ya mwisho: tuma chenyewe (makosa hayasimamishi ombi — linabaki kwenye Dawati la malipo) */
export function autoPayout(purpose: PayoutPurpose, refId: string, lineMemberId?: string) {
  void startPayout(purpose, refId, { trigger: 'AUTO', lineMemberId }).catch((e) => console.error(`[vikundi-payout] ${purpose} ${refId}:`, (e as Error).message));
}

/** Malipo ya karibuni ya vitu vilivyo kwenye Dawati la malipo (kuonyesha hali: inatumwa / imeshindwa na sababu) */
export async function latestPayouts(keys: { purpose: PayoutPurpose; refId: string; lineMemberId?: string | null }[]) {
  if (!keys.length) return [] as Row[];
  const ids = [...new Set(keys.map((k) => k.refId))];
  return db.select().from(PO).where(inArray(PO.refId, ids)).orderBy(sql`${PO.createdAt} desc`);
}

