import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dataDir = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const dbPath = path.join(dataDir, 'clearbooks.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');

  initSchema(db);
  dbInstance = db;
  return db;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      country TEXT NOT NULL,
      currency TEXT NOT NULL,
      fiscal_year_start_month INTEGER NOT NULL DEFAULT 1,
      tax_id TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memberships (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_name TEXT NOT NULL,
      user_email TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('Owner', 'Admin', 'Staff', 'Viewer')),
      UNIQUE(company_id, user_email)
    );
    CREATE INDEX IF NOT EXISTS idx_memberships_company ON memberships(company_id);

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      friendly_label TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
      system_key TEXT,
      is_system INTEGER NOT NULL DEFAULT 0,
      UNIQUE(company_id, code)
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_company ON accounts(company_id);

    CREATE TABLE IF NOT EXISTS tax_rates (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      rate_bps INTEGER NOT NULL CHECK (rate_bps >= 0 AND rate_bps <= 10000),
      is_inclusive INTEGER NOT NULL DEFAULT 0,
      account_id TEXT NOT NULL REFERENCES accounts(id),
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_tax_rates_company ON tax_rates(company_id);

    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('customer', 'supplier', 'both')),
      name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      tax_number TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      is_anonymized INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_contacts_company ON contacts(company_id);

    CREATE TABLE IF NOT EXISTS journal_entries (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT,
      reverses_entry_id TEXT REFERENCES journal_entries(id),
      is_reversed INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_journal_entries_company ON journal_entries(company_id, entry_date);

    CREATE TABLE IF NOT EXISTS journal_lines (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
      account_id TEXT NOT NULL REFERENCES accounts(id),
      debit_cents INTEGER NOT NULL CHECK (debit_cents >= 0),
      credit_cents INTEGER NOT NULL CHECK (credit_cents >= 0),
      memo TEXT NOT NULL DEFAULT '',
      CHECK (NOT (debit_cents > 0 AND credit_cents > 0)),
      CHECK (debit_cents > 0 OR credit_cents > 0)
    );
    CREATE INDEX IF NOT EXISTS idx_journal_lines_company ON journal_lines(company_id, account_id);
    CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON journal_lines(journal_entry_id);

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      invoice_number TEXT NOT NULL,
      contact_id TEXT NOT NULL REFERENCES contacts(id),
      issue_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      currency TEXT NOT NULL,
      subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
      tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      status TEXT NOT NULL CHECK (status IN ('posted', 'voided')),
      notes TEXT NOT NULL DEFAULT '',
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
      created_at TEXT NOT NULL,
      UNIQUE(company_id, invoice_number)
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_company ON invoices(company_id, issue_date);

    CREATE TABLE IF NOT EXISTS invoice_lines (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      description TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
      account_id TEXT NOT NULL REFERENCES accounts(id),
      tax_rate_id TEXT REFERENCES tax_rates(id),
      line_subtotal_cents INTEGER NOT NULL,
      line_tax_cents INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_lines_company ON invoice_lines(company_id, invoice_id);

    CREATE TABLE IF NOT EXISTS bills (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      bill_number TEXT NOT NULL,
      contact_id TEXT REFERENCES contacts(id),
      bill_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      category_account_id TEXT NOT NULL REFERENCES accounts(id),
      tax_rate_id TEXT REFERENCES tax_rates(id),
      subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
      tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      paid_immediately INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK (status IN ('posted', 'voided')),
      description TEXT NOT NULL DEFAULT '',
      receipt_data_url TEXT,
      receipt_filename TEXT,
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
      created_at TEXT NOT NULL,
      UNIQUE(company_id, bill_number)
    );
    CREATE INDEX IF NOT EXISTS idx_bills_company ON bills(company_id, bill_date);

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      payment_date TEXT NOT NULL,
      contact_id TEXT REFERENCES contacts(id),
      bank_account_id TEXT NOT NULL REFERENCES accounts(id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      method TEXT NOT NULL DEFAULT 'Bank Transfer',
      reference TEXT NOT NULL DEFAULT '',
      journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_payments_company ON payments(company_id, payment_date);

    CREATE TABLE IF NOT EXISTS payment_allocations (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      payment_id TEXT NOT NULL REFERENCES payments(id),
      invoice_id TEXT REFERENCES invoices(id),
      bill_id TEXT REFERENCES bills(id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      CHECK ((invoice_id IS NOT NULL AND bill_id IS NULL) OR (invoice_id IS NULL AND bill_id IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_payment_alloc_company ON payment_allocations(company_id);

    CREATE TABLE IF NOT EXISTS bank_transactions (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      tx_date TEXT NOT NULL,
      description TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      reference TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('unmatched', 'matched', 'ignored')),
      matched_journal_entry_id TEXT REFERENCES journal_entries(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bank_tx_company ON bank_transactions(company_id, tx_date);

    CREATE TABLE IF NOT EXISTS accounting_periods (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      period_ym TEXT NOT NULL,
      locked_at TEXT NOT NULL,
      locked_by TEXT NOT NULL,
      UNIQUE(company_id, period_ym)
    );
    CREATE INDEX IF NOT EXISTS idx_periods_company ON accounting_periods(company_id);

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_log_company ON audit_log(company_id, created_at);

    -- Immutability Triggers (Section 4 & 7: Posted entries and audit trails cannot be edited or deleted)
    CREATE TRIGGER IF NOT EXISTS trg_journal_lines_no_update
    BEFORE UPDATE ON journal_lines
    BEGIN
      SELECT RAISE(ABORT, 'Posted journal lines are immutable. Create a reversing entry instead.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_journal_lines_no_delete
    BEFORE DELETE ON journal_lines
    BEGIN
      SELECT RAISE(ABORT, 'Posted journal lines cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_journal_entries_no_delete
    BEFORE DELETE ON journal_entries
    BEGIN
      SELECT RAISE(ABORT, 'Posted journal entries cannot be deleted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_journal_entries_immutable
    BEFORE UPDATE ON journal_entries
    WHEN OLD.id != NEW.id
      OR OLD.company_id != NEW.company_id
      OR OLD.entry_date != NEW.entry_date
      OR OLD.description != NEW.description
      OR OLD.source_type != NEW.source_type
      OR IFNULL(OLD.source_id, '') != IFNULL(NEW.source_id, '')
      OR IFNULL(OLD.reverses_entry_id, '') != IFNULL(NEW.reverses_entry_id, '')
      OR OLD.is_reversed = 1
      OR NEW.is_reversed != 1
    BEGIN
      SELECT RAISE(ABORT, 'Posted journal entries are immutable. Only reversal flagging is permitted.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
    BEFORE UPDATE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'Audit log records are immutable.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
    BEFORE DELETE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'Audit log records cannot be deleted.');
    END;
  `);
}
