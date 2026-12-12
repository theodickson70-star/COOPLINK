// =====================================================================
//  Abliner (https://abliner.net/docs) — njia ya PILI ya malipo ya ada za CoopLink kwa simu (USSD push).
//  Siri zinasomwa kwenye environment TU. Kiasi ni shilingi kamili (si senti).
//  Kila POST /deposits inasainiwa: hex(HMAC-SHA256(whsec, `${ts}.${body}`)) — body inatumwa NENO KWA NENO.
// =====================================================================
import crypto from 'node:crypto';
import { TeePayError } from './teepay';

export function ablinerConfig() {
  const apiKey = process.env.ABLINER_API_KEY?.trim() || undefined;
  const webhookSecret = process.env.ABLINER_WEBHOOK_SECRET?.trim() || undefined;
  const baseUrl = (process.env.ABLINER_BASE_URL?.trim() || 'https://abliner.net/api/v1').replace(/\/+$/, '');
  // Deposits zinahitaji saini, kwa hiyo bila siri ya webhook Abliner haiwezi kupokea malipo
  return { apiKey, webhookSecret, baseUrl, enabled: !!apiKey && !!webhookSecret };
}

/** Makosa ya Abliner yanatumia umbo lilelile la makosa ya mtoa huduma (status, code, permanent). */
export class AblinerError extends TeePayError {}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const cfg = ablinerConfig();
  if (!cfg.apiKey) throw new AblinerError(503, 'not_configured', 'Abliner haijawashwa (ABLINER_API_KEY haipo)');
  const raw = body !== undefined ? JSON.stringify(body) : undefined;
  const sign: Record<string, string> = {};
  if (raw !== undefined && cfg.webhookSecret) {
    const ts = Math.floor(Date.now() / 1000).toString();
    sign['x-abliner-timestamp'] = ts;
    sign['x-abliner-signature'] = crypto.createHmac('sha256', cfg.webhookSecret).update(`${ts}.${raw}`).digest('hex');
  }
  let r: Response;
  try {
    r = await fetch(cfg.baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        Accept: 'application/json',
        ...(raw !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
        ...sign,
        ...extraHeaders,
      },
      body: raw,
      signal: AbortSignal.timeout(25_000),
    });
  } catch (e) {
    throw new AblinerError(599, 'network_error', `Imeshindikana kuwasiliana na Abliner: ${(e as Error).message}`);
  }
  const text = await r.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* si JSON */ }
  if (!r.ok) {
    const err = json?.error && typeof json.error === 'object' ? json.error : json ?? {};
    const code = String(err.code ?? json?.code ?? 'error');
    const extra = [err.field ? `field=${err.field}` : '', err.errors ? JSON.stringify(err.errors).slice(0, 300) : ''].filter(Boolean).join(' ');
    console.warn(`[abliner] ${method} ${path.split('?')[0]} -> ${r.status} ${code}${extra ? ' ' + extra : ''}`);
    throw new AblinerError(r.status, code, `${String(err.message ?? json?.message ?? `Abliner HTTP ${r.status}`)}${extra ? ` (${extra})` : ''}`, err.transaction_id ?? json?.transaction_id);
  }
  return { status: r.status, data: json as T };
}

export interface DepositCreate { amount: number; method: 'mobile'; currency: 'TZS'; phone: string; reference: string }
export interface AblinerTxn {
  id: string; type?: string; status: string; recipient?: string; amount?: number; amount_cents?: number; currency?: string;
  reference?: string; customer_reference?: string; provider_reference?: string; method?: string; message?: string;
}
const unwrap = <T>(j: any): T => (j && typeof j === 'object' && 'data' in j ? j.data : j) as T;

/** Push ya USSD. Idempotency-Key ileile ndani ya saa 24 inarudisha muamala uleule bila push mpya. */
export async function createDeposit(body: DepositCreate, idempotencyKey: string) {
  const r = await request<unknown>('POST', '/deposits', body, { 'Idempotency-Key': idempotencyKey });
  return { status: r.status, data: unwrap<AblinerTxn>(r.data) };
}

/** Tafuta muamala kwa kichujio (kama ilivyokuwa kwa deposits). */
async function findTransaction(filter: 'idempotency_key', value: string): Promise<AblinerTxn | null> {
  const r = await request<unknown>('GET', `/transactions?limit=5&${filter}=${encodeURIComponent(value)}`);
  const d = unwrap<unknown>(r.data);
  const list = (Array.isArray(d) ? d : Array.isArray((d as any)?.transactions) ? (d as any).transactions : Array.isArray((d as any)?.items) ? (d as any).items : []) as AblinerTxn[];
  // kichujio kisipotumika na Abliner, hakikisha muamala uliorudishwa ndio wenyewe
  return list[0] ?? null;
}

/** Tafuta muamala kwa Idempotency-Key (Abliner hawana endpoint ya hali moja kwa moja). */
export async function findDeposit(idempotencyKey: string): Promise<AblinerTxn | null> {
  return findTransaction('idempotency_key', idempotencyKey);
}

