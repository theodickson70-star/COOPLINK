// =====================================================================
//  MIGRATIONS SALAMA — zinaendeshwa na server yenyewe KABLA haijawaka (na pia na `npm run release`).
//
//  Kwa nini si migrator ya kawaida ya Drizzle peke yake?
//   - Drizzle inaangalia `created_at` ya migration ya MWISHO tu. Kama database ina rekodi yenye muda mkubwa
//     kuliko migration mpya, migration mpya INARUKWA KIMYAKIMYA (hakuna kosa).
//   - Ikiwa pre-deploy ya Railway haikuendeshwa, au iliendeshwa kwenye database nyingine (DIRECT_URL),
//     app inawaka na schema ya zamani na inaanguka.
//  Hapa: kila migration inakaguliwa kwa HASH yake, kwenye database ile ile app inayotumia (DATABASE_URL),
//  kwa advisory lock (replica/pre-deploy mbili zisigongane), na kila migration ndani ya transaction yake.
//  Hakuna DROP wala DELETE: migrations ni za kuongeza tu.
// =====================================================================
import fs from 'fs';
import path from 'path';
import type { Pool, PoolClient } from 'pg';
import { readMigrationFiles } from 'drizzle-orm/migrator';

const LOCK_KEY = 815_205;
export const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../drizzle');

/**
 * Alama za kila migration: vitu ambavyo migration hiyo inaviunda.
 * Vikiwepo VYOTE lakini migration haijarekodiwa (mf. ilirekodiwa kwa hash tofauti au kwa `drizzle-kit push`),
 * tunairekodi bila kuiendesha tena. Vikiwepo BAADHI tu -> schema haieleweki: tunasimama na kueleza.
 */
