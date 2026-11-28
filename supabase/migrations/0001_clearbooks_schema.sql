-- ClearBooks Version 1 Supabase PostgreSQL Schema & Transactional Ledger Core
-- Run this migration in your Supabase SQL Editor or via `supabase db push`.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Core Tables (Every multi-tenant table carries company_id)
CREATE TABLE IF NOT EXISTS companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'US',
  currency TEXT NOT NULL DEFAULT 'USD',
  fiscal_year_start_month INTEGER NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  tax_id TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  user_name TEXT NOT NULL,
  user_email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('Owner', 'Admin', 'Staff', 'Viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(company_id, user_email)
);
CREATE INDEX IF NOT EXISTS idx_memberships_company ON memberships(company_id);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);

CREATE TABLE IF NOT EXISTS invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('Admin', 'Staff', 'Viewer')),
  token TEXT NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(24), 'hex'),
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_invitations_company ON invitations(company_id);

CREATE TABLE IF NOT EXISTS accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  friendly_label TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  system_key TEXT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE(company_id, code)
);
CREATE INDEX IF NOT EXISTS idx_accounts_company ON accounts(company_id);

CREATE TABLE IF NOT EXISTS tax_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000),
  is_inclusive BOOLEAN NOT NULL DEFAULT FALSE,
  account_id UUID NOT NULL REFERENCES accounts(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX IF NOT EXISTS idx_tax_rates_company ON tax_rates(company_id);

CREATE TABLE IF NOT EXISTS contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('customer', 'supplier', 'both')),
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  tax_number TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  is_anonymized BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_contacts_company ON contacts(company_id);

CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL,
  description TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT,
  reverses_entry_id UUID REFERENCES journal_entries(id),
  is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_journal_entries_company ON journal_entries(company_id, entry_date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id),
  account_id UUID NOT NULL REFERENCES accounts(id),
  debit_cents BIGINT NOT NULL CHECK (debit_cents >= 0),
  credit_cents BIGINT NOT NULL CHECK (credit_cents >= 0),
  memo TEXT NOT NULL DEFAULT '',
  CHECK (NOT (debit_cents > 0 AND credit_cents > 0)),
  CHECK (debit_cents > 0 OR credit_cents > 0)
);
CREATE INDEX IF NOT EXISTS idx_journal_lines_company ON journal_lines(company_id, account_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(journal_entry_id);

CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  contact_id UUID NOT NULL REFERENCES contacts(id),
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  currency TEXT NOT NULL,
  subtotal_cents BIGINT NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents BIGINT NOT NULL CHECK (tax_cents >= 0),
  total_cents BIGINT NOT NULL CHECK (total_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('posted', 'voided')),
  notes TEXT NOT NULL DEFAULT '',
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(company_id, invoice_number)
);
CREATE INDEX IF NOT EXISTS idx_invoices_company ON invoices(company_id, issue_date);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_cents BIGINT NOT NULL CHECK (unit_price_cents >= 0),
  account_id UUID NOT NULL REFERENCES accounts(id),
  tax_rate_id UUID REFERENCES tax_rates(id),
  line_subtotal_cents BIGINT NOT NULL,
  line_tax_cents BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_company ON invoice_lines(company_id, invoice_id);

