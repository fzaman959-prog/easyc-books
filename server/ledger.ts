import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  Account,
  AccountType,
  AccountingPeriod,
  AuditLogEntry,
  BankTransaction,
  Bill,
  BooksCheckResult,
  Company,
  Contact,
  DashboardSummary,
  FinancialReports,
  Invoice,
  JournalEntry,
  JournalLine,
  TaxRate,
  UserRole,
} from '../src/shared/types.ts';

export class LedgerError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function todayYmd(): string {
  return new Date().toISOString().slice(0, 10);
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error if transaction already closed
    }
    throw err;
  }
}

export function assertRole(actorRole: UserRole, allowed: UserRole[]): void {
  if (!allowed.includes(actorRole)) {
    throw new LedgerError(
      `Permission denied for role "${actorRole}". Required: ${allowed.join(' or ')}.`,
      403,
    );
  }
}

export function assertCompanyExists(db: DatabaseSync, companyId: string): Company {
  const row = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as Company | undefined;
  if (!row) {
    throw new LedgerError('Company not found.', 404);
  }
  return row;
}

export function assertPeriodOpen(db: DatabaseSync, companyId: string, accountingDate: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(accountingDate)) {
    throw new LedgerError(`Invalid accounting date "${accountingDate}". Use YYYY-MM-DD.`);
  }
  const ym = accountingDate.slice(0, 7);
  const locked = db
    .prepare('SELECT id, locked_by FROM accounting_periods WHERE company_id = ? AND period_ym = ?')
    .get(companyId, ym) as { id: string; locked_by: string } | undefined;
  if (locked) {
    throw new LedgerError(
      `Accounting period ${ym} is locked (closed by ${locked.locked_by}). Unlock the period or use an open date.`,
      409,
    );
  }
}