const MARKERS: Record<string, string[]> = {
  '0000_init': [
    "select to_regclass('public.users') is not null",
    "select to_regclass('public.amcos') is not null",
    "select to_regclass('public.member_ledger_entries') is not null",
  ],
  '0001_immutable_records': [
    "select exists (select 1 from pg_proc where proname = 'prevent_change')",
  ],
  '0002_owner_control_panel': [
    "select to_regclass('public.job_runs') is not null",
    "select to_regclass('public.subscriptions') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'totp_secret')",
  ],
  '0003_amcos_staff_roles': [
    "select to_regclass('public.approval_requests') is not null",
    "select to_regclass('public.finance_transactions') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_items' and column_name = 'reorder_level')",
  ],
  '0004_member_form': [
    "select to_regclass('public.member_photos') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'voter_id_number')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'guarantor_phone')",
  ],
  '0005_accounting': [
    "select to_regclass('public.gl_accounts') is not null",
    "select to_regclass('public.journal_lines') is not null",
    "select to_regclass('public.payroll_runs') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'finance_transactions' and column_name = 'contra_gl_account_id')",
  ],
  '0006_closing_and_openings': [
    "select to_regclass('public.period_locks') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'finance_transactions' and column_name = 'market_id')",
    "select exists (select 1 from pg_proc where proname = 'journal_period_guard')",
  ],
  '0007_stock_receipt_approval': [
    "select exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'approval_type' and e.enumlabel = 'STOCK_RECEIPT')",
  ],
  '0008_member_groups': [
    "select to_regclass('public.member_groups') is not null",
    "select to_regclass('public.member_group_members') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'settlement_lines' and column_name = 'beneficiary_member_id')",
  ],
  '0009_pesa_ya_kuni': [
    "select to_regclass('public.kuni_settings') is not null",
    "select to_regclass('public.kuni_loans') is not null",
  ],
  '0010_cooplink_fees': [
    "select to_regclass('public.platform_fees') is not null",
    "select to_regclass('public.platform_control_numbers') is not null",
    "select to_regclass('public.teepay_events') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'platform_payments' and column_name = 'fee_id')",
  ],
  '0011_mobile_money_fees': [
    "select to_regclass('public.platform_mobile_payments') is not null",
  ],
  '0012_fee_test_and_cancel': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'platform_fees' and column_name = 'test_amount')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'platform_mobile_payments' and column_name = 'abandoned_at')",
  ],
  '0013_abliner_provider': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'platform_mobile_payments' and column_name = 'provider')",
  ],
  '0014_phone_name_lookup': [
    "select to_regclass('public.phone_name_lookups') is not null",
  ],
  '0015_member_name_override': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'name_override_reason')",
  ],
  '0016_support_tickets': [
    "select to_regclass('public.support_tickets') is not null",
    "select to_regclass('public.support_messages') is not null",
    "select to_regclass('public.support_attachments') is not null",
  ],
  // data tu: imekamilika ikiwa hakuna wasifu wenye jina la zamani
  '0017_rebrand_dukalangu': [
    "select not exists (select 1 from platform_settings where key = 'business.profile' and upper(trim(value->>'companyName')) in ('NAYA GROUP', 'NAYA'))",
  ],
  '0053_vikundi_help': ["select to_regclass('public.vikundi_help_requests') is not null"],
  '0052_payment_fines': ["select exists(select 1 from information_schema.columns where table_name='vikundi_payments' and column_name='fines_amount')"],
  '0051_vikundi_join_requests': ["select to_regclass('public.vikundi_join_requests') is not null"],
  '0050_expense_payout_name': ["select exists (select 1 from information_schema.columns where table_name = 'vikundi_expenses' and column_name = 'payout_name')"],
  '0049_vikundi_payouts': ["select to_regclass('public.vikundi_payouts') is not null"],
  '0048_vicoba': [
    "select to_regclass('public.vikundi_shareouts') is not null and exists (select 1 from information_schema.columns where table_name = 'vikundi_payments' and column_name = 'loan_id') and not exists (select 1 from vikundi_groups where type not in ('FRIENDS_FAMILY', 'VICOBA'))",
  ],
  '0047_vikundi_fines': [
    "select exists (select 1 from information_schema.columns where table_name = 'vikundi_payments' and column_name = 'fine_id') and to_regclass('public.vikundi_fines') is not null",
  ],
  '0046_vikundi': [
    "select exists (select 1 from information_schema.tables where table_name = 'vikundi_expenses')",
  ],
  '0045_use_shares': [
    "select exists (select 1 from information_schema.columns where table_name = 'amcos' and column_name = 'use_shares')",
  ],
  '0044_offline_alerts': [
    "select to_regclass('public.stock_alert_states') is not null and exists (select 1 from information_schema.columns where table_name = 'members' and column_name = 'client_ref')",
  ],
  '0043_fee_receipts': [
    "select to_regclass('public.notification_reads') is not null and exists (select 1 from information_schema.columns where table_name = 'amcos' and column_name = 'doc_theme')",
  ],
  '0042_statement_links': [
    "select to_regclass('public.farmer_statement_links') is not null",
  ],
  '0041_credit_mode': [
    "select exists (select 1 from information_schema.columns where table_name = 'amcos' and column_name = 'credit_mode')",
  ],
  '0040_notifications': [
    "select to_regclass('public.announcement_reads') is not null",
  ],
  '0039_coop_officer': [
    "select to_regclass('public.oversight_inspections') is not null",
  ],
  '0038_finance_documents': [
    "select to_regclass('public.finance_txn_lines') is not null",
  ],
  '0037_sms_astracall': [
    "select exists (select 1 from information_schema.columns where table_name = 'sms_logs' and column_name = 'delivered_at')",
  ],
  '0036_staff_requests': [
    "select to_regclass('public.internal_requests') is not null",
  ],
  '0035_phone_reuse': [
    "select to_regclass('public.users_phone_active_unique') is not null",
  ],
  '0034_staff_temp_password': [
    "select exists (select 1 from information_schema.columns where table_name = 'users' and column_name = 'temp_password_expires_at')",
  ],
  '0033_staff_desks': [
    "select exists (select 1 from information_schema.tables where table_name = 'lead_activities')",
  ],
  '0032_amcos_settings': [
    "select exists (select 1 from information_schema.columns where table_name = 'amcos' and column_name = 'doc_show_bank')",
  ],
  '0031_demo_requests': [
    "select to_regclass('public.demo_requests') is not null",
  ],
  '0030_sms_center': [
    "select to_regclass('public.otp_codes') is not null",
    "select to_regclass('public.trusted_devices') is not null",
    "select to_regclass('public.sms_broadcasts') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sms_logs' and column_name = 'send_after')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issues' and column_name = 'handover_method')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'phone_verified_at')",
    "select exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'sms_status' and e.enumlabel = 'SKIPPED')",
  ],
  '0029_training_reset': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'amcos' and column_name = 'training')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'amcos' and column_name = 'training_reset_at')",
    "select position('training_reset' in pg_get_functiondef('prevent_change'::regproc)) > 0",
    "select position('training_reset' in pg_get_functiondef('approval_guard'::regproc)) > 0",
    "select position('training_reset' in pg_get_functiondef('finance_txn_guard'::regproc)) > 0",
  ],
  '0028_grade_prices': [
    "select to_regclass('public.grade_prices') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'grade_prices' and column_name = 'sort_order')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bales' and column_name = 'list_price_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bales' and column_name = 'price_note')",
  ],
  '0027_marital_status': [
    "select exists (select 1 from pg_type where typname = 'marital_status')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'marital_status')",
  ],
  '0026_estimate_sheet': [
    "select to_regclass('public.estimate_inputs') is not null",
    "select exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'input_unit' and e.enumlabel = 'METRE')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'amcos' and column_name = 'kg_per_acre')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'amcos' and column_name = 'postal_address')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'estimates' and column_name = 'grading_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'estimates' and column_name = 'tree_acres')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_settings' and column_name = 'price_per_trip_usd')",
  ],
  '0025_tree_loans': [
    "select exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'loan_type' and e.enumlabel = 'TREES')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_settings' and column_name = 'cost_per_tree_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_settings' and column_name = 'trees_per_area')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_settings' and column_name = 'area_unit')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_loans' and column_name = 'trees')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_batches' and column_name = 'total_trees')",
  ],
  '0024_loans': [
    "select exists (select 1 from pg_type where typname = 'loan_type')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_settings' and column_name = 'amount_per_acre_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_batches' and column_name = 'total_interest_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'kuni_loans' and column_name = 'interest_usd')",
    "select to_regclass('public.kuni_settings_amcos_season_type_idx') is not null",
    "select to_regclass('public.kuni_settings_amcos_id_season_id_index') is null",
  ],
  '0023_loose_kg': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issue_lines' and column_name = 'quantity' and numeric_scale = 4)",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_movements' and column_name = 'quantity' and numeric_scale = 4)",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issue_lines' and column_name = 'kg')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_items' and column_name = 'pack_kg')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_items' and column_name = 'loose_kg')",
  ],
  '0022_usd_inputs': [
    "select to_regclass('public.fx_rates') is not null",
    "select to_regclass('public.member_usd_ledger') is not null",
    "select exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'ledger_entry_type' and e.enumlabel = 'FX_ADJUSTMENT')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'amcos' and column_name = 'input_currency')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'finance_transactions' and column_name = 'amount_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'finance_transactions' and column_name = 'fx_rate')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issue_lines' and column_name = 'unit_price_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issue_lines' and column_name = 'amount_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issues' and column_name = 'currency')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issues' and column_name = 'fx_rate')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_issues' and column_name = 'total_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'input_prices' and column_name = 'unit_price_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_request_lines' and column_name = 'unit_cost_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_request_lines' and column_name = 'amount_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_requests' and column_name = 'currency')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_requests' and column_name = 'fx_rate')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'purchase_requests' and column_name = 'total_usd')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_movements' and column_name = 'unit_cost_usd')",
  ],
  '0021_system_center': [
    "select to_regclass('public.system_alerts') is not null",
    "select to_regclass('public.system_uptime') is not null",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'system_errors' and column_name = 'resolved_at')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'system_errors' and column_name = 'resolved_by_id')",
    "select to_regclass('public.system_alerts_open_key') is not null",
    "select to_regclass('public.system_alerts_last_at_index') is not null",
  ],
  '0020_farmer_portal': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'amcos' and column_name = 'farmer_portal')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_pin_hash')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_must_change')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_token_version')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_failed')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_locked_until')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_pin_issued_at')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_pin_issued_by_id')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'members' and column_name = 'portal_last_login_at')",
  ],
  '0019_buyer_due_date': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'markets' and column_name = 'buyer_due_date')",
  ],
  '0018_terms_acceptance': [
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'terms_version')",
    "select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'terms_accepted_at')",
  ],
};

