// =====================================================================
//  v2.10: MITIRIRIKO YA KAZI — "ukitoka hapa unaenda wapi".
//  Chanzo kimoja cha hatua za kazi kuu za chama. Kinatumiwa na ukanda wa "Njia ya kazi"
//  (juu ya kila ukurasa husika) na ukurasa wa "Mtiririko wa kazi" (/mtiririko).
//  Idadi (count) zinatoka GET /workspace/flow — hakuna takwimu zilizoandikwa kwa mkono.
// =====================================================================
import type { AmcosPermission } from './auth';

export type FlowCountKey =
  | 'membersPending' | 'stockPending' | 'issuesPending' | 'issuesToHand' | 'purchasesPending' | 'purchasesToReceive'
  | 'marketsOpen' | 'settlementsDraft' | 'settlementsUnpaid' | 'batchesPending' | 'batchesToPay'
  | 'txnsPending' | 'txnsToPost' | 'approvalsPending';
export type FlowCounts = Partial<Record<FlowCountKey, number>>;

export interface FlowStep {
  key: string;
  label: string;          // jina fupi la hatua
  what: string;           // nini kinafanyika hapa (sentensi moja)
  who: string;            // nani anafanya (cheo)
  to: string;             // ukurasa wa hatua hii
  perm: AmcosPermission[]; // anayeweza kufanya hatua hii (mojawapo)
  count?: FlowCountKey;   // idadi ya vinavyosubiri hatua hii
  countLabel?: string;    // mf. "{n} zinasubiri"
  match?: string[];
  inMarket?: 'settle' | 'pay'; // ukiwa ndani ya soko, kiungo kinafungua kichupo hiki cha soko hilohilo       // kurasa zinazohesabika kuwa hatua hii (chaguo-msingi: [to])
}
export interface Flow { key: string; title: string; icon: 'inputs' | 'leaf' | 'receipt' | 'cart'; goal: string; steps: FlowStep[] }