export function appendAuditLog(
  db: DatabaseSync,
  companyId: string,
  actor: string,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown>,
): void {
  db.prepare(
    `INSERT INTO audit_log (id, company_id, actor, action, entity_type, entity_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(uid('aud'), companyId, actor, action, entityType, entityId, JSON.stringify(details), nowIso());
}

export function getSystemAccount(db: DatabaseSync, companyId: string, systemKey: string): Account {
  const acc = db
    .prepare('SELECT * FROM accounts WHERE company_id = ? AND system_key = ?')
    .get(companyId, systemKey) as Account | undefined;
  if (!acc) {
    throw new LedgerError(`System account "${systemKey}" is missing for this company.`, 500);
  }
  return acc;
}

interface JournalLineInput {
  account_id: string;
  debit_cents: number;
  credit_cents: number;
  memo?: string;
}

export function postJournalEntry(
  db: DatabaseSync,
  input: {
    company_id: string;
    entry_date: string;
    description: string;
    source_type: string;
    source_id?: string | null;
    reverses_entry_id?: string | null;
    created_by: string;
    lines: JournalLineInput[];
  },
): string {
  assertPeriodOpen(db, input.company_id, input.entry_date);

  if (input.lines.length < 2) {
    throw new LedgerError('A double-entry journal entry requires at least 2 lines.');
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (const line of input.lines) {
    if (!Number.isInteger(line.debit_cents) || !Number.isInteger(line.credit_cents)) {
      throw new LedgerError('All ledger amounts must be whole integer minor units.');
    }
    if (line.debit_cents < 0 || line.credit_cents < 0) {
      throw new LedgerError('Debit and credit amounts cannot be negative.');
    }
    if ((line.debit_cents > 0 && line.credit_cents > 0) || (line.debit_cents === 0 && line.credit_cents === 0)) {
      throw new LedgerError('Each journal line must have either a debit or a credit, not both or zero.');
    }

    const accountExists = db
      .prepare('SELECT id FROM accounts WHERE id = ? AND company_id = ?')
      .get(line.account_id, input.company_id);
    if (!accountExists) {
      throw new LedgerError('Referenced account does not belong to this company.', 400);
    }

    totalDebit += line.debit_cents;
    totalCredit += line.credit_cents;
  }

  if (totalDebit <= 0 || totalDebit !== totalCredit) {
    throw new LedgerError(
      `Unbalanced entry rejected: debits (${totalDebit}) must equal credits (${totalCredit}).`,
    );
  }

  const entryId = uid('je');
  db.prepare(
    `INSERT INTO journal_entries
      (id, company_id, entry_date, description, source_type, source_id, reverses_entry_id, is_reversed, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(
    entryId,
    input.company_id,
    input.entry_date,
    input.description,
    input.source_type,
    input.source_id ?? null,
    input.reverses_entry_id ?? null,
    input.created_by,
    nowIso(),
  );

  const insertLine = db.prepare(
    `INSERT INTO journal_lines (id, company_id, journal_entry_id, account_id, debit_cents, credit_cents, memo)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  for (const line of input.lines) {
    insertLine.run(
      uid('jl'),
      input.company_id,
      entryId,
      line.account_id,
      line.debit_cents,
      line.credit_cents,
      line.memo ?? '',
    );
  }

  return entryId;
}

export function reverseJournalEntry(
  db: DatabaseSync,
  companyId: string,
  entryId: string,
  actorName: string,
  actorRole: UserRole,
  reason: string,
  reversalDate?: string,
): string {
  assertRole(actorRole, ['Owner', 'Admin']);

  return withTransaction(db, () => {
    const orig = db
      .prepare('SELECT * FROM journal_entries WHERE id = ? AND company_id = ?')
      .get(entryId, companyId) as
      | {
          id: string;
          entry_date: string;
          description: string;
          source_type: string;
          source_id: string | null;
          is_reversed: number;
        }
      | undefined;

    if (!orig) {
      throw new LedgerError('Journal entry not found.', 404);
    }
    if (orig.is_reversed === 1) {
      throw new LedgerError('This journal entry has already been reversed.', 409);
    }

    const lines = db
      .prepare('SELECT account_id, debit_cents, credit_cents, memo FROM journal_lines WHERE journal_entry_id = ?')
      .all(entryId) as Array<{
      account_id: string;
      debit_cents: number;
      credit_cents: number;
      memo: string;
    }>;

    const effDate = reversalDate ?? todayYmd();
    assertPeriodOpen(db, companyId, orig.entry_date);
    assertPeriodOpen(db, companyId, effDate);

    const reversalId = postJournalEntry(db, {
      company_id: companyId,
      entry_date: effDate,
      description: `Reversal: ${orig.description}${reason ? ` (${reason})` : ''}`,
      source_type: 'reversal',
      source_id: orig.id,
      reverses_entry_id: orig.id,
      created_by: actorName,
      lines: lines.map((l) => ({
        account_id: l.account_id,
        debit_cents: l.credit_cents,
        credit_cents: l.debit_cents,
        memo: `Reversal of ${orig.id}${l.memo ? `: ${l.memo}` : ''}`,
      })),
    });

    db.prepare('UPDATE journal_entries SET is_reversed = 1 WHERE id = ? AND company_id = ?').run(entryId, companyId);

    appendAuditLog(db, companyId, actorName, 'journal.reversed', 'journal_entry', entryId, {
      reversal_entry_id: reversalId,
      reason,
      reversal_date: effDate,
    });

    return reversalId;
  });
}

// Country Starter Templates (Section 6 & 7: Never hardcode country or tax rates)
interface CountryTemplate {
  currency: string;
  taxLabel: string;
  taxRates: Array<{ name: string; rate_bps: number; is_inclusive: number }>;
}

const COUNTRY_TEMPLATES: Record<string, CountryTemplate> = {
  US: {
    currency: 'USD',
    taxLabel: 'Sales Tax',
    taxRates: [
      { name: 'No Tax (0%)', rate_bps: 0, is_inclusive: 0 },
      { name: 'State Sales Tax (8.25%)', rate_bps: 825, is_inclusive: 0 },
      { name: 'City Sales Tax (6.00%)', rate_bps: 600, is_inclusive: 0 },
    ],
  },
  CA: {
    currency: 'CAD',
    taxLabel: 'GST/HST',
    taxRates: [
      { name: 'Zero-Rated (0%)', rate_bps: 0, is_inclusive: 0 },
      { name: 'GST (5%)', rate_bps: 500, is_inclusive: 0 },
      { name: 'HST Ontario (13%)', rate_bps: 1300, is_inclusive: 0 },
    ],
  },
  UK: {
    currency: 'GBP',
    taxLabel: 'VAT',
    taxRates: [
      { name: 'Zero VAT (0%)', rate_bps: 0, is_inclusive: 0 },
      { name: 'Standard VAT (20%)', rate_bps: 2000, is_inclusive: 0 },
      { name: 'Reduced VAT (5%)', rate_bps: 500, is_inclusive: 0 },
    ],
  },
  AU: {
    currency: 'AUD',
    taxLabel: 'GST',
    taxRates: [
      { name: 'GST Free (0%)', rate_bps: 0, is_inclusive: 0 },
      { name: 'GST (10% Inclusive)', rate_bps: 1000, is_inclusive: 1 },
    ],
  },
  DE: {
    currency: 'EUR',
    taxLabel: 'MwSt / VAT',
    taxRates: [
      { name: 'Tax Exempt (0%)', rate_bps: 0, is_inclusive: 0 },
      { name: 'Standard MwSt (19%)', rate_bps: 1900, is_inclusive: 0 },
      { name: 'Reduced MwSt (7%)', rate_bps: 700, is_inclusive: 0 },
    ],
  },
};

function seedCompanyAccountsAndTaxes(db: DatabaseSync, companyId: string, country: string): void {
  const tpl = COUNTRY_TEMPLATES[country] ?? COUNTRY_TEMPLATES.US;

  const starterAccounts: Array<{
    code: string;
    name: string;
    friendly_label: string;
    type: AccountType;
    system_key: string | null;
    is_system: number;
  }> = [
    { code: '1000', name: 'Business Bank Account', friendly_label: 'Cash & Bank', type: 'asset', system_key: 'bank', is_system: 1 },
    { code: '1100', name: 'Accounts Receivable', friendly_label: 'Money Owed to You', type: 'asset', system_key: 'ar', is_system: 1 },
    { code: '1200', name: 'Input Tax Recoverable', friendly_label: 'Tax Paid on Purchases', type: 'asset', system_key: 'tax_input', is_system: 1 },
    { code: '1500', name: 'Office Equipment', friendly_label: 'Equipment & Gear', type: 'asset', system_key: null, is_system: 0 },
    { code: '2000', name: 'Accounts Payable', friendly_label: 'Bills You Owe', type: 'liability', system_key: 'ap', is_system: 1 },
    { code: '2100', name: `${tpl.taxLabel} Payable`, friendly_label: `${tpl.taxLabel} Collected`, type: 'liability', system_key: 'tax_output', is_system: 1 },
    { code: '3000', name: "Owner's Equity", friendly_label: 'Owner Investment', type: 'equity', system_key: 'equity', is_system: 1 },
    { code: '4000', name: 'Sales & Services Revenue', friendly_label: 'Client & Product Sales', type: 'income', system_key: 'sales', is_system: 1 },
    { code: '4100', name: 'Consulting & Retainers', friendly_label: 'Consulting Income', type: 'income', system_key: null, is_system: 0 },
    { code: '4900', name: 'Other Income', friendly_label: 'Other Money In', type: 'income', system_key: 'other_income', is_system: 0 },
    { code: '5000', name: 'Cost of Goods & Contractors', friendly_label: 'Materials & Contractors', type: 'expense', system_key: null, is_system: 0 },
    { code: '6100', name: 'Software & Subscriptions', friendly_label: 'Software & Cloud Tools', type: 'expense', system_key: null, is_system: 0 },
    { code: '6200', name: 'Rent & Workspace', friendly_label: 'Office Rent & Utilities', type: 'expense', system_key: null, is_system: 0 },
    { code: '6300', name: 'Marketing & Advertising', friendly_label: 'Marketing & Ads', type: 'expense', system_key: null, is_system: 0 },
    { code: '6400', name: 'Travel & Meals', friendly_label: 'Travel, Fuel & Meals', type: 'expense', system_key: null, is_system: 0 },
    { code: '6500', name: 'Professional Fees', friendly_label: 'Legal & Accounting Fees', type: 'expense', system_key: null, is_system: 0 },
    { code: '6900', name: 'General Operating Expenses', friendly_label: 'Office Supplies & Misc', type: 'expense', system_key: 'other_expense', is_system: 0 },
  ];

  const insertAcc = db.prepare(
    `INSERT INTO accounts (id, company_id, code, name, friendly_label, type, system_key, is_system)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  let taxOutputId = '';
  for (const acc of starterAccounts) {
    const id = uid('acc');
    if (acc.system_key === 'tax_output') taxOutputId = id;
    insertAcc.run(id, companyId, acc.code, acc.name, acc.friendly_label, acc.type, acc.system_key, acc.is_system);
  }

  const insertTax = db.prepare(
    `INSERT INTO tax_rates (id, company_id, name, rate_bps, is_inclusive, account_id, is_active)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
  );
  for (const tr of tpl.taxRates) {
    insertTax.run(uid('tax'), companyId, tr.name, tr.rate_bps, tr.is_inclusive, taxOutputId);
  }
}

export function createCompanyWithSeed(
  db: DatabaseSync,
  input: {
    name: string;
    country: string;
    currency?: string;
    fiscal_year_start_month?: number;
    tax_id?: string;
    address?: string;
    owner_name: string;
    owner_email: string;
    opening_cash_cents?: number;
  },
): Company {
  const tpl = COUNTRY_TEMPLATES[input.country] ?? COUNTRY_TEMPLATES.US;
  const currency = (input.currency ?? tpl.currency).toUpperCase();

  return withTransaction(db, () => {
    const companyId = uid('comp');
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO companies (id, name, country, currency, fiscal_year_start_month, tax_id, address, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      companyId,
      input.name.trim(),
      input.country,
      currency,
      input.fiscal_year_start_month ?? 1,
      input.tax_id ?? '',
      input.address ?? '',
      createdAt,
    );

    db.prepare(
      `INSERT INTO memberships (id, company_id, user_name, user_email, role)
       VALUES (?, ?, ?, ?, 'Owner')`,
    ).run(uid('mem'), companyId, input.owner_name, input.owner_email);

    seedCompanyAccountsAndTaxes(db, companyId, input.country);

    if (input.opening_cash_cents && input.opening_cash_cents > 0) {
      const bank = getSystemAccount(db, companyId, 'bank');
      const equity = getSystemAccount(db, companyId, 'equity');
      postJournalEntry(db, {
        company_id: companyId,
        entry_date: todayYmd(),
        description: 'Opening cash balance from owner',
        source_type: 'manual',
        created_by: input.owner_name,
        lines: [
          { account_id: bank.id, debit_cents: input.opening_cash_cents, credit_cents: 0, memo: 'Opening deposit' },
          { account_id: equity.id, debit_cents: 0, credit_cents: input.opening_cash_cents, memo: 'Owner equity' },
        ],
      });
    }

    appendAuditLog(db, companyId, input.owner_name, 'company.created', 'company', companyId, {
      name: input.name,
      country: input.country,
      currency,
    });

    return assertCompanyExists(db, companyId);
  });
}

function nextSequentialNumber(db: DatabaseSync, companyId: string, table: 'invoices' | 'bills', prefix: string): string {
  const col = table === 'invoices' ? 'invoice_number' : 'bill_number';
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM ${table} WHERE company_id = ?`)
    .get(companyId) as { cnt: number };
  const next = (row?.cnt ?? 0) + 1;
  const candidate = `${prefix}-${String(next).padStart(4, '0')}`;
  const exists = db.prepare(`SELECT id FROM ${table} WHERE company_id = ? AND ${col} = ?`).get(companyId, candidate);
  if (!exists) return candidate;
  return `${prefix}-${String(next + 1).padStart(4, '0')}`;
}

export function createAndPostInvoice(
  db: DatabaseSync,
  companyId: string,
  actorName: string,
  actorRole: UserRole,
  input: {
    contact_id: string;
    issue_date: string;
    due_date: string;
    notes?: string;
    lines: Array<{
      description: string;
      quantity: number;
      unit_price_cents: number;
      account_id: string;
      tax_rate_id?: string | null;
    }>;
  },
): Invoice {
  assertRole(actorRole, ['Owner', 'Admin', 'Staff']);
  const company = assertCompanyExists(db, companyId);

  return withTransaction(db, () => {
    assertPeriodOpen(db, companyId, input.issue_date);

    const contact = db
      .prepare('SELECT id, name FROM contacts WHERE id = ? AND company_id = ?')
      .get(input.contact_id, companyId) as { id: string; name: string } | undefined;
    if (!contact) {
      throw new LedgerError('Customer not found in this company.', 404);
    }

    if (!input.lines.length) {
      throw new LedgerError('Invoice must have at least one line item.');
    }

    const arAcc = getSystemAccount(db, companyId, 'ar');
    const taxOutputAcc = getSystemAccount(db, companyId, 'tax_output');

    let subtotalCents = 0;
    let taxCents = 0;
    const incomeCredits = new Map<string, number>();
    const preparedLines: Array<{
      description: string;
      quantity: number;
      unit_price_cents: number;
      account_id: string;
      tax_rate_id: string | null;
      line_subtotal_cents: number;
      line_tax_cents: number;
    }> = [];

    for (const line of input.lines) {
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
        throw new LedgerError('Line quantity must be a positive whole number.');
      }
      if (!Number.isInteger(line.unit_price_cents) || line.unit_price_cents < 0) {
        throw new LedgerError('Unit price must be a non-negative integer minor unit.');
      }

      const acc = db
        .prepare("SELECT id, type FROM accounts WHERE id = ? AND company_id = ? AND type = 'income'")
        .get(line.account_id, companyId) as { id: string; type: string } | undefined;
      if (!acc) {
        throw new LedgerError('Invoice line account must be an income account in this company.');
      }

      let lineTaxRate: TaxRate | undefined;
      if (line.tax_rate_id) {
        lineTaxRate = db
          .prepare('SELECT * FROM tax_rates WHERE id = ? AND company_id = ?')
          .get(line.tax_rate_id, companyId) as TaxRate | undefined;
        if (!lineTaxRate) {
          throw new LedgerError('Tax rate not found in this company.');
        }
      }

      const grossLine = line.quantity * line.unit_price_cents;
      let lineSubtotal = grossLine;
      let lineTax = 0;

      if (lineTaxRate && lineTaxRate.rate_bps > 0) {
        if (lineTaxRate.is_inclusive) {
          lineTax = Math.round((grossLine * lineTaxRate.rate_bps) / (10000 + lineTaxRate.rate_bps));
          lineSubtotal = grossLine - lineTax;
        } else {
          lineTax = Math.round((grossLine * lineTaxRate.rate_bps) / 10000);
          lineSubtotal = grossLine;
        }
      }

      subtotalCents += lineSubtotal;
      taxCents += lineTax;
      incomeCredits.set(line.account_id, (incomeCredits.get(line.account_id) ?? 0) + lineSubtotal);

      preparedLines.push({
        description: line.description.trim(),
        quantity: line.quantity,
        unit_price_cents: line.unit_price_cents,
        account_id: line.account_id,
        tax_rate_id: line.tax_rate_id ?? null,
        line_subtotal_cents: lineSubtotal,
        line_tax_cents: lineTax,
      });
    }

    const totalCents = subtotalCents + taxCents;
    if (totalCents <= 0) {
      throw new LedgerError('Invoice total must be greater than zero.');
    }

    const invoiceId = uid('inv');
    const invoiceNumber = nextSequentialNumber(db, companyId, 'invoices', 'INV');

    const jeLines: JournalLineInput[] = [
      {
        account_id: arAcc.id,
        debit_cents: totalCents,
        credit_cents: 0,
        memo: `${invoiceNumber} — ${contact.name}`,
      },
    ];

    for (const [accId, amt] of incomeCredits.entries()) {
      if (amt > 0) {
        jeLines.push({
          account_id: accId,
          debit_cents: 0,
          credit_cents: amt,
          memo: `${invoiceNumber} revenue`,
        });
      }
    }

    if (taxCents > 0) {
      jeLines.push({
        account_id: taxOutputAcc.id,
        debit_cents: 0,
        credit_cents: taxCents,
        memo: `${invoiceNumber} tax collected`,
      });
    }

    const journalEntryId = postJournalEntry(db, {
      company_id: companyId,
      entry_date: input.issue_date,
      description: `Invoice ${invoiceNumber} to ${contact.name}`,
      source_type: 'invoice',
      source_id: invoiceId,
      created_by: actorName,
      lines: jeLines,
    });

    db.prepare(
      `INSERT INTO invoices
        (id, company_id, invoice_number, contact_id, issue_date, due_date, currency, subtotal_cents, tax_cents, total_cents, status, notes, journal_entry_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?)`,
    ).run(
      invoiceId,
      companyId,
      invoiceNumber,
      contact.id,
      input.issue_date,
      input.due_date,
      company.currency,
      subtotalCents,
      taxCents,
      totalCents,
      input.notes ?? '',
      journalEntryId,
      nowIso(),
    );

    const insertLine = db.prepare(
      `INSERT INTO invoice_lines
        (id, company_id, invoice_id, description, quantity, unit_price_cents, account_id, tax_rate_id, line_subtotal_cents, line_tax_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const pl of preparedLines) {
      insertLine.run(
        uid('invl'),
        companyId,
        invoiceId,
        pl.description,
        pl.quantity,
        pl.unit_price_cents,
        pl.account_id,
        pl.tax_rate_id,
        pl.line_subtotal_cents,
        pl.line_tax_cents,
      );
    }

    appendAuditLog(db, companyId, actorName, 'invoice.posted', 'invoice', invoiceId, {
      invoice_number: invoiceNumber,
      contact_name: contact.name,
      total_cents: totalCents,
    });

    return getInvoiceById(db, companyId, invoiceId);
  });
}

export function voidInvoice(
  db: DatabaseSync,
  companyId: string,
  invoiceId: string,
  actorName: string,
  actorRole: UserRole,
  reason = 'Voided by user',
): Invoice {
  assertRole(actorRole, ['Owner', 'Admin']);

  const inv = db
    .prepare('SELECT * FROM invoices WHERE id = ? AND company_id = ?')
    .get(invoiceId, companyId) as
    | { id: string; invoice_number: string; status: string; journal_entry_id: string; issue_date: string }
    | undefined;

  if (!inv) {
    throw new LedgerError('Invoice not found.', 404);
  }
  if (inv.status === 'voided') {
    throw new LedgerError('Invoice is already voided.', 409);
  }

  const paid = db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) as paid FROM payment_allocations WHERE invoice_id = ? AND company_id = ?')
    .get(invoiceId, companyId) as { paid: number };
  if (paid.paid > 0) {
    throw new LedgerError(
      'Cannot void an invoice that already has payments recorded against it. Reverse the payment entry first.',
      409,
    );
  }

  reverseJournalEntry(db, companyId, inv.journal_entry_id, actorName, actorRole, `Void ${inv.invoice_number}: ${reason}`, inv.issue_date);

  withTransaction(db, () => {
    db.prepare("UPDATE invoices SET status = 'voided' WHERE id = ? AND company_id = ?").run(invoiceId, companyId);
    appendAuditLog(db, companyId, actorName, 'invoice.voided', 'invoice', invoiceId, {
      invoice_number: inv.invoice_number,
      reason,
    });
  });

  return getInvoiceById(db, companyId, invoiceId);
}

export function recordInvoicePayment(
  db: DatabaseSync,
  companyId: string,
  invoiceId: string,
  actorName: string,
  actorRole: UserRole,
  input: {
    payment_date: string;
    amount_cents: number;
    method?: string;
    reference?: string;
    bank_account_id?: string;
  },
): Invoice {
  assertRole(actorRole, ['Owner', 'Admin', 'Staff']);
  assertCompanyExists(db, companyId);

  return withTransaction(db, () => {
    assertPeriodOpen(db, companyId, input.payment_date);

    if (!Number.isInteger(input.amount_cents) || input.amount_cents <= 0) {
      throw new LedgerError('Payment amount must be a positive whole minor unit.');
    }

    const inv = getInvoiceById(db, companyId, invoiceId);
    if (inv.status === 'voided') {
      throw new LedgerError('Cannot record payment on a voided invoice.', 409);
    }
    if (input.amount_cents > inv.owed_cents) {
      throw new LedgerError(
        `Payment (${input.amount_cents}) exceeds remaining amount owed (${inv.owed_cents}).`,
        400,
      );
    }

    const arAcc = getSystemAccount(db, companyId, 'ar');
    const bankAcc = input.bank_account_id
      ? (db
          .prepare("SELECT * FROM accounts WHERE id = ? AND company_id = ? AND type = 'asset'")
          .get(input.bank_account_id, companyId) as Account | undefined)
      : getSystemAccount(db, companyId, 'bank');

    if (!bankAcc) {
      throw new LedgerError('Bank account not found.');
    }

    const paymentId = uid('pay');
    const journalEntryId = postJournalEntry(db, {
      company_id: companyId,
      entry_date: input.payment_date,
      description: `Payment received for ${inv.invoice_number} (${inv.contact_name})`,
      source_type: 'payment',
      source_id: paymentId,
      created_by: actorName,
      lines: [
        {
          account_id: bankAcc.id,
          debit_cents: input.amount_cents,
          credit_cents: 0,
          memo: `${inv.invoice_number} deposit`,
        },
        {
          account_id: arAcc.id,
          debit_cents: 0,
          credit_cents: input.amount_cents,
          memo: `${inv.invoice_number} settled`,
        },
      ],
    });

    db.prepare(
      `INSERT INTO payments
        (id, company_id, direction, payment_date, contact_id, bank_account_id, amount_cents, method, reference, journal_entry_id, created_at)
       VALUES (?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      paymentId,
      companyId,
      input.payment_date,
      inv.contact_id,
      bankAcc.id,
      input.amount_cents,
      input.method ?? 'Bank Transfer',
      input.reference ?? '',
      journalEntryId,
      nowIso(),
    );

    db.prepare(
      `INSERT INTO payment_allocations (id, company_id, payment_id, invoice_id, bill_id, amount_cents)
       VALUES (?, ?, ?, ?, NULL, ?)`,
    ).run(uid('alloc'), companyId, paymentId, invoiceId, input.amount_cents);

    appendAuditLog(db, companyId, actorName, 'payment.received', 'invoice', invoiceId, {
      payment_id: paymentId,
      invoice_number: inv.invoice_number,
      amount_cents: input.amount_cents,
      payment_date: input.payment_date,
    });

    return getInvoiceById(db, companyId, invoiceId);
  });
}

export function recordExpenseOrBill(
  db: DatabaseSync,
  companyId: string,
  actorName: string,
  actorRole: UserRole,
  input: {
    contact_id?: string | null;
    bill_date: string;
    due_date?: string;
    category_account_id: string;
    tax_rate_id?: string | null;
    amount_cents: number;
    paid_immediately: boolean;
    description: string;
    receipt_data_url?: string | null;
    receipt_filename?: string | null;
  },
): Bill {
  assertRole(actorRole, ['Owner', 'Admin', 'Staff']);
  assertCompanyExists(db, companyId);

  return withTransaction(db, () => {
    assertPeriodOpen(db, companyId, input.bill_date);

    if (!Number.isInteger(input.amount_cents) || input.amount_cents <= 0) {
      throw new LedgerError('Amount must be positive.');
    }

    const expenseAcc = db
      .prepare("SELECT * FROM accounts WHERE id = ? AND company_id = ? AND type IN ('expense', 'asset')")
      .get(input.category_account_id, companyId) as Account | undefined;
    if (!expenseAcc) {
      throw new LedgerError('Selected category account not found.');
    }

    let supplierName = 'Direct Expense';
    if (input.contact_id) {
      const contact = db
        .prepare('SELECT id, name FROM contacts WHERE id = ? AND company_id = ?')
        .get(input.contact_id, companyId) as { id: string; name: string } | undefined;
      if (!contact) {
        throw new LedgerError('Supplier not found in this company.');
      }
      supplierName = contact.name;
    }

    let taxRate: TaxRate | undefined;
    if (input.tax_rate_id) {
      taxRate = db
        .prepare('SELECT * FROM tax_rates WHERE id = ? AND company_id = ?')
        .get(input.tax_rate_id, companyId) as TaxRate | undefined;
      if (!taxRate) throw new LedgerError('Tax rate not found.');
    }

    let subtotalCents = input.amount_cents;
    let taxCents = 0;
    if (taxRate && taxRate.rate_bps > 0) {
      if (taxRate.is_inclusive) {
        taxCents = Math.round((input.amount_cents * taxRate.rate_bps) / (10000 + taxRate.rate_bps));
        subtotalCents = input.amount_cents - taxCents;
      } else {
        taxCents = Math.round((input.amount_cents * taxRate.rate_bps) / 10000);
        subtotalCents = input.amount_cents;
      }
    }
    const totalCents = subtotalCents + taxCents;

    const bankAcc = getSystemAccount(db, companyId, 'bank');
    const apAcc = getSystemAccount(db, companyId, 'ap');
    const taxInputAcc = getSystemAccount(db, companyId, 'tax_input');

    const billId = uid('bill');
    const billNumber = nextSequentialNumber(db, companyId, 'bills', input.paid_immediately ? 'EXP' : 'BILL');

    const jeLines: JournalLineInput[] = [
      {
        account_id: expenseAcc.id,
        debit_cents: subtotalCents,
        credit_cents: 0,
        memo: `${billNumber} — ${input.description}`,
      },
    ];

    if (taxCents > 0) {
      jeLines.push({
        account_id: taxInputAcc.id,
        debit_cents: taxCents,
        credit_cents: 0,
        memo: `${billNumber} input tax`,
      });
    }

    jeLines.push({
      account_id: input.paid_immediately ? bankAcc.id : apAcc.id,
      debit_cents: 0,
      credit_cents: totalCents,
      memo: input.paid_immediately ? `${billNumber} paid from bank` : `${billNumber} payable to ${supplierName}`,
    });

    const journalEntryId = postJournalEntry(db, {
      company_id: companyId,
      entry_date: input.bill_date,
      description: `${input.paid_immediately ? 'Expense' : 'Bill'} ${billNumber}: ${input.description}`,
      source_type: input.paid_immediately ? 'expense' : 'bill',
      source_id: billId,
      created_by: actorName,
      lines: jeLines,
    });

    db.prepare(
      `INSERT INTO bills
        (id, company_id, bill_number, contact_id, bill_date, due_date, category_account_id, tax_rate_id, subtotal_cents, tax_cents, total_cents, paid_immediately, status, description, receipt_data_url, receipt_filename, journal_entry_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?, ?)`,
    ).run(
      billId,
      companyId,
      billNumber,
      input.contact_id ?? null,
      input.bill_date,
      input.due_date ?? input.bill_date,
      expenseAcc.id,
      input.tax_rate_id ?? null,
      subtotalCents,
      taxCents,
      totalCents,
      input.paid_immediately ? 1 : 0,
      input.description.trim(),
      input.receipt_data_url ?? null,
      input.receipt_filename ?? null,
      journalEntryId,
      nowIso(),
    );

    appendAuditLog(db, companyId, actorName, input.paid_immediately ? 'expense.recorded' : 'bill.posted', 'bill', billId, {
      bill_number: billNumber,
      total_cents: totalCents,
      paid_immediately: input.paid_immediately,
    });

    return getBillById(db, companyId, billId);
  });
}

export function payBill(
  db: DatabaseSync,
  companyId: string,
  billId: string,
  actorName: string,
  actorRole: UserRole,
  input: {
    payment_date: string;
    amount_cents: number;
    method?: string;
    reference?: string;
  },
): Bill {
  assertRole(actorRole, ['Owner', 'Admin', 'Staff']);
  assertCompanyExists(db, companyId);

  return withTransaction(db, () => {
    assertPeriodOpen(db, companyId, input.payment_date);
    if (!Number.isInteger(input.amount_cents) || input.amount_cents <= 0) {
      throw new LedgerError('Payment amount must be positive.');
    }

    const bill = getBillById(db, companyId, billId);
    if (bill.status === 'voided') {
      throw new LedgerError('Cannot pay a voided bill.', 409);
    }
    if (input.amount_cents > bill.owed_cents) {
      throw new LedgerError('Payment exceeds remaining balance owed on this bill.');
    }

    const bankAcc = getSystemAccount(db, companyId, 'bank');
    const apAcc = getSystemAccount(db, companyId, 'ap');
    const paymentId = uid('pay');

    const journalEntryId = postJournalEntry(db, {
      company_id: companyId,
      entry_date: input.payment_date,
      description: `Bill payment for ${bill.bill_number} (${bill.contact_name})`,
      source_type: 'payment',
      source_id: paymentId,
      created_by: actorName,
      lines: [
        { account_id: apAcc.id, debit_cents: input.amount_cents, credit_cents: 0, memo: `${bill.bill_number} settled` },
        { account_id: bankAcc.id, debit_cents: 0, credit_cents: input.amount_cents, memo: `${bill.bill_number} paid` },
      ],
    });

    db.prepare(
      `INSERT INTO payments
        (id, company_id, direction, payment_date, contact_id, bank_account_id, amount_cents, method, reference, journal_entry_id, created_at)
       VALUES (?, ?, 'outbound', ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      paymentId,
      companyId,
      input.payment_date,
      bill.contact_id ?? null,
      bankAcc.id,
      input.amount_cents,
      input.method ?? 'Bank Transfer',
      input.reference ?? '',
      journalEntryId,
      nowIso(),
    );

    db.prepare(
      `INSERT INTO payment_allocations (id, company_id, payment_id, invoice_id, bill_id, amount_cents)
       VALUES (?, ?, ?, NULL, ?, ?)`,
    ).run(uid('alloc'), companyId, paymentId, billId, input.amount_cents);

    appendAuditLog(db, companyId, actorName, 'bill.paid', 'bill', billId, {
      bill_number: bill.bill_number,
      amount_cents: input.amount_cents,
    });

    return getBillById(db, companyId, billId);
  });
}

export function voidBill(
  db: DatabaseSync,
  companyId: string,
  billId: string,
  actorName: string,
  actorRole: UserRole,
  reason = 'Voided by user',
): Bill {
  assertRole(actorRole, ['Owner', 'Admin']);

  const bill = db
    .prepare('SELECT * FROM bills WHERE id = ? AND company_id = ?')
    .get(billId, companyId) as
    | { id: string; bill_number: string; status: string; journal_entry_id: string; bill_date: string }
    | undefined;
  if (!bill) throw new LedgerError('Expense/bill not found.', 404);
  if (bill.status === 'voided') throw new LedgerError('Already voided.', 409);

  const paid = db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) as paid FROM payment_allocations WHERE bill_id = ? AND company_id = ?')
    .get(billId, companyId) as { paid: number };
  if (paid.paid > 0) {
    throw new LedgerError('Cannot void a bill that has bill payments allocated. Reverse the payment entry first.', 409);
  }

  reverseJournalEntry(db, companyId, bill.journal_entry_id, actorName, actorRole, `Void ${bill.bill_number}: ${reason}`, bill.bill_date);

  withTransaction(db, () => {
    db.prepare("UPDATE bills SET status = 'voided' WHERE id = ? AND company_id = ?").run(billId, companyId);
    appendAuditLog(db, companyId, actorName, 'bill.voided', 'bill', billId, {
      bill_number: bill.bill_number,
      reason,
    });
  });

  return getBillById(db, companyId, billId);
}

// Queries calculating balances from the ledger/allocations (Rule #2: documents don't store balances)
export function listInvoices(db: DatabaseSync, companyId: string): Invoice[] {
  const today = todayYmd();
  const rows = db
    .prepare(
      `SELECT i.*, c.name AS contact_name, c.email AS contact_email,
              COALESCE((
                SELECT SUM(pa.amount_cents)
                FROM payment_allocations pa
                JOIN payments p ON p.id = pa.payment_id
                JOIN journal_entries je ON je.id = p.journal_entry_id
                WHERE pa.invoice_id = i.id AND pa.company_id = i.company_id AND je.is_reversed = 0
              ), 0) AS paid_cents
       FROM invoices i
       JOIN contacts c ON c.id = i.contact_id
       WHERE i.company_id = ?
       ORDER BY i.issue_date DESC, i.invoice_number DESC`,
    )
    .all(companyId) as unknown as Array<Invoice & { paid_cents: number }>;

  return rows.map((r) => {
    const paidCents = r.status === 'voided' ? 0 : r.paid_cents;
    const owedCents = r.status === 'voided' ? 0 : Math.max(0, r.total_cents - paidCents);
    let paymentStatus: Invoice['payment_status'] = 'unpaid';
    if (r.status === 'voided') {
      paymentStatus = 'voided';
    } else if (owedCents === 0) {
      paymentStatus = 'paid';
    } else if (paidCents > 0) {
      paymentStatus = r.due_date < today ? 'overdue' : 'partial';
    } else if (r.due_date < today) {
      paymentStatus = 'overdue';
    }

    return {
      ...r,
      paid_cents: paidCents,
      owed_cents: owedCents,
      payment_status: paymentStatus,
    };
  });
}

export function getInvoiceById(db: DatabaseSync, companyId: string, invoiceId: string): Invoice {
  const all = listInvoices(db, companyId);
  const inv = all.find((x) => x.id === invoiceId);
  if (!inv) throw new LedgerError('Invoice not found.', 404);

  const lines = db
    .prepare(
      `SELECT il.*, a.name AS account_name, tr.name AS tax_rate_name
       FROM invoice_lines il
       JOIN accounts a ON a.id = il.account_id
       LEFT JOIN tax_rates tr ON tr.id = il.tax_rate_id
       WHERE il.invoice_id = ? AND il.company_id = ?`,
    )
    .all(invoiceId, companyId) as unknown as Invoice['lines'];

  return { ...inv, lines: lines ?? [] };
}

export function listBills(db: DatabaseSync, companyId: string): Bill[] {
  const today = todayYmd();
  const rows = db
    .prepare(
      `SELECT b.*,
              COALESCE(c.name, 'Direct Expense') AS contact_name,
              a.friendly_label AS category_label,
              tr.name AS tax_rate_name,
              COALESCE((
                SELECT SUM(pa.amount_cents)
                FROM payment_allocations pa
                JOIN payments p ON p.id = pa.payment_id
                JOIN journal_entries je ON je.id = p.journal_entry_id
                WHERE pa.bill_id = b.id AND pa.company_id = b.company_id AND je.is_reversed = 0
              ), 0) AS alloc_paid_cents
       FROM bills b
       LEFT JOIN contacts c ON c.id = b.contact_id
       JOIN accounts a ON a.id = b.category_account_id
       LEFT JOIN tax_rates tr ON tr.id = b.tax_rate_id
       WHERE b.company_id = ?
       ORDER BY b.bill_date DESC, b.bill_number DESC`,
    )
    .all(companyId) as unknown as Array<Bill & { alloc_paid_cents: number }>;

  return rows.map((r) => {
    const paidCents = r.status === 'voided' ? 0 : r.paid_immediately ? r.total_cents : r.alloc_paid_cents;
    const owedCents = r.status === 'voided' ? 0 : Math.max(0, r.total_cents - paidCents);
    let paymentStatus: Bill['payment_status'] = 'unpaid';
    if (r.status === 'voided') {
      paymentStatus = 'voided';
    } else if (owedCents === 0) {
      paymentStatus = 'paid';
    } else if (paidCents > 0) {
      paymentStatus = 'partial';
    } else if (r.due_date < today) {
      paymentStatus = 'overdue';
    }
    return {
      ...r,
      paid_cents: paidCents,
      owed_cents: owedCents,
      payment_status: paymentStatus,
    };
  });
}

export function getBillById(db: DatabaseSync, companyId: string, billId: string): Bill {
  const bill = listBills(db, companyId).find((x) => x.id === billId);
  if (!bill) throw new LedgerError('Bill not found.', 404);
  return bill;
}

export function listContactsWithBalances(db: DatabaseSync, companyId: string): Contact[] {
  const contacts = db
    .prepare('SELECT * FROM contacts WHERE company_id = ? ORDER BY is_anonymized ASC, name ASC')
    .all(companyId) as unknown as Contact[];

  const invoices = listInvoices(db, companyId);
  const bills = listBills(db, companyId);

  const recMap = new Map<string, number>();
  for (const inv of invoices) {
    if (inv.owed_cents > 0) {
      recMap.set(inv.contact_id, (recMap.get(inv.contact_id) ?? 0) + inv.owed_cents);
    }
  }

  const payMap = new Map<string, number>();
  for (const b of bills) {
    if (b.contact_id && b.owed_cents > 0) {
      payMap.set(b.contact_id, (payMap.get(b.contact_id) ?? 0) + b.owed_cents);
    }
  }

  return contacts.map((c) => ({
    ...c,
    receivable_cents: recMap.get(c.id) ?? 0,
    payable_cents: payMap.get(c.id) ?? 0,
  }));
}

export function listJournalEntries(db: DatabaseSync, companyId: string): JournalEntry[] {
  const entries = db
    .prepare(
      `SELECT * FROM journal_entries
       WHERE company_id = ?
       ORDER BY entry_date DESC, created_at DESC`,
    )
    .all(companyId) as Array<Omit<JournalEntry, 'lines'>>;

  const lines = db
    .prepare(
      `SELECT jl.*, a.code AS account_code, a.name AS account_name, a.friendly_label AS account_friendly_label, a.type AS account_type
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.company_id = ?`,
    )
    .all(companyId) as unknown as JournalLine[];

  const byEntry = new Map<string, JournalLine[]>();
  for (const l of lines) {
    const arr = byEntry.get(l.journal_entry_id) ?? [];
    arr.push(l);
    byEntry.set(l.journal_entry_id, arr);
  }

  return entries.map((e) => ({
    ...e,
    lines: byEntry.get(e.id) ?? [],
  }));
}

export function listBankTransactions(db: DatabaseSync, companyId: string): BankTransaction[] {
  const txs = db
    .prepare('SELECT * FROM bank_transactions WHERE company_id = ? ORDER BY tx_date DESC, created_at DESC')
    .all(companyId) as unknown as BankTransaction[];

  const openInvoices = listInvoices(db, companyId).filter((i) => i.owed_cents > 0);
  const openBills = listBills(db, companyId).filter((b) => b.owed_cents > 0);

  return txs.map((tx) => {
    if (tx.status !== 'unmatched') return { ...tx, suggested_match: null };
    if (tx.amount_cents > 0) {
      const match = openInvoices.find((i) => i.owed_cents === tx.amount_cents);
      if (match) {
        return {
          ...tx,
          suggested_match: {
            kind: 'invoice',
            id: match.id,
            label: `${match.invoice_number} · ${match.contact_name}`,
            amount_cents: match.owed_cents,
            date: match.issue_date,
          },
        };
      }
    } else if (tx.amount_cents < 0) {
      const absAmt = Math.abs(tx.amount_cents);
      const match = openBills.find((b) => b.owed_cents === absAmt);
      if (match) {
        return {
          ...tx,
          suggested_match: {
            kind: 'bill',
            id: match.id,
            label: `${match.bill_number} · ${match.contact_name}`,
            amount_cents: match.owed_cents,
            date: match.bill_date,
          },
        };
      }
    }
    return { ...tx, suggested_match: null };
  });
}

export function importBankCsvRows(
  db: DatabaseSync,
  companyId: string,
  actorName: string,
  actorRole: UserRole,
  rows: Array<{ tx_date: string; description: string; amount_cents: number; reference?: string }>,
): BankTransaction[] {
  assertRole(actorRole, ['Owner', 'Admin', 'Staff']);
  assertCompanyExists(db, companyId);

  withTransaction(db, () => {
    const insert = db.prepare(
      `INSERT INTO bank_transactions (id, company_id, tx_date, description, amount_cents, reference, status, matched_journal_entry_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'unmatched', NULL, ?)`,
    );

    for (const r of rows) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.tx_date)) {
        throw new LedgerError(`Invalid CSV transaction date: "${r.tx_date}". Expected YYYY-MM-DD.`);
      }
      if (!Number.isInteger(r.amount_cents) || r.amount_cents === 0) continue;
      insert.run(
        uid('btx'),
        companyId,
        r.tx_date,
        r.description.trim().slice(0, 180),
        r.amount_cents,
        (r.reference ?? '').slice(0, 80),
        nowIso(),
      );
    }

    appendAuditLog(db, companyId, actorName, 'bank.csv_imported', 'bank_transactions', companyId, {
      imported_count: rows.length,
    });
  });

  return listBankTransactions(db, companyId);
}

export function matchBankTransaction(
  db: DatabaseSync,
  companyId: string,
  txId: string,
  actorName: string,
  actorRole: UserRole,
  input:
    | { mode: 'invoice'; invoice_id: string }
    | { mode: 'bill'; bill_id: string }
    | { mode: 'categorize'; account_id: string; memo?: string }
    | { mode: 'ignore' },
): BankTransaction[] {
  assertRole(actorRole, ['Owner', 'Admin', 'Staff']);
  assertCompanyExists(db, companyId);

  const tx = db
    .prepare('SELECT * FROM bank_transactions WHERE id = ? AND company_id = ?')
    .get(txId, companyId) as BankTransaction | undefined;
  if (!tx) throw new LedgerError('Bank transaction not found.', 404);
  if (tx.status !== 'unmatched') throw new LedgerError('Transaction is already reconciled.', 409);

  if (input.mode === 'ignore') {
    withTransaction(db, () => {
      db.prepare("UPDATE bank_transactions SET status = 'ignored' WHERE id = ? AND company_id = ?").run(txId, companyId);
      appendAuditLog(db, companyId, actorName, 'bank.ignored', 'bank_transaction', txId, {
        description: tx.description,
        amount_cents: tx.amount_cents,
      });
    });
    return listBankTransactions(db, companyId);
  }

  if (input.mode === 'invoice') {
    if (tx.amount_cents <= 0) throw new LedgerError('Only positive bank deposits can match a customer invoice.');
    const inv = recordInvoicePayment(db, companyId, input.invoice_id, actorName, actorRole, {
      payment_date: tx.tx_date,
      amount_cents: tx.amount_cents,
      method: 'Bank Feed Match',
      reference: tx.reference || tx.description,
    });
    const latestPay = db
      .prepare('SELECT journal_entry_id FROM payments WHERE company_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(companyId) as { journal_entry_id: string };
    withTransaction(db, () => {
      db.prepare("UPDATE bank_transactions SET status = 'matched', matched_journal_entry_id = ? WHERE id = ? AND company_id = ?").run(
        latestPay.journal_entry_id,
        txId,
        companyId,
      );
      appendAuditLog(db, companyId, actorName, 'bank.matched_invoice', 'bank_transaction', txId, {
        invoice_number: inv.invoice_number,
        amount_cents: tx.amount_cents,
      });
    });
    return listBankTransactions(db, companyId);
  }

  if (input.mode === 'bill') {
    if (tx.amount_cents >= 0) throw new LedgerError('Only negative bank withdrawals can match a supplier bill.');
    const bill = payBill(db, companyId, input.bill_id, actorName, actorRole, {
      payment_date: tx.tx_date,
      amount_cents: Math.abs(tx.amount_cents),
      method: 'Bank Feed Match',
      reference: tx.reference || tx.description,
    });
    const latestPay = db
      .prepare('SELECT journal_entry_id FROM payments WHERE company_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(companyId) as { journal_entry_id: string };
    withTransaction(db, () => {
      db.prepare("UPDATE bank_transactions SET status = 'matched', matched_journal_entry_id = ? WHERE id = ? AND company_id = ?").run(
        latestPay.journal_entry_id,
        txId,
        companyId,
      );
      appendAuditLog(db, companyId, actorName, 'bank.matched_bill', 'bank_transaction', txId, {
        bill_number: bill.bill_number,
        amount_cents: Math.abs(tx.amount_cents),
      });
    });
    return listBankTransactions(db, companyId);
  }

  // Categorize directly as new Money In or Money Out
  withTransaction(db, () => {
    const bankAcc = getSystemAccount(db, companyId, 'bank');
    const targetAcc = db
      .prepare('SELECT * FROM accounts WHERE id = ? AND company_id = ?')
      .get(input.account_id, companyId) as Account | undefined;
    if (!targetAcc) throw new LedgerError('Selected category account not found.');

    const absAmt = Math.abs(tx.amount_cents);
    const memo = input.memo?.trim() || tx.description;
    const lines: JournalLineInput[] =
      tx.amount_cents > 0
        ? [
            { account_id: bankAcc.id, debit_cents: absAmt, credit_cents: 0, memo },
            { account_id: targetAcc.id, debit_cents: 0, credit_cents: absAmt, memo },
          ]
        : [
            { account_id: targetAcc.id, debit_cents: absAmt, credit_cents: 0, memo },
            { account_id: bankAcc.id, debit_cents: 0, credit_cents: absAmt, memo },
          ];

    const jeId = postJournalEntry(db, {
      company_id: companyId,
      entry_date: tx.tx_date,
      description: `Bank match: ${tx.description}`,
      source_type: 'bank_match',
      source_id: txId,
      created_by: actorName,
      lines,
    });

    db.prepare("UPDATE bank_transactions SET status = 'matched', matched_journal_entry_id = ? WHERE id = ? AND company_id = ?").run(
      jeId,
      txId,
      companyId,
    );
    appendAuditLog(db, companyId, actorName, 'bank.categorized', 'bank_transaction', txId, {
      account: targetAcc.name,
      amount_cents: tx.amount_cents,
    });
  });

  return listBankTransactions(db, companyId);
}

export function runBooksCheck(db: DatabaseSync, companyId: string): BooksCheckResult {
  const totals = db
    .prepare(
      `SELECT COALESCE(SUM(debit_cents), 0) AS total_debits,
              COALESCE(SUM(credit_cents), 0) AS total_credits
       FROM journal_lines
       WHERE company_id = ?`,
    )
    .get(companyId) as { total_debits: number; total_credits: number };

  const unbalanced = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM (
         SELECT journal_entry_id, SUM(debit_cents) AS d, SUM(credit_cents) AS c
         FROM journal_lines
         WHERE company_id = ?
         GROUP BY journal_entry_id
         HAVING d != c OR d <= 0
       )`,
    )
    .get(companyId) as { cnt: number };

  const typeRows = db
    .prepare(
      `SELECT a.type,
              COALESCE(SUM(jl.debit_cents), 0) AS d,
              COALESCE(SUM(jl.credit_cents), 0) AS c
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       WHERE a.company_id = ?
       GROUP BY a.type`,
    )
    .all(companyId) as Array<{ type: AccountType; d: number; c: number }>;

  let assets = 0;
  let liabilities = 0;
  let equity = 0;
  let income = 0;
  let expenses = 0;
  for (const r of typeRows) {
    if (r.type === 'asset') assets = r.d - r.c;
    if (r.type === 'liability') liabilities = r.c - r.d;
    if (r.type === 'equity') equity = r.c - r.d;
    if (r.type === 'income') income = r.c - r.d;
    if (r.type === 'expense') expenses = r.d - r.c;
  }

  const rhs = liabilities + equity + (income - expenses);

  const arAcc = getSystemAccount(db, companyId, 'ar');
  const apAcc = getSystemAccount(db, companyId, 'ap');

  const arRow = db
    .prepare('SELECT COALESCE(SUM(debit_cents - credit_cents), 0) AS bal FROM journal_lines WHERE account_id = ? AND company_id = ?')
    .get(arAcc.id, companyId) as { bal: number };
  const apRow = db
    .prepare('SELECT COALESCE(SUM(credit_cents - debit_cents), 0) AS bal FROM journal_lines WHERE account_id = ? AND company_id = ?')
    .get(apAcc.id, companyId) as { bal: number };

  const invoicesOwed = listInvoices(db, companyId).reduce((acc, i) => acc + i.owed_cents, 0);
  const billsOwed = listBills(db, companyId).reduce((acc, b) => acc + b.owed_cents, 0);

  return {
    balanced: totals.total_debits === totals.total_credits && unbalanced.cnt === 0,
    total_debits_cents: totals.total_debits,
    total_credits_cents: totals.total_credits,
    unbalanced_entries_count: unbalanced.cnt,
    assets_cents: assets,
    liabilities_plus_equity_plus_net_income_cents: rhs,
    equation_balanced: assets === rhs,
    ar_control_cents: arRow.bal,
    ar_invoices_owed_cents: invoicesOwed,
    ap_control_cents: apRow.bal,
    ap_bills_owed_cents: billsOwed,
    checked_at: nowIso(),
  };
}

export function getDashboardSummary(db: DatabaseSync, companyId: string): DashboardSummary {
  const bankAcc = getSystemAccount(db, companyId, 'bank');
  const cashRow = db
    .prepare('SELECT COALESCE(SUM(debit_cents - credit_cents), 0) AS bal FROM journal_lines WHERE account_id = ? AND company_id = ?')
    .get(bankAcc.id, companyId) as { bal: number };

  const today = todayYmd();
  const currentYm = today.slice(0, 7);

  const monthRows = db
    .prepare(
      `SELECT a.type,
              COALESCE(SUM(jl.debit_cents), 0) AS d,
              COALESCE(SUM(jl.credit_cents), 0) AS c
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.company_id = ? AND substr(je.entry_date, 1, 7) = ? AND a.type IN ('income', 'expense')
       GROUP BY a.type`,
    )
    .all(companyId, currentYm) as Array<{ type: AccountType; d: number; c: number }>;

  let moneyInMonth = 0;
  let moneyOutMonth = 0;
  for (const r of monthRows) {
    if (r.type === 'income') moneyInMonth = r.c - r.d;
    if (r.type === 'expense') moneyOutMonth = r.d - r.c;
  }

  const invoices = listInvoices(db, companyId);
  const whoOwesMe = invoices.reduce((acc, i) => acc + i.owed_cents, 0);
  const overdueCount = invoices.filter((i) => i.payment_status === 'overdue').length;

  const bills = listBills(db, companyId);
  const whoIOwe = bills.reduce((acc, b) => acc + b.owed_cents, 0);

  const unmatchedBank = db
    .prepare("SELECT COUNT(*) AS cnt FROM bank_transactions WHERE company_id = ? AND status = 'unmatched'")
    .get(companyId) as { cnt: number };

  // Build 6-month series up to current month
  const baseDate = new Date(`${currentYm}-01T00:00:00Z`);
  const months: string[] = [];
  for (let i = 5; i >= 0; i--) {
    const dt = new Date(Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() - i, 1));
    months.push(dt.toISOString().slice(0, 7));
  }

  const cashFlowRows = db
    .prepare(
      `SELECT substr(je.entry_date, 1, 7) AS ym,
              a.type,
              COALESCE(SUM(jl.debit_cents), 0) AS d,
              COALESCE(SUM(jl.credit_cents), 0) AS c
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.company_id = ? AND a.type IN ('income', 'expense')
       GROUP BY ym, a.type`,
    )
    .all(companyId) as Array<{ ym: string; type: AccountType; d: number; c: number }>;

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthlyCashFlow = months.map((ym) => {
    const inc = cashFlowRows.find((r) => r.ym === ym && r.type === 'income');
    const exp = cashFlowRows.find((r) => r.ym === ym && r.type === 'expense');
    const mIdx = Number(ym.slice(5, 7)) - 1;
    return {
      month: ym,
      label: `${monthNames[mIdx] ?? ym} ${ym.slice(2, 4)}`,
      money_in_cents: inc ? Math.max(0, inc.c - inc.d) : 0,
      money_out_cents: exp ? Math.max(0, exp.d - exp.c) : 0,
    };
  });

  const recentEntries = db
    .prepare(
      `SELECT je.id, je.entry_date, je.description, je.source_type,
              COALESCE(MAX(jl.debit_cents), 0) AS max_line,
              COALESCE((SELECT SUM(debit_cents) FROM journal_lines WHERE journal_entry_id = je.id), 0) AS total_amt
       FROM journal_entries je
       JOIN journal_lines jl ON jl.journal_entry_id = je.id
       WHERE je.company_id = ?
       GROUP BY je.id
       ORDER BY je.entry_date DESC, je.created_at DESC
       LIMIT 8`,
    )
    .all(companyId) as Array<{
    id: string;
    entry_date: string;
    description: string;
    source_type: string;
    total_amt: number;
  }>;

  const recentActivity = recentEntries.map((e) => {
    const direction: 'in' | 'out' | 'neutral' =
      e.source_type === 'invoice' || e.source_type === 'payment'
        ? 'in'
        : e.source_type === 'expense' || e.source_type === 'bill'
          ? 'out'
          : 'neutral';
    return {
      id: e.id,
      date: e.entry_date,
      description: e.description,
      source_type: e.source_type,
      amount_cents: e.total_amt,
      direction,
    };
  });

  return {
    cash_balance_cents: cashRow.bal,
    money_in_month_cents: moneyInMonth,
    money_out_month_cents: moneyOutMonth,
    net_month_cents: moneyInMonth - moneyOutMonth,
    who_owes_me_cents: whoOwesMe,
    overdue_invoices_count: overdueCount,
    who_i_owe_cents: whoIOwe,
    unmatched_bank_count: unmatchedBank.cnt,
    monthly_cash_flow: monthlyCashFlow,
    recent_activity: recentActivity,
    books_check: runBooksCheck(db, companyId),
  };
}

export function getFinancialReports(
  db: DatabaseSync,
  companyId: string,
  startDate: string,
  endDate: string,
  asOfDate: string,
): FinancialReports {
  const plRows = db
    .prepare(
      `SELECT a.id AS account_id, a.code, a.name, a.friendly_label, a.type,
              COALESCE(SUM(jl.debit_cents), 0) AS d,
              COALESCE(SUM(jl.credit_cents), 0) AS c
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.entry_date >= ? AND je.entry_date <= ?
       WHERE a.company_id = ? AND a.type IN ('income', 'expense')
       GROUP BY a.id
       ORDER BY a.code ASC`,
    )
    .all(startDate, endDate, companyId) as Array<{
    account_id: string;
    code: string;
    name: string;
    friendly_label: string;
    type: AccountType;
    d: number;
    c: number;
  }>;

  // Note: LEFT JOIN with je condition needs explicit filtering on je.id IS NOT NULL for sums
  const plSums = db
    .prepare(
      `SELECT a.id AS account_id, a.code, a.name, a.friendly_label, a.type,
              COALESCE(SUM(jl.debit_cents), 0) AS d,
              COALESCE(SUM(jl.credit_cents), 0) AS c
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.company_id = ? AND je.entry_date >= ? AND je.entry_date <= ? AND a.type IN ('income', 'expense')
       GROUP BY a.id
       ORDER BY a.code ASC`,
    )
    .all(companyId, startDate, endDate) as typeof plRows;

  const income = plSums
    .filter((r) => r.type === 'income')
    .map((r) => ({
      account_id: r.account_id,
      code: r.code,
      name: r.name,
      friendly_label: r.friendly_label,
      amount_cents: r.c - r.d,
    }))
    .filter((r) => r.amount_cents !== 0);

  const expenses = plSums
    .filter((r) => r.type === 'expense')
    .map((r) => ({
      account_id: r.account_id,
      code: r.code,
      name: r.name,
      friendly_label: r.friendly_label,
      amount_cents: r.d - r.c,
    }))
    .filter((r) => r.amount_cents !== 0);

  const totalIncome = income.reduce((s, r) => s + r.amount_cents, 0);
  const totalExpenses = expenses.reduce((s, r) => s + r.amount_cents, 0);
  const netProfit = totalIncome - totalExpenses;

  // Balance Sheet as of date
  const bsSums = db
    .prepare(
      `SELECT a.id AS account_id, a.code, a.name, a.friendly_label, a.type,
              COALESCE(SUM(jl.debit_cents), 0) AS d,
              COALESCE(SUM(jl.credit_cents), 0) AS c
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.company_id = ? AND je.entry_date <= ?
       GROUP BY a.id
       ORDER BY a.code ASC`,
    )
    .all(companyId, asOfDate) as typeof plRows;

  const assets = bsSums
    .filter((r) => r.type === 'asset')
    .map((r) => ({
      account_id: r.account_id,
      code: r.code,
      name: r.name,
      friendly_label: r.friendly_label,
      amount_cents: r.d - r.c,
    }))
    .filter((r) => r.amount_cents !== 0);

  const liabilities = bsSums
    .filter((r) => r.type === 'liability')
    .map((r) => ({
      account_id: r.account_id,
      code: r.code,
      name: r.name,
      friendly_label: r.friendly_label,
      amount_cents: r.c - r.d,
    }))
    .filter((r) => r.amount_cents !== 0);

  const equity = bsSums
    .filter((r) => r.type === 'equity')
    .map((r) => ({
      account_id: r.account_id,
      code: r.code,
      name: r.name,
      friendly_label: r.friendly_label,
      amount_cents: r.c - r.d,
    }))
    .filter((r) => r.amount_cents !== 0);

  const asOfIncome = bsSums.filter((r) => r.type === 'income').reduce((s, r) => s + (r.c - r.d), 0);
  const asOfExpenses = bsSums.filter((r) => r.type === 'expense').reduce((s, r) => s + (r.d - r.c), 0);
  const currentEarnings = asOfIncome - asOfExpenses;

  const totalAssets = assets.reduce((s, r) => s + r.amount_cents, 0);
  const totalLiabilities = liabilities.reduce((s, r) => s + r.amount_cents, 0);
  const totalEquity = equity.reduce((s, r) => s + r.amount_cents, 0) + currentEarnings;

  // Aging Receivables & Payables
  function daysDiff(due: string, ref: string): number {
    const t1 = Date.parse(`${due}T00:00:00Z`);
    const t2 = Date.parse(`${ref}T00:00:00Z`);
    return Math.floor((t2 - t1) / 86400000);
  }

  const invoices = listInvoices(db, companyId).filter((i) => i.owed_cents > 0);
  const recBuckets = new Map<
    string,
    {
      contact_id: string;
      contact_name: string;
      current_cents: number;
      days_1_30_cents: number;
      days_31_60_cents: number;
      days_61_plus_cents: number;
      total_cents: number;
    }
  >();

  for (const inv of invoices) {
    const cur = recBuckets.get(inv.contact_id) ?? {
      contact_id: inv.contact_id,
      contact_name: inv.contact_name,
      current_cents: 0,
      days_1_30_cents: 0,
      days_31_60_cents: 0,
      days_61_plus_cents: 0,
      total_cents: 0,
    };
    const overdueDays = daysDiff(inv.due_date, asOfDate);
    if (overdueDays <= 0) cur.current_cents += inv.owed_cents;
    else if (overdueDays <= 30) cur.days_1_30_cents += inv.owed_cents;
    else if (overdueDays <= 60) cur.days_31_60_cents += inv.owed_cents;
    else cur.days_61_plus_cents += inv.owed_cents;
    cur.total_cents += inv.owed_cents;
    recBuckets.set(inv.contact_id, cur);
  }

  const bills = listBills(db, companyId).filter((b) => b.owed_cents > 0);
  const payBuckets = new Map<string, typeof recBuckets extends Map<string, infer V> ? V : never>();
  for (const bill of bills) {
    const cid = bill.contact_id ?? 'direct';
    const cur = payBuckets.get(cid) ?? {
      contact_id: cid,
      contact_name: bill.contact_name,
      current_cents: 0,
      days_1_30_cents: 0,
      days_31_60_cents: 0,
      days_61_plus_cents: 0,
      total_cents: 0,
    };
    const overdueDays = daysDiff(bill.due_date, asOfDate);
    if (overdueDays <= 0) cur.current_cents += bill.owed_cents;
    else if (overdueDays <= 30) cur.days_1_30_cents += bill.owed_cents;
    else if (overdueDays <= 60) cur.days_31_60_cents += bill.owed_cents;
    else cur.days_61_plus_cents += bill.owed_cents;
    cur.total_cents += bill.owed_cents;
    payBuckets.set(cid, cur);
  }

  // Tax Summary
  const taxRates = db
    .prepare('SELECT * FROM tax_rates WHERE company_id = ? ORDER BY rate_bps ASC')
    .all(companyId) as unknown as TaxRate[];

  const invTaxRows = db
    .prepare(
      `SELECT il.tax_rate_id,
              COALESCE(SUM(il.line_subtotal_cents), 0) AS taxable,
              COALESCE(SUM(il.line_tax_cents), 0) AS tax_amt
       FROM invoice_lines il
       JOIN invoices i ON i.id = il.invoice_id
       WHERE i.company_id = ? AND i.status = 'posted' AND i.issue_date >= ? AND i.issue_date <= ?
       GROUP BY il.tax_rate_id`,
    )
    .all(companyId, startDate, endDate) as Array<{ tax_rate_id: string | null; taxable: number; tax_amt: number }>;

  const billTaxRows = db
    .prepare(
      `SELECT tax_rate_id,
              COALESCE(SUM(subtotal_cents), 0) AS taxable,
              COALESCE(SUM(tax_cents), 0) AS tax_amt
       FROM bills
       WHERE company_id = ? AND status = 'posted' AND bill_date >= ? AND bill_date <= ?
       GROUP BY tax_rate_id`,
    )
    .all(companyId, startDate, endDate) as Array<{ tax_rate_id: string | null; taxable: number; tax_amt: number }>;

  const taxSummary = taxRates.map((tr) => {
    const s = invTaxRows.find((r) => r.tax_rate_id === tr.id);
    const p = billTaxRows.find((r) => r.tax_rate_id === tr.id);
    const collected = s?.tax_amt ?? 0;
    const paid = p?.tax_amt ?? 0;
    return {
      tax_rate_id: tr.id,
      tax_name: tr.name,
      rate_bps: tr.rate_bps,
      sales_taxable_cents: s?.taxable ?? 0,
      tax_collected_cents: collected,
      purchases_taxable_cents: p?.taxable ?? 0,
      tax_paid_cents: paid,
      net_tax_owed_cents: collected - paid,
    };
  });

  // Trial Balance
  const trialBalance = bsSums.map((r) => ({
    account_id: r.account_id,
    code: r.code,
    name: r.name,
    type: r.type,
    debit_cents: r.d,
    credit_cents: r.c,
  }));

  return {
    start_date: startDate,
    end_date: endDate,
    as_of_date: asOfDate,
    profit_and_loss: {
      income,
      expenses,
      total_income_cents: totalIncome,
      total_expenses_cents: totalExpenses,
      net_profit_cents: netProfit,
    },
    balance_sheet: {
      assets,
      liabilities,
      equity,
      current_earnings_cents: currentEarnings,
      total_assets_cents: totalAssets,
      total_liabilities_cents: totalLiabilities,
      total_equity_cents: totalEquity,
    },
    aging: {
      receivables: Array.from(recBuckets.values()),
      payables: Array.from(payBuckets.values()),
    },
    tax_summary: taxSummary,
    trial_balance: trialBalance,
  };
}

export function anonymizeContactPII(
  db: DatabaseSync,
  companyId: string,
  contactId: string,
  actorName: string,
  actorRole: UserRole,
): Contact {
  assertRole(actorRole, ['Owner', 'Admin']);
  return withTransaction(db, () => {
    const existing = db
      .prepare('SELECT * FROM contacts WHERE id = ? AND company_id = ?')
      .get(contactId, companyId) as Contact | undefined;
    if (!existing) throw new LedgerError('Contact not found.', 404);
    if (existing.is_anonymized) throw new LedgerError('Contact personal details are already anonymized.', 409);

    const anonLabel = `Anonymized Contact (${contactId.slice(-5).toUpperCase()})`;
    db.prepare(
      `UPDATE contacts
       SET name = ?, email = '', phone = '', tax_number = '', address = '', is_anonymized = 1
       WHERE id = ? AND company_id = ?`,
    ).run(anonLabel, contactId, companyId);

    appendAuditLog(db, companyId, actorName, 'contact.gdpr_anonymized', 'contact', contactId, {
      previous_type: existing.type,
      preserved_financial_ledger: true,
    });

    return listContactsWithBalances(db, companyId).find((c) => c.id === contactId)!;
  });
}

export function seedInitialCompaniesIfEmpty(db: DatabaseSync): void {
  const count = db.prepare('SELECT COUNT(*) AS cnt FROM companies').get() as { cnt: number };
  if (count.cnt > 0) return;

  // Company 1: Northstar Design Studio LLC (USD)
  const c1 = createCompanyWithSeed(db, {
    name: 'Northstar Design Studio LLC',
    country: 'US',
    currency: 'USD',
    fiscal_year_start_month: 1,
    tax_id: 'EIN 84-3910428',
    address: '410 Pine Street, Suite 500, Seattle, WA 98101',
    owner_name: 'Elena Vance',
    owner_email: 'elena@northstardesign.co',
    opening_cash_cents: 1850000, // $18,500.00
  });

  // Add realistic team memberships
  db.prepare(`INSERT INTO memberships (id, company_id, user_name, user_email, role) VALUES (?, ?, ?, ?, ?)`).run(
    uid('mem'),
    c1.id,
    'Marcus Chen',
    'marcus@northstardesign.co',
    'Admin',
  );
  db.prepare(`INSERT INTO memberships (id, company_id, user_name, user_email, role) VALUES (?, ?, ?, ?, ?)`).run(
    uid('mem'),
    c1.id,
    'Priya Patel',
    'priya@northstardesign.co',
    'Staff',
  );
  db.prepare(`INSERT INTO memberships (id, company_id, user_name, user_email, role) VALUES (?, ?, ?, ?, ?)`).run(
    uid('mem'),
    c1.id,
    'David Kim (CPA)',
    'david@kimcpa.com',
    'Viewer',
  );

  const c1Accounts = db.prepare('SELECT * FROM accounts WHERE company_id = ?').all(c1.id) as unknown as Account[];
  const c1Taxes = db.prepare('SELECT * FROM tax_rates WHERE company_id = ?').all(c1.id) as unknown as TaxRate[];
  const salesAcc = c1Accounts.find((a) => a.code === '4000')!;
  const consultAcc = c1Accounts.find((a) => a.code === '4100')!;
  const softwareAcc = c1Accounts.find((a) => a.code === '6100')!;
  const rentAcc = c1Accounts.find((a) => a.code === '6200')!;
  const contractorsAcc = c1Accounts.find((a) => a.code === '5000')!;
  const travelAcc = c1Accounts.find((a) => a.code === '6400')!;
  const taxZero = c1Taxes.find((t) => t.rate_bps === 0)!;
  const taxState = c1Taxes.find((t) => t.rate_bps === 825)!;

  // Create Contacts for C1
  const insertContact = db.prepare(
    `INSERT INTO contacts (id, company_id, type, name, email, phone, tax_number, address, is_anonymized, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  );
  const custHarbor = uid('con');
  const custCascade = uid('con');
  const custRedwood = uid('con');
  const supFigma = uid('con');
  const supStudioSpace = uid('con');
  const supDevPartner = uid('con');

  insertContact.run(custHarbor, c1.id, 'customer', 'Harborview Logistics', 'ap@harborview.io', '(206) 555-0142', '', '1200 Western Ave, Seattle, WA', nowIso());
  insertContact.run(custCascade, c1.id, 'customer', 'Cascade Roasters Co.', 'billing@cascaderoasters.com', '(503) 555-0198', '', '88 NW Couch St, Portland, OR', nowIso());
  insertContact.run(custRedwood, c1.id, 'customer', 'Redwood Health Systems', 'finance@redwoodhealth.org', '(415) 555-0161', '', '550 Mission St, San Francisco, CA', nowIso());
  insertContact.run(supFigma, c1.id, 'supplier', 'CloudSuite Software', 'billing@cloudsuite.app', '', '', 'San Francisco, CA', nowIso());
  insertContact.run(supStudioSpace, c1.id, 'supplier', 'Pike & Pine Workspaces', 'leases@pikepine.com', '(206) 555-0111', '', '410 Pine St, Seattle, WA', nowIso());
  insertContact.run(supDevPartner, c1.id, 'supplier', 'Kestrel Frontend Studio', 'invoices@kestrel.dev', '', '', 'Austin, TX', nowIso());

  // Seed Invoices across last 6 months (2026-07 to 2026-11)
  const inv1 = createAndPostInvoice(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: custHarbor,
    issue_date: '2026-07-12',
    due_date: '2026-08-11',
    notes: 'Brand refresh & packaging guidelines',
    lines: [{ description: 'Brand Strategy & Identity System', quantity: 1, unit_price_cents: 650000, account_id: salesAcc.id, tax_rate_id: taxZero.id }],
  });
  recordInvoicePayment(db, c1.id, inv1.id, 'Elena Vance', 'Owner', {
    payment_date: '2026-07-29',
    amount_cents: inv1.total_cents,
    method: 'ACH Transfer',
    reference: 'ACH-90412',
  });

  const inv2 = createAndPostInvoice(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: custCascade,
    issue_date: '2026-08-18',
    due_date: '2026-09-17',
    notes: 'E-commerce storefront redesign + retail signage',
    lines: [
      { description: 'UX Audit & Storefront Design', quantity: 1, unit_price_cents: 480000, account_id: consultAcc.id, tax_rate_id: taxZero.id },
      { description: 'Printed Signage Kit', quantity: 4, unit_price_cents: 25000, account_id: salesAcc.id, tax_rate_id: taxState.id },
    ],
  });
  recordInvoicePayment(db, c1.id, inv2.id, 'Elena Vance', 'Owner', {
    payment_date: '2026-09-04',
    amount_cents: inv2.total_cents,
    method: 'Wire',
    reference: 'WIRE-3321',
  });

  const inv3 = createAndPostInvoice(db, c1.id, 'Marcus Chen', 'Admin', {
    contact_id: custRedwood,
    issue_date: '2026-09-22',
    due_date: '2026-10-22',
    notes: 'Patient portal accessibility audit (Overdue balance remaining)',
    lines: [{ description: 'Design System & WCAG Audit', quantity: 40, unit_price_cents: 16500, account_id: consultAcc.id, tax_rate_id: taxZero.id }],
  });
  // Partial payment on INV-0003!
  recordInvoicePayment(db, c1.id, inv3.id, 'Marcus Chen', 'Admin', {
    payment_date: '2026-10-15',
    amount_cents: 360000,
    method: 'ACH Transfer',
    reference: 'ACH-PART-1',
  });

  const inv4 = createAndPostInvoice(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: custHarbor,
    issue_date: '2026-10-14',
    due_date: '2026-11-13',
    notes: 'October product design retainer',
    lines: [{ description: 'Monthly Product Design Retainer', quantity: 1, unit_price_cents: 520000, account_id: consultAcc.id, tax_rate_id: taxZero.id }],
  });
  recordInvoicePayment(db, c1.id, inv4.id, 'Elena Vance', 'Owner', {
    payment_date: '2026-10-28',
    amount_cents: inv4.total_cents,
    method: 'ACH Transfer',
    reference: 'ACH-98810',
  });

  createAndPostInvoice(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: custCascade,
    issue_date: '2026-11-08',
    due_date: '2026-12-08',
    notes: 'Holiday campaign creative assets',
    lines: [
      { description: 'Campaign Art Direction', quantity: 1, unit_price_cents: 320000, account_id: salesAcc.id, tax_rate_id: taxZero.id },
      { description: 'Print Lookbook Production', quantity: 20, unit_price_cents: 4500, account_id: salesAcc.id, tax_rate_id: taxState.id },
    ],
  });

  // Seed Expenses & Supplier Bills
  recordExpenseOrBill(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: supStudioSpace,
    bill_date: '2026-07-01',
    due_date: '2026-07-01',
    category_account_id: rentAcc.id,
    tax_rate_id: taxZero.id,
    amount_cents: 240000,
    paid_immediately: true,
    description: 'July studio office rent',
  });
  recordExpenseOrBill(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: supStudioSpace,
    bill_date: '2026-08-01',
    due_date: '2026-08-01',
    category_account_id: rentAcc.id,
    tax_rate_id: taxZero.id,
    amount_cents: 240000,
    paid_immediately: true,
    description: 'August studio office rent',
  });
  recordExpenseOrBill(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: supStudioSpace,
    bill_date: '2026-09-01',
    due_date: '2026-09-01',
    category_account_id: rentAcc.id,
    tax_rate_id: taxZero.id,
    amount_cents: 240000,
    paid_immediately: true,
    description: 'September studio office rent',
  });
  recordExpenseOrBill(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: supStudioSpace,
    bill_date: '2026-10-01',
    due_date: '2026-10-01',
    category_account_id: rentAcc.id,
    tax_rate_id: taxZero.id,
    amount_cents: 240000,
    paid_immediately: true,
    description: 'October studio office rent',
  });
  recordExpenseOrBill(db, c1.id, 'Elena Vance', 'Owner', {
    contact_id: supStudioSpace,
    bill_date: '2026-11-01',
    due_date: '2026-11-01',
    category_account_id: rentAcc.id,
    tax_rate_id: taxZero.id,
    amount_cents: 240000,
    paid_immediately: true,
    description: 'November studio office rent',
  });

  recordExpenseOrBill(db, c1.id, 'Priya Patel', 'Staff', {
    contact_id: supFigma,
    bill_date: '2026-11-04',
    due_date: '2026-11-04',
    category_account_id: softwareAcc.id,
    tax_rate_id: taxState.id,
    amount_cents: 28000,
    paid_immediately: true,
    description: 'Design & prototyping annual seat bundle',
  });

  recordExpenseOrBill(db, c1.id, 'Marcus Chen', 'Admin', {
    contact_id: supDevPartner,
    bill_date: '2026-11-10',
    due_date: '2026-12-10',
    category_account_id: contractorsAcc.id,
    tax_rate_id: taxZero.id,
    amount_cents: 195000,
    paid_immediately: false,
    description: 'Frontend prototype sprint for Cascade Roasters',
  });

  recordExpenseOrBill(db, c1.id, 'Priya Patel', 'Staff', {
    contact_id: null,
    bill_date: '2026-11-16',
    due_date: '2026-11-16',
    category_account_id: travelAcc.id,
    tax_rate_id: taxZero.id,
    amount_cents: 41250,
    paid_immediately: true,
    description: 'Portland client workshop travel & lunch',
  });

  // Lock July & August periods to show closed books
  db.prepare(`INSERT INTO accounting_periods (id, company_id, period_ym, locked_at, locked_by) VALUES (?, ?, ?, ?, ?)`).run(
    uid('per'),
    c1.id,
    '2026-07',
    nowIso(),
    'Elena Vance',
  );
  db.prepare(`INSERT INTO accounting_periods (id, company_id, period_ym, locked_at, locked_by) VALUES (?, ?, ?, ?, ?)`).run(
    uid('per'),
    c1.id,
    '2026-08',
    nowIso(),
    'Elena Vance',
  );

  // Seed Bank Transactions (some matching INV-0003 partial balance or Kestrel bill!)
  importBankCsvRows(db, c1.id, 'Elena Vance', 'Owner', [
    { tx_date: '2026-11-20', description: 'ACH CREDIT REDWOOD HEALTH PARTIAL', amount_cents: 300000, reference: 'BNK-8821' },
    { tx_date: '2026-11-22', description: 'DEBIT KESTREL FRONTEND STUDIO', amount_cents: -195000, reference: 'BNK-8829' },
    { tx_date: '2026-11-25', description: 'STRIPE PAYOUT WEB SERVICES', amount_cents: 45000, reference: 'BNK-8840' },
    { tx_date: '2026-11-26', description: 'AWS CLOUD HOSTING SEATTLE', amount_cents: -12840, reference: 'BNK-8844' },
  ]);

  // Company 2: Maple Ridge Bakery Co. (Canada · CAD) to demonstrate strict multi-company isolation
  const c2 = createCompanyWithSeed(db, {
    name: 'Maple Ridge Bakery Co.',
    country: 'CA',
    currency: 'CAD',
    fiscal_year_start_month: 4,
    tax_id: 'BN 719482019RT0001',
    address: '214 Queen St W, Toronto, ON M5V 1Z4',
    owner_name: 'Elena Vance',
    owner_email: 'elena@northstardesign.co',
    opening_cash_cents: 920000, // CA$9,200.00
  });

  const c2Accounts = db.prepare('SELECT * FROM accounts WHERE company_id = ?').all(c2.id) as unknown as Account[];
  const c2Taxes = db.prepare('SELECT * FROM tax_rates WHERE company_id = ?').all(c2.id) as unknown as TaxRate[];
  const c2Sales = c2Accounts.find((a) => a.code === '4000')!;
  const c2Ing = c2Accounts.find((a) => a.code === '5000')!;
  const c2Hst = c2Taxes.find((t) => t.rate_bps === 1300)!;

  const supFlour = uid('con');
  const custCafe = uid('con');
  insertContact.run(custCafe, c2.id, 'customer', 'King West Espresso Bar', 'accounts@kingwest.ca', '(416) 555-0188', '', '300 King St W, Toronto, ON', nowIso());
  insertContact.run(supFlour, c2.id, 'supplier', 'Ontario Heritage Mills', 'orders@ontariomills.ca', '(519) 555-0124', '', 'Guelph, ON', nowIso());

  const c2Inv = createAndPostInvoice(db, c2.id, 'Elena Vance', 'Owner', {
    contact_id: custCafe,
    issue_date: '2026-11-12',
    due_date: '2026-12-12',
    notes: 'Weekly sourdough & croissant wholesale delivery',
    lines: [{ description: 'Wholesale Artisan Pastry Tray', quantity: 18, unit_price_cents: 8500, account_id: c2Sales.id, tax_rate_id: c2Hst.id }],
  });
  recordInvoicePayment(db, c2.id, c2Inv.id, 'Elena Vance', 'Owner', {
    payment_date: '2026-11-19',
    amount_cents: 100000,
    method: 'Interac e-Transfer',
    reference: 'INT-5501',
  });

  recordExpenseOrBill(db, c2.id, 'Elena Vance', 'Owner', {
    contact_id: supFlour,
    bill_date: '2026-11-05',
    due_date: '2026-11-05',
    category_account_id: c2Ing.id,
    tax_rate_id: c2Hst.id,
    amount_cents: 64000,
    paid_immediately: true,
    description: 'Organic stone-milled flour (25 bags)',
  });
}
