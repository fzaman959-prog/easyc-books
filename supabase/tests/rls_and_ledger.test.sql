-- pgTAP Automated Test Suite for ClearBooks Multi-Tenant RLS & Double-Entry Ledger
-- Run via `supabase test db` in CI / GitHub Actions.

BEGIN;
SELECT plan(5);

-- Setup two isolated companies and two distinct auth users
INSERT INTO auth.users (id, email) VALUES
  ('11111111-1111-1111-1111-111111111111', 'alice@companya.test'),
  ('22222222-2222-2222-2222-222222222222', 'bob@companyb.test');

INSERT INTO companies (id, name, country, currency) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Company A LLC', 'US', 'USD'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Company B Inc', 'CA', 'CAD');

INSERT INTO memberships (company_id, user_id, user_name, user_email, role) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'Alice', 'alice@companya.test', 'Owner'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '22222222-2222-2222-2222-222222222222', 'Bob', 'bob@companyb.test', 'Owner');

INSERT INTO accounts (id, company_id, code, name, friendly_label, type, system_key, is_system) VALUES
  ('a1000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '1000', 'Bank', 'Cash', 'asset', 'bank', true),
  ('a3000000-0000-0000-0000-000000000001', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '3000', 'Equity', 'Owner Equity', 'equity', 'equity', true),
  ('b1000000-0000-0000-0000-000000000001', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '1000', 'Bank', 'Cash', 'asset', 'bank', true);

-- Test 1: Unbalanced journal entry must be rejected by post_journal_entry
SELECT throws_ok(
  $$
    SELECT post_journal_entry(
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
      '2026-11-28'::date,
      'Unbalanced test',
      'manual',
      NULL,
      'Alice',
      '[{"account_id":"a1000000-0000-0000-0000-000000000001","debit_cents":1000,"credit_cents":0},{"account_id":"a3000000-0000-0000-0000-000000000001","debit_cents":0,"credit_cents":900}]'::jsonb
    );
  $$,
  'Unbalanced entry rejected: debits (1000) != credits (900).',
  'Rejects unbalanced double-entry journal posting'
);

-- Test 2: Balanced journal entry succeeds
SELECT lives_ok(
  $$
    SELECT post_journal_entry(
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
      '2026-11-28'::date,
      'Owner deposit',
      'manual',
      NULL,
      'Alice',
      '[{"account_id":"a1000000-0000-0000-0000-000000000001","debit_cents":50000,"credit_cents":0},{"account_id":"a3000000-0000-0000-0000-000000000001","debit_cents":0,"credit_cents":50000}]'::jsonb
    );
  $$,
  'Accepts balanced double-entry journal posting'
);

-- Test 3: Immutability trigger prevents editing posted journal lines
SELECT throws_ok(
  $$ UPDATE journal_lines SET debit_cents = 99999 WHERE company_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'; $$,
  'Posted ledger lines and audit logs are immutable. Create a reversing entry instead.',
  'Blocks direct updates on posted journal lines'
);

-- Test 4: Period lock blocks posting into a closed month
INSERT INTO accounting_periods (company_id, period_ym, locked_by) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '2026-10', 'Alice');

SELECT throws_ok(
  $$
    SELECT post_journal_entry(
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
      '2026-10-15'::date,
      'Backdated entry',
      'manual',
      NULL,
      'Alice',
      '[{"account_id":"a1000000-0000-0000-0000-000000000001","debit_cents":100,"credit_cents":0},{"account_id":"a3000000-0000-0000-0000-000000000001","debit_cents":0,"credit_cents":100}]'::jsonb
    );
  $$,
  'Accounting period 2026-10 is locked.',
  'Blocks postings into locked accounting period'
);

-- Test 5: RLS isolates Company B rows from Company A user
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', true);
SELECT is(
  (SELECT count(*)::int FROM accounts WHERE company_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  0,
  'Company A user cannot read Company B accounts via RLS'
);

SELECT * FROM finish();
ROLLBACK;