interface JournalEntry { tag: string; when: number }
export interface MigrationReport { applied: string[]; recorded: string[]; alreadyDone: number; total: number }

async function markerState(client: PoolClient, tag: string): Promise<'all' | 'none' | 'partial' | 'unknown'> {
  const checks = MARKERS[tag];
  if (!checks) return 'unknown';
  let present = 0;
  for (const q of checks) {
    const r = await client.query<{ [k: string]: boolean }>(q);
    if (Object.values(r.rows[0])[0]) present++;
  }
  return present === checks.length ? 'all' : present === 0 ? 'none' : 'partial';
}

/** Endesha migrations zote ambazo hazijaendeshwa. Inarusha kosa (na kueleza) ikishindwa. */
export async function runMigrations(pool: Pool, log: (m: string) => void = console.log): Promise<MigrationReport> {
  // Faili zile zile, mgawanyo ule ule na hash ile ile kama Drizzle (rekodi zinaendana na drizzle-kit)
  const files = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
  const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8')) as { entries: JournalEntry[] };
  const entries = journal.entries.map((e, i) => ({ ...e, ...files[i] }));

  const client = await pool.connect();
  const report: MigrationReport = { applied: [], recorded: [], alreadyDone: 0, total: entries.length };
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query('create schema if not exists drizzle');
    await client.query('create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');
    const done = new Set((await client.query<{ hash: string }>('select hash from drizzle.__drizzle_migrations')).rows.map((r) => r.hash));

    for (const m of entries) {
      if (done.has(m.hash)) { report.alreadyDone++; continue; }
      const state = await markerState(client, m.tag);
      if (state === 'partial') {
        throw new Error(`Migration ${m.tag}: baadhi ya vitu vyake vipo na vingine havipo. Schema haieleweki — hakuna kilichobadilishwa. Kagua database kabla ya kuendelea.`);
      }
      await client.query('begin');
      try {
        if (state === 'all') {
          report.recorded.push(m.tag); // ipo tayari (mf. ilirekodiwa kwa hash ya zamani) — irekodi tu
        } else {
          for (const stmt of m.sql) if (stmt.trim()) await client.query(stmt);
          report.applied.push(m.tag);
        }
        await client.query('insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)', [m.hash, m.folderMillis]);
        await client.query('commit');
      } catch (e) {
        await client.query('rollback');
        const err = e as { message: string; code?: string };
        throw new Error(`Migration ${m.tag} imeshindwa (${err.code ?? 'kosa'}): ${err.message}. Imerudishwa nyuma (rollback) — data haijaguswa.`);
      }
      log(state === 'all' ? `   ↺ ${m.tag}: ipo tayari kwenye database — imerekodiwa` : `   ✓ ${m.tag}: imeendeshwa`);
    }
    return report;
  } finally {
    await client.query('select pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

/** Jina la host/database bila nenosiri wala mtumiaji — kwa logs. */
export function describeDb(url: string | undefined) {
  if (!url) return '(haijawekwa)';
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? ':' + u.port : ''}/${u.pathname.replace(/^\//, '') || '?'}`;
  } catch {
    return '(URL isiyosomeka)';
  }
}
