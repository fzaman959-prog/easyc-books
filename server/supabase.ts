import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { DatabaseSync } from 'node:sqlite';
import type { Account, Company, Contact, JournalEntry, TaxRate } from '../src/shared/types.ts';

let adminClient: SupabaseClient | null = null;
let cachedConfigKey = '';

function getEnvConfig(): { url: string; serviceKey: string } {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, serviceKey };
}

export function isSupabaseServerConfigured(): boolean {
  const { url, serviceKey } = getEnvConfig();
  return Boolean(url && serviceKey && url.startsWith('https://'));
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const { url, serviceKey } = getEnvConfig();
  if (!url || !serviceKey || !url.startsWith('https://')) {
    return null;
  }
  const key = `${url}::${serviceKey.slice(0, 8)}`;
  if (!adminClient || cachedConfigKey !== key) {
    adminClient = createClient(url, serviceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
    cachedConfigKey = key;
  }
  return adminClient;
}

export async function verifySupabaseBearerToken(authHeader?: string): Promise<User | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const admin = getSupabaseAdmin();
  if (!admin) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

export async function getSupabaseConnectionStatus(): Promise<{
  server_configured: boolean;
  client_configured: boolean;
  project_host: string | null;
  schema_ready: boolean;
  status_message: string;
}> {
  const { url, serviceKey } = getEnvConfig();
  const clientConfigured = Boolean(
    (process.env.VITE_SUPABASE_URL || '').trim() && (process.env.VITE_SUPABASE_ANON_KEY || '').trim(),
  );

  if (!url || !serviceKey) {
    return {
      server_configured: false,
      client_configured: clientConfigured,
      project_host: null,
      schema_ready: false,
      status_message:
        'Add SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VITE_SUPABASE_URL, and VITE_SUPABASE_ANON_KEY in AI Studio Secrets to connect your Supabase project.',
    };
  }

  let projectHost: string | null = null;
  try {
    projectHost = new URL(url).host;
  } catch {
    return {
      server_configured: false,
      client_configured: clientConfigured,
      project_host: null,
      schema_ready: false,
      status_message: 'SUPABASE_URL must be a valid https:// URL.',
    };
  }

  const admin = getSupabaseAdmin();
  if (!admin) {
    return {
      server_configured: false,
      client_configured: clientConfigured,
      project_host: projectHost,
      schema_ready: false,
      status_message: 'Supabase client could not be initialized.',
    };
  }

  const { error } = await admin.from('companies').select('id').limit(1);
  if (error) {
    return {
      server_configured: true,
      client_configured: clientConfigured,
      project_host: projectHost,
      schema_ready: false,
      status_message: `Connected to ${projectHost}, but the ClearBooks schema has not been applied yet. Run 0001_clearbooks_schema.sql in Supabase SQL Editor.`,
    };
  }

  return {
    server_configured: true,
    client_configured: clientConfigured,
    project_host: projectHost,
    schema_ready: true,
    status_message: `Connected to ${projectHost} with ClearBooks schema verified.`,
  };
}

export function readMigrationBundle(): { migrationSql: string; pgTapTestSql: string } {
  const root = process.cwd();
  const migrationPath = path.resolve(root, 'supabase', 'migrations', '0001_clearbooks_schema.sql');
  const testPath = path.resolve(root, 'supabase', 'tests', 'rls_and_ledger.test.sql');
  return {
    migrationSql: fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : '',
    pgTapTestSql: fs.existsSync(testPath) ? fs.readFileSync(testPath, 'utf8') : '',
  };
}

/**
 * Syncs a company's chart of accounts, tax rates, contacts, and balanced ledger entries
 * from local SQLite into the connected external Supabase Postgres database via RPCs.
 */
export async function syncCompanyToSupabase(
  db: DatabaseSync,
  companyId: string,
  ownerEmail: string,
): Promise<{ supabase_company_id: string; synced_accounts: number; synced_entries: number }> {
  const admin = getSupabaseAdmin();
  if (!admin) {
    throw new Error('Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Secrets.');
  }

  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as unknown as Company | undefined;
  if (!company) {
    throw new Error('Company not found.');
  }

  const accounts = db
    .prepare('SELECT * FROM accounts WHERE company_id = ? ORDER BY code ASC')
    .all(companyId) as unknown as Account[];
  const taxRates = db
    .prepare('SELECT * FROM tax_rates WHERE company_id = ?')
    .all(companyId) as unknown as TaxRate[];
  const contacts = db
    .prepare('SELECT * FROM contacts WHERE company_id = ?')
    .all(companyId) as unknown as Contact[];
  const journalEntries = db
    .prepare('SELECT * FROM journal_entries WHERE company_id = ? ORDER BY entry_date ASC, created_at ASC')
    .all(companyId) as unknown as Array<Omit<JournalEntry, 'lines'>>;
  const journalLines = db
    .prepare('SELECT * FROM journal_lines WHERE company_id = ?')
    .all(companyId) as unknown as Array<{
    journal_entry_id: string;
    account_id: string;
    debit_cents: number;
    credit_cents: number;
    memo: string;
  }>;

  // 1. Create or reuse company in Supabase by name + created_at marker
  const { data: existingCompanies, error: compLookupErr } = await admin
    .from('companies')
    .select('id')
    .eq('name', company.name)
    .limit(1);

  if (compLookupErr) {
    throw new Error(`Supabase schema error: ${compLookupErr.message}`);
  }

  let sbCompanyId: string;
  const existingId = existingCompanies?.[0]?.id;
  if (typeof existingId === 'string' && existingId.length > 0) {
    sbCompanyId = existingId;
  } else {
    const { data: createdComp, error: compErr } = await admin
      .from('companies')
      .insert({
        name: company.name,
        country: company.country,
        currency: company.currency,
        fiscal_year_start_month: company.fiscal_year_start_month,
        tax_id: company.tax_id,
        address: company.address,
      })
      .select('id')
      .single();
    if (compErr || !createdComp || typeof createdComp.id !== 'string') {
      throw new Error(`Failed to create company in Supabase: ${compErr?.message}`);
    }
    sbCompanyId = createdComp.id;

    await admin.from('memberships').insert({
      company_id: sbCompanyId,
      user_name: ownerEmail.split('@')[0] || 'Owner',
      user_email: ownerEmail,
      role: 'Owner',
    });
  }

  // 2. Map accounts by code
  const accountIdMap = new Map<string, string>();
  for (const acc of accounts) {
    const { data: existingAcc } = await admin
      .from('accounts')
      .select('id')
      .eq('company_id', sbCompanyId)
      .eq('code', acc.code)
      .limit(1);

    if (existingAcc?.[0]?.id) {
      accountIdMap.set(acc.id, existingAcc[0].id);
    } else {
      const { data: insAcc, error: accErr } = await admin
        .from('accounts')
        .insert({
          company_id: sbCompanyId,
          code: acc.code,
          name: acc.name,
          friendly_label: acc.friendly_label,
          type: acc.type,
          system_key: acc.system_key,
          is_system: acc.is_system === 1,
        })
        .select('id')
        .single();
      if (accErr || !insAcc) throw new Error(`Account sync failed (${acc.code}): ${accErr?.message}`);
      accountIdMap.set(acc.id, insAcc.id);
    }
  }

  // 3. Sync tax rates if empty
  const { count: existingTaxCount } = await admin
    .from('tax_rates')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', sbCompanyId);

  if ((existingTaxCount ?? 0) === 0) {
    for (const tr of taxRates) {
      const mappedAcc = accountIdMap.get(tr.account_id);
      if (!mappedAcc) continue;
      await admin.from('tax_rates').insert({
        company_id: sbCompanyId,
        name: tr.name,
        rate_bps: tr.rate_bps,
        is_inclusive: tr.is_inclusive === 1,
        account_id: mappedAcc,
        is_active: tr.is_active === 1,
      });
    }
  }

  // 4. Sync contacts if empty
  const { count: existingContactCount } = await admin
    .from('contacts')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', sbCompanyId);

  if ((existingContactCount ?? 0) === 0 && contacts.length > 0) {
    await admin.from('contacts').insert(
      contacts.map((c) => ({
        company_id: sbCompanyId,
        type: c.type,
        name: c.name,
        email: c.email,
        phone: c.phone,
        tax_number: c.tax_number,
        address: c.address,
        is_anonymized: c.is_anonymized === 1,
      })),
    );
  }

  // 5. Sync balanced journal entries via transactional `post_journal_entry` RPC if empty
  const { count: existingJeCount } = await admin
    .from('journal_entries')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', sbCompanyId);

  let syncedEntries = 0;
  if ((existingJeCount ?? 0) === 0) {
    for (const je of journalEntries) {
      const lines = journalLines
        .filter((l) => l.journal_entry_id === je.id)
        .map((l) => ({
          account_id: accountIdMap.get(l.account_id),
          debit_cents: l.debit_cents,
          credit_cents: l.credit_cents,
          memo: l.memo,
        }))
        .filter((l) => Boolean(l.account_id));

      if (lines.length < 2) continue;
      const { error: rpcErr } = await admin.rpc('post_journal_entry', {
        p_company_id: sbCompanyId,
        p_entry_date: je.entry_date,
        p_description: je.description,
        p_source_type: je.source_type,
        p_source_id: je.id,
        p_created_by: je.created_by,
        p_lines: lines,
      });
      if (rpcErr) throw new Error(`Ledger RPC sync failed: ${rpcErr.message}`);
      syncedEntries++;
    }
  }

  return {
    supabase_company_id: sbCompanyId,
    synced_accounts: accountIdMap.size,
    synced_entries: syncedEntries,
  };
}