// ---------------------------------------------------------------------
//  KUTUMA PESA (Disbursements / withdrawals) — v2.17
//  Pesa zinatoka kwenye salio la Abliner (TZS). Kiasi ni shilingi kamili; kiwango cha chini TSh 5,000.
// ---------------------------------------------------------------------
export const ABLINER_MIN_PAYOUT = 5000;

/** Salio la TZS la akaunti ya Abliner (kwa wafanyakazi wa CoopLink TU — halionyeshwi kwa vikundi). */
export async function ablinerBalance(): Promise<number> {
  const r = await request<unknown>('GET', '/balance');
  const d = unwrap<{ balance?: number; balances?: Record<string, number> }>(r.data);
  const v = d?.balances?.TZS ?? d?.balance;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new AblinerError(502, 'bad_response', 'Abliner haikurudisha salio');
  return v;
}

/** Bei ya kutuma (haisogezi pesa): kiasi, ada, na jumla itakayokatwa kwenye salio. */
export async function previewWithdrawal(amount: number) {
  const r = await request<unknown>('GET', `/withdrawals/preview?method=mobile&amount=${encodeURIComponent(String(amount))}`);
  const d = unwrap<{ amount_tzs?: number; fee_tzs?: number; total_debited_tzs?: number }>(r.data);
  if (typeof d?.amount_tzs !== 'number' || typeof d?.fee_tzs !== 'number' || typeof d?.total_debited_tzs !== 'number') {
    throw new AblinerError(502, 'bad_response', 'Abliner haikurudisha bei ya kutuma');
  }
  return { amount: d.amount_tzs, fee: d.fee_tzs, total: d.total_debited_tzs };
}

/** Tuma pesa kwa simu. reference = kitambulisho chetu cha kudumu (hutumika kutafuta muamala tena). */
export async function createWithdrawal(body: { amount: number; recipient: string; reference: string }, idempotencyKey: string) {
  const r = await request<unknown>('POST', '/withdrawals', { amount: body.amount, method: 'mobile', currency: 'TZS', recipient: body.recipient, reference: body.reference },
    { 'Idempotency-Key': idempotencyKey });
  return { status: r.status, data: unwrap<AblinerTxn>(r.data) };
}

/** Tafuta muamala wa kutuma: kwa id ya Abliner kama tunayo, vinginevyo kwa key / reference yetu. */
//  ULINZI: muamala unakubaliwa TU ukiwa wenyewe hasa (id ileile, au reference yetu ileile) — kichujio kikipuuzwa na
//  Abliner na kurudisha miamala mingine, hatuchukui muamala usiohusika.
export async function findWithdrawal(o: { id?: string | null; key: string }): Promise<AblinerTxn | null> {
  const mine = (t: AblinerTxn) => (o.id && t.id === o.id) || t.reference === o.key || t.customer_reference === o.key;
  for (const [f, v] of [['id', o.id], ['idempotency_key', o.key], ['customer_reference', o.key]] as const) {
    if (!v) continue;
    const r = await request<unknown>('GET', `/transactions?limit=5&${f}=${encodeURIComponent(v)}`);
    const d = unwrap<unknown>(r.data);
    const list = (Array.isArray(d) ? d : Array.isArray((d as any)?.transactions) ? (d as any).transactions : Array.isArray((d as any)?.items) ? (d as any).items : []) as AblinerTxn[];
    const t = list.find(mine);
    if (t) return t;
  }
  return null;
}

/** Hali ya Abliner -> hali yetu */
export const ablinerStatus = (s?: string): 'SUCCEEDED' | 'FAILED' | 'PENDING' =>
  ['completed', 'success', 'successful', 'succeeded', 'paid'].includes(String(s).toLowerCase()) ? 'SUCCEEDED'
    : ['failed', 'cancelled', 'canceled', 'expired', 'rejected', 'reversed'].includes(String(s).toLowerCase()) ? 'FAILED' : 'PENDING';

/** Webhook: hex(HMAC-SHA256(whsec, `${timestamp}.${rawBody}`)), ndani ya dakika 5 (inakubali pia "v1=" mbele). */
export function verifyAblinerSignature(rawBody: Buffer, timestamp: string | undefined, signature: string | undefined, secret: string, nowMs = Date.now()) {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  const got = signature.trim().toLowerCase().replace(/^(v1=|sha256=)/, '');
  const a = Buffer.from(expected), b = Buffer.from(got);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Name Lookup: jina lililosajiliwa kwenye mobile money la namba hii. null = halijapatikana (404 name_not_found). */
export async function lookupName(phone: string): Promise<{ phone: string; name: string; network?: string } | null> {
  try {
    const r = await request<unknown>('GET', `/lookup?phone=${encodeURIComponent(phone)}`);
    const d = unwrap<{ phone?: string; name?: string; network?: string }>(r.data);
    return d?.name ? { phone: d.phone ?? phone, name: String(d.name), network: d.network } : null;
  } catch (e) {
    if (e instanceof AblinerError && (e.status === 404 || e.code === 'name_not_found')) return null;
    throw e;
  }
}
