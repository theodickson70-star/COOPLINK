// =====================================================================
//  MALIPO KWA SIMU (mobile money push) — sehemu ya pamoja kwa watoa huduma wawili (TeePay, Abliner).
//  Inatumiwa na ada za CoopLink (lib/fees) na COOPLINK VIKUNDI (lib/vikundi). Kila mtumiaji ana meza yake
//  ya maombi na anarekodi malipo yake mwenyewe; hapa ni kujenga ombi, kulituma na kusoma hali yake tu.
//  Kanuni: malipo yanarekodiwa tu mtoa huduma akisema "succeeded" — ombi la malipo pekee SI malipo.
// =====================================================================
import { D, fmt2 } from './money';
import { getSetting } from './settings';
import { createCollection, fromMinor, getCollection, teepayConfig, TeePayError, toMinor, type Collection, type CollectionCreate } from './teepay';
import { ablinerConfig, ablinerStatus, createDeposit, findDeposit, type AblinerTxn, type DepositCreate } from './abliner';

export type Provider = 'TEEPAY' | 'ABLINER';
export const PROVIDER_NAME: Record<Provider, string> = { TEEPAY: 'TeePay', ABLINER: 'Abliner' };
export const enabledOf = (p: Provider) => (p === 'TEEPAY' ? teepayConfig().enabled : ablinerConfig().enabled);
export const anyProvider = () => teepayConfig().enabled || ablinerConfig().enabled;

/** Hali ya muamala kwa mtoa huduma, kwa umbo moja */
export interface Remote { id?: string; reference?: string; status: 'SUCCEEDED' | 'FAILED' | 'PENDING'; detail?: string; amount?: string; channel?: string; providerFee?: string }

export const fromCollection = (c: Collection): Remote => ({
  id: c.id, reference: c.public_reference, detail: c.status_detail, channel: c.channel ?? c.method,
  status: c.status === 'succeeded' ? 'SUCCEEDED' : c.status === 'failed' ? 'FAILED' : 'PENDING',
  amount: c.money?.amount_minor ? fromMinor(c.money.amount_minor) : undefined,
  providerFee: c.fee?.amount_minor ? fromMinor(c.fee.amount_minor) : undefined,
});
export const fromAbliner = (t: AblinerTxn): Remote => ({
  id: t.id, reference: t.reference, status: ablinerStatus(t.status), channel: t.method,
  amount: t.amount != null ? fmt2(t.amount) : t.amount_cents != null ? fmt2(D(t.amount_cents).dividedBy(100)) : undefined,
  detail: ablinerStatus(t.status) === 'FAILED' ? String(t.status) : undefined,
});

/** Herufi za kawaida tu (watoa huduma wanakataa baadhi ya alama) */
export const asciiText = (s: string, max: number) =>
  s.normalize('NFKD').replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

export interface Payer { phone: string; name: string; email: string }

/** Ombi kwa umbo la mtoa huduma husika. key = Idempotency-Key (pia reference yetu kwa Abliner). */
export function buildRequest(provider: Provider, amount: string, payer: Payer, description: string, key: string) {
  return provider === 'ABLINER'
    ? ({ amount: Number(D(amount).toFixed(0)), method: 'mobile', currency: 'TZS', phone: payer.phone, reference: key } satisfies DepositCreate)
    : ({
      money: { amount_minor: toMinor(amount), currency: 'TZS' },
      customer: { country: 'TZ', phone: `+${payer.phone}`, name: asciiText(payer.name, 120), email: payer.email.trim().toLowerCase() },
      description: asciiText(description, 240),
    } satisfies CollectionCreate);
}

/** Mpangilio wa njia kwa mipangilio ya Owner. Njia iliyoshindwa yenyewe (au push isiyofika) ndani ya dakika 30 inawekwa mwisho. */
export async function providerOrder(last?: { provider: string; status: string; lastError: string | null; statusDetail: string | null; abandonedAt: Date | null; createdAt: Date } | null, primary?: Provider): Promise<Provider[]> {
  const first = primary ?? ((await getSetting('fees')).primaryProvider === 'ABLINER' ? 'ABLINER' : 'TEEPAY');
  let order: Provider[] = first === 'ABLINER' ? ['ABLINER', 'TEEPAY'] : ['TEEPAY', 'ABLINER'];
  order = order.filter(enabledOf);
  if (order.length > 1 && last && last.provider === order[0] && ((last.status === 'FAILED' && !!last.lastError && !last.statusDetail) || last.abandonedAt) && Date.now() - last.createdAt.getTime() < 30 * 60_000) order.reverse();
  return order;
}

export type SendResult =
  | { ok: true; remote: Remote }
  | { ok: false; definitive: boolean; failed: boolean; message: string };

/** Tuma ombi kwa mtoa huduma. definitive = amekataa waziwazi (inaruhusu kuhamia njia nyingine). */
export async function sendRemote(provider: Provider, request: unknown, key: string): Promise<SendResult> {
  try {
    const remote = provider === 'ABLINER'
      ? fromAbliner((await createDeposit(request as DepositCreate, key)).data)
      : fromCollection((await createCollection(request as CollectionCreate, key)).data);
    return { ok: true, remote };
  } catch (e) {
    const err = e as TeePayError;
    const isProv = err instanceof TeePayError;
    const code = isProv ? err.code : 'error';
    const stillOpen = ['idempotency_conflict', 'request_in_progress'].includes(code);
    const definitive = isProv && !stillOpen && code !== 'ussd_session_busy' && ((err.status >= 400 && err.status < 500) || code === 'not_configured');
    const failed = isProv && !stillOpen && (definitive || code === 'ussd_session_busy');
    const message = `${PROVIDER_NAME[provider] ?? provider}: ${code}: ${err.message}${isProv && err.requestId ? ` (request_id ${err.requestId})` : ''}`.slice(0, 600);
    return { ok: false, definitive, failed, message };
  }
}

/** Soma hali ya ombi kwa mtoa huduma wake. */
export async function readRemote(provider: string, key: string, reference: string | null): Promise<Remote | null> {
  if (provider === 'ABLINER') { const t = await findDeposit(key); return t ? fromAbliner(t) : null; }
  if (!reference) return null;
  return fromCollection((await getCollection(reference)).data);
}