export const FLOWS: Flow[] = [
  {
    key: 'inputs', title: 'Pembejeo kwa mkulima', icon: 'inputs',
    goal: 'Mkulima anasajiliwa, anapewa pembejeo kwa mkopo, na deni linaingia kwenye kumbukumbu zake.',
    steps: [
      { key: 'register', label: 'Sajili mkulima', who: 'Storekeeper', to: '/members/new', perm: ['members.write'], match: ['/members/new', '/members', '/members/import'],
        what: 'Jaza taarifa za mkulima, kitambulisho na namba ya malipo.' },
      { key: 'confirm', label: 'Thibitisha usajili', who: 'Meneja', to: '/approvals', perm: ['members.approve'], count: 'membersPending', countLabel: '{n} wanasubiri',
        what: 'Meneja anakagua na kuthibitisha mkulima mpya kabla ya kupewa pembejeo.' },
      { key: 'stock', label: 'Pokea mzigo stoo', who: 'Storekeeper', to: '/inputs', perm: ['stock.receive'], count: 'stockPending', countLabel: '{n} zinasubiri idhini',
        what: 'Mzigo wa mbolea/mbegu/dawa unaingizwa stoo; Meneja anaidhinisha.' },
      { key: 'request', label: 'Omba pembejeo', who: 'Storekeeper', to: '/input-issues/new', perm: ['issues.request'],
        what: 'Chagua mkulima, pembejeo na idadi, kisha tuma ombi.' },
      { key: 'approve', label: 'Idhini ya Meneja', who: 'Meneja', to: '/approvals', perm: ['approvals.decide'], count: 'issuesPending', countLabel: '{n} zinasubiri',
        what: 'Meneja anaidhinisha ombi — stoo inapungua na deni linaingia kwa mkulima.' },
      { key: 'handover', label: 'Kabidhi mzigo', who: 'Storekeeper', to: '/input-issues', perm: ['issues.request'], count: 'issuesToHand', countLabel: '{n} hazijakabidhiwa',
        what: 'Mkulima anapokea mzigo kwa OTP kwenye simu yake; anapata SMS ya uthibitisho.', match: ['/input-issues', '/input-issues/:id'] },
      { key: 'debt', label: 'Madeni na salio', who: 'Wote', to: '/balances', perm: ['ledger.read'],
        what: 'Deni la mkulima linaonekana hapa na litakatwa kwenye mauzo ya tumbaku.' },
    ],
  },
  {
    key: 'sales', title: 'Mauzo ya tumbaku', icon: 'leaf',
    goal: 'Tumbaku inauzwa sokoni, mkulima anakatwa deni na makato, kisha analipwa salio lake.',
    steps: [
      { key: 'prices', label: 'Bei na makato', who: 'Mhasibu', to: '/sales?tab=grades', perm: ['sales.manage'],
        what: 'Weka bei za madaraja na kanuni za makato za msimu (mara moja kwa msimu).' },
      { key: 'market', label: 'Soko na mabelo', who: 'Mhasibu', to: '/sales', perm: ['sales.manage'], count: 'marketsOpen', countLabel: '{n} wazi', match: ['/sales', '/sales/markets/:id'],
        what: 'Fungua soko, ingiza mabelo ya kila mkulima (kilo na daraja), kisha funga soko.' },
      { key: 'settle', label: 'Hesabu ya wakulima', who: 'Mhasibu', to: '/sales', perm: ['sales.manage'], count: 'settlementsDraft', countLabel: '{n} zinasubiri idhini', match: ['/sales/settlements/:id', '/sales/markets/:id?tab=settle'], inMarket: 'settle',
        what: 'Ndani ya soko: kichupo "Hesabu" kinapiga mapato, makato na deni la kila mkulima.' },
      { key: 'approve', label: 'Idhini ya Meneja', who: 'Meneja', to: '/approvals', perm: ['approvals.decide'], count: 'settlementsDraft', countLabel: '{n} zinasubiri',
        what: 'Meneja anakagua hesabu na kuidhinisha.' },
      { key: 'pay', label: 'Lipa wakulima', who: 'Mhasibu', to: '/sales', perm: ['sales.manage'], count: 'batchesToPay', countLabel: '{n} tayari kulipwa', match: ['/sales/batches/:id', '/sales/markets/:id?tab=pay'], inMarket: 'pay',
        what: 'Ndani ya soko: kichupo "Malipo" kinaandaa orodha ya malipo (simu/benki/taslimu).' },
      { key: 'buyer', label: 'Malipo ya mnunuzi', who: 'Mhasibu', to: '/sales?tab=buyers', perm: ['finance.record'],
        what: 'Rekodi fedha zilizolipwa na kampuni ya tumbaku kwa kila soko.' },
    ],
  },
  {
    key: 'finance', title: 'Fedha za chama', icon: 'receipt',
    goal: 'Kila shilingi inaandaliwa na Mhasibu, inaidhinishwa na Meneja, kisha inakamilishwa na kuonekana kwenye ripoti.',
    steps: [
      { key: 'draft', label: 'Andaa muamala', who: 'Mhasibu', to: '/finance', perm: ['finance.record'],
        what: 'Mapato, matumizi au malipo — weka kiasi, akaunti na sababu.', match: ['/finance', '/vouchers/:id'] },
      { key: 'approve', label: 'Idhini ya Meneja', who: 'Meneja', to: '/approvals', perm: ['approvals.decide'], count: 'txnsPending', countLabel: '{n} zinasubiri',
        what: 'Meneja anaidhinisha matumizi kabla fedha hazijatoka.' },
      { key: 'post', label: 'Kamilisha malipo', who: 'Mhasibu', to: '/finance', match: [], perm: ['finance.post'], count: 'txnsToPost', countLabel: '{n} tayari kulipwa',
        what: 'Fedha zikishatoka, kamilisha muamala — unaingia kwenye daftari kuu.' },
      { key: 'reports', label: 'Ripoti', who: 'Meneja na Mhasibu', to: '/accounting/reports', perm: ['accounting.read'],
        what: 'Mapato na matumizi, mizania na ripoti ya mkutano mkuu.' },
    ],
  },
  {
    key: 'purchases', title: 'Manunuzi ya chama', icon: 'cart',
    goal: 'Chama kinanunua mzigo kwa mzabuni kwa ombi lililoidhinishwa, kinaupokea stoo, kisha kinamlipa mzabuni.',
    steps: [
      { key: 'request', label: 'Omba manunuzi', who: 'Storekeeper', to: '/purchases', perm: ['purchases.request'], match: ['/purchases', '/purchases/:id'],
        what: 'Andaa ombi: mzabuni, bidhaa, idadi na bei.' },
      { key: 'approve', label: 'Idhini ya Meneja', who: 'Meneja', to: '/approvals', perm: ['approvals.decide'], count: 'purchasesPending', countLabel: '{n} zinasubiri',
        what: 'Meneja anaidhinisha ombi la manunuzi.' },
      { key: 'receive', label: 'Pokea mzigo', who: 'Storekeeper', to: '/purchases', match: [], perm: ['purchases.receive'], count: 'purchasesToReceive', countLabel: '{n} hazijapokelewa',
        what: 'Mzigo ukifika, upokee — stoo inaongezeka.' },
      { key: 'pay', label: 'Lipa mzabuni', who: 'Mhasibu', to: '/payables', perm: ['finance.record'],
        what: 'Deni la mzabuni linaonekana kwenye "Madeni ya chama"; mlipe kupitia Fedha.' },
    ],
  },
];

/** Njia ya sasa inalingana na njia ya hatua? (inakubali ":id" na query ya ?tab=) */
export function pathMatches(pattern: string, pathname: string, search: string): boolean {
  const [p, q] = pattern.split('?');
  const a = p.split('/').filter(Boolean), b = pathname.split('/').filter(Boolean);
  if (a.length !== b.length || !a.every((s, i) => s.startsWith(':') || s === b[i])) return false;
  if (!q) return !p.startsWith('/sales') || ['', 'markets', 'bales'].includes(new URLSearchParams(search).get('tab') ?? '');
  const want = new URLSearchParams(q);
  const have = new URLSearchParams(search);
  return [...want.entries()].every(([k, v]) => have.get(k) === v);
}

export const stepMatches = (s: FlowStep, pathname: string, search: string) =>
  (s.match ?? [s.to]).some((p) => pathMatches(p, pathname, search));

export const countText = (s: FlowStep, c: FlowCounts) => {
  const n = s.count ? c[s.count] ?? 0 : 0;
  return n > 0 && s.countLabel ? s.countLabel.replace('{n}', String(n)) : null;
};

/** Kiungo cha hatua: ndani ya soko, hatua za hesabu/malipo zinafungua kichupo cha soko hilohilo */
export function stepHref(s: FlowStep, pathname: string): string {
  if (s.inMarket && /^\/sales\/markets\/[^/]+$/.test(pathname)) return `${pathname}?tab=${s.inMarket}`;
  return s.to;
}