CREATE TABLE IF NOT EXISTS bills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  bill_number TEXT NOT NULL,
  contact_id UUID REFERENCES contacts(id),
  bill_date DATE NOT NULL,
  due_date DATE NOT NULL,
  category_account_id UUID NOT NULL REFERENCES accounts(id),
  tax_rate_id UUID REFERENCES tax_rates(id),
  subtotal_cents BIGINT NOT NULL CHECK (subtotal_cents >= 0),
  tax_cents BIGINT NOT NULL CHECK (tax_cents >= 0),
  total_cents BIGINT NOT NULL CHECK (total_cents > 0),
  paid_immediately BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL CHECK (status IN ('posted', 'voided')),
  description TEXT NOT NULL DEFAULT '',
  receipt_path TEXT,
  receipt_filename TEXT,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(company_id, bill_number)
);
CREATE INDEX IF NOT EXISTS idx_bills_company ON bills(company_id, bill_date);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  payment_date DATE NOT NULL,
  contact_id UUID REFERENCES contacts(id),
  bank_account_id UUID NOT NULL REFERENCES accounts(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  method TEXT NOT NULL DEFAULT 'Bank Transfer',
  reference TEXT NOT NULL DEFAULT '',
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_company ON payments(company_id, payment_date);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES payments(id),
  invoice_id UUID REFERENCES invoices(id),
  bill_id UUID REFERENCES bills(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  CHECK ((invoice_id IS NOT NULL AND bill_id IS NULL) OR (invoice_id IS NULL AND bill_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_payment_alloc_company ON payment_allocations(company_id);

CREATE TABLE IF NOT EXISTS bank_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  tx_date DATE NOT NULL,
  description TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('unmatched', 'matched', 'ignored')),
  matched_journal_entry_id UUID REFERENCES journal_entries(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bank_tx_company ON bank_transactions(company_id, tx_date);

CREATE TABLE IF NOT EXISTS accounting_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period_ym TEXT NOT NULL CHECK (period_ym ~ '^\d{4}-\d{2}$'),
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_by TEXT NOT NULL,
  UNIQUE(company_id, period_ym)
);
CREATE INDEX IF NOT EXISTS idx_periods_company ON accounting_periods(company_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_company ON audit_log(company_id, created_at DESC);

-- 2. Immutability Triggers (Section 4 & 7)
CREATE OR REPLACE FUNCTION fn_reject_mutation() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Posted ledger lines and audit logs are immutable. Create a reversing entry instead.';
END;
$$;

CREATE OR REPLACE FUNCTION fn_journal_entries_immutable() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Posted journal entries cannot be deleted.';
  END IF;
  IF OLD.id IS DISTINCT FROM NEW.id
    OR OLD.company_id IS DISTINCT FROM NEW.company_id
    OR OLD.entry_date IS DISTINCT FROM NEW.entry_date
    OR OLD.description IS DISTINCT FROM NEW.description
    OR OLD.source_type IS DISTINCT FROM NEW.source_type
    OR OLD.is_reversed = TRUE
    OR NEW.is_reversed = FALSE THEN
    RAISE EXCEPTION 'Posted journal entries are immutable; only marking is_reversed = TRUE is allowed.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_journal_lines_no_update ON journal_lines;
CREATE TRIGGER trg_journal_lines_no_update BEFORE UPDATE OR DELETE ON journal_lines
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation();

DROP TRIGGER IF EXISTS trg_journal_entries_immutable ON journal_entries;
CREATE TRIGGER trg_journal_entries_immutable BEFORE UPDATE OR DELETE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION fn_journal_entries_immutable();

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log;
CREATE TRIGGER trg_audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log
FOR EACH ROW EXECUTE FUNCTION fn_reject_mutation();

-- 3. Multi-Tenant Row-Level Security (RLS)
CREATE OR REPLACE FUNCTION is_member(cid UUID) RETURNS BOOLEAN
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM memberships
    WHERE company_id = cid AND user_id = (SELECT auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION has_role(cid UUID, allowed_roles TEXT[]) RETURNS BOOLEAN
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM memberships
    WHERE company_id = cid
      AND user_id = (SELECT auth.uid())
      AND role = ANY(allowed_roles)
  );
$$;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;

-- Members read policies (writes to ledger tables go strictly through audited SECURITY DEFINER RPCs)
CREATE POLICY "members_read_companies" ON companies FOR SELECT USING (is_member(id));
CREATE POLICY "members_read_memberships" ON memberships FOR SELECT USING (is_member(company_id));
CREATE POLICY "admins_read_invitations" ON invitations FOR SELECT USING (has_role(company_id, ARRAY['Owner', 'Admin']));
CREATE POLICY "members_read_accounts" ON accounts FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_tax_rates" ON tax_rates FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_contacts" ON contacts FOR SELECT USING (is_member(company_id));
CREATE POLICY "staff_write_contacts" ON contacts FOR INSERT WITH CHECK (has_role(company_id, ARRAY['Owner', 'Admin', 'Staff']));
CREATE POLICY "members_read_journal_entries" ON journal_entries FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_journal_lines" ON journal_lines FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_invoices" ON invoices FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_invoice_lines" ON invoice_lines FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_bills" ON bills FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_payments" ON payments FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_allocations" ON payment_allocations FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_bank_tx" ON bank_transactions FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_periods" ON accounting_periods FOR SELECT USING (is_member(company_id));
CREATE POLICY "members_read_audit_log" ON audit_log FOR SELECT USING (is_member(company_id));

-- 4. Transactional Accounting RPCs (Atomic all-or-nothing inside Postgres)
CREATE OR REPLACE FUNCTION assert_period_open(cid UUID, acct_date DATE) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  ym TEXT := to_char(acct_date, 'YYYY-MM');
BEGIN
  IF EXISTS (SELECT 1 FROM accounting_periods WHERE company_id = cid AND period_ym = ym) THEN
    RAISE EXCEPTION 'Accounting period % is locked.', ym;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION post_journal_entry(
  p_company_id UUID,
  p_entry_date DATE,
  p_description TEXT,
  p_source_type TEXT,
  p_source_id TEXT,
  p_created_by TEXT,
  p_lines JSONB
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_entry_id UUID;
  v_total_debit BIGINT := 0;
  v_total_credit BIGINT := 0;
  v_line JSONB;
  v_debit BIGINT;
  v_credit BIGINT;
  v_acc_id UUID;
BEGIN
  PERFORM assert_period_open(p_company_id, p_entry_date);

  IF jsonb_array_length(p_lines) < 2 THEN
    RAISE EXCEPTION 'Double-entry journal entry requires at least 2 lines.';
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_debit := COALESCE((v_line->>'debit_cents')::BIGINT, 0);
    v_credit := COALESCE((v_line->>'credit_cents')::BIGINT, 0);
    v_acc_id := (v_line->>'account_id')::UUID;
    IF NOT EXISTS (SELECT 1 FROM accounts WHERE id = v_acc_id AND company_id = p_company_id) THEN
      RAISE EXCEPTION 'Account % does not belong to company %.', v_acc_id, p_company_id;
    END IF;
    v_total_debit := v_total_debit + v_debit;
    v_total_credit := v_total_credit + v_credit;
  END LOOP;

  IF v_total_debit <= 0 OR v_total_debit <> v_total_credit THEN
    RAISE EXCEPTION 'Unbalanced entry rejected: debits (%) != credits (%).', v_total_debit, v_total_credit;
  END IF;

  INSERT INTO journal_entries (company_id, entry_date, description, source_type, source_id, created_by)
  VALUES (p_company_id, p_entry_date, p_description, p_source_type, p_source_id, p_created_by)
  RETURNING id INTO v_entry_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    INSERT INTO journal_lines (company_id, journal_entry_id, account_id, debit_cents, credit_cents, memo)
    VALUES (
      p_company_id,
      v_entry_id,
      (v_line->>'account_id')::UUID,
      COALESCE((v_line->>'debit_cents')::BIGINT, 0),
      COALESCE((v_line->>'credit_cents')::BIGINT, 0),
      COALESCE(v_line->>'memo', '')
    );
  END LOOP;

  RETURN v_entry_id;
END;
$$;

-- 5. Storage Bucket & Per-Company Path Isolation (company_id/filename)
INSERT INTO storage.buckets (id, name, public)
VALUES ('receipts', 'receipts', false)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "company_members_read_receipts" ON storage.objects
FOR SELECT USING (
  bucket_id = 'receipts'
  AND is_member((storage.foldername(name))[1]::uuid)
);

CREATE POLICY "company_staff_upload_receipts" ON storage.objects
FOR INSERT WITH CHECK (
  bucket_id = 'receipts'
  AND has_role((storage.foldername(name))[1]::uuid, ARRAY['Owner', 'Admin', 'Staff'])
);
