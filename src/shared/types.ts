export type UserRole = 'Owner' | 'Admin' | 'Staff' | 'Viewer';

export type AccountType = 'asset' | 'liability' | 'equity' | 'income' | 'expense';

export type ContactType = 'customer' | 'supplier' | 'both';

export interface Company {
  id: string;
  name: string;
  country: string;
  currency: string;
  fiscal_year_start_month: number;
  tax_id: string;
  address: string;
  created_at: string;
}

export interface Membership {
  id: string;
  company_id: string;
  user_name: string;
  user_email: string;
  role: UserRole;
}

export interface Account {
  id: string;
  company_id: string;
  code: string;
  name: string;
  friendly_label: string;
  type: AccountType;
  system_key: string | null;
  is_system: number;
}

export interface TaxRate {
  id: string;
  company_id: string;
  name: string;
  rate_bps: number; // 825 = 8.25%
  is_inclusive: number;
  account_id: string;
  is_active: number;
}

export interface Contact {
  id: string;
  company_id: string;
  type: ContactType;
  name: string;
  email: string;
  phone: string;
  tax_number: string;
  address: string;
  is_anonymized: number;
  created_at: string;
  receivable_cents?: number;
  payable_cents?: number;
}

export interface InvoiceLine {
  id: string;
  company_id: string;
  invoice_id: string;
  description: string;
  quantity: number;
  unit_price_cents: number;
  account_id: string;
  tax_rate_id: string | null;
  line_subtotal_cents: number;
  line_tax_cents: number;
  account_name?: string;
  tax_rate_name?: string;
}

export interface Invoice {
  id: string;
  company_id: string;
  invoice_number: string;
  contact_id: string;
  contact_name: string;
  contact_email?: string;
  issue_date: string;
  due_date: string;
  currency: string;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  paid_cents: number; // computed from payment_allocations & ledger
  owed_cents: number; // computed from total_cents - paid_cents (0 if voided)
  status: 'posted' | 'voided';
  payment_status: 'unpaid' | 'partial' | 'paid' | 'overdue' | 'voided';
  notes: string;
  journal_entry_id: string;
  created_at: string;
  lines?: InvoiceLine[];
}

export interface Bill {
  id: string;
  company_id: string;
  bill_number: string;
  contact_id: string | null;
  contact_name: string;
  bill_date: string;
  due_date: string;
  category_account_id: string;
  category_label: string;
  tax_rate_id: string | null;
  tax_rate_name: string | null;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  paid_cents: number; // computed dynamically
  owed_cents: number; // computed dynamically
  paid_immediately: number;
  status: 'posted' | 'voided';
  payment_status: 'unpaid' | 'partial' | 'paid' | 'overdue' | 'voided';
  description: string;
  receipt_data_url: string | null;
  receipt_filename: string | null;
  journal_entry_id: string;
  created_at: string;
}

export interface JournalLine {
  id: string;
  company_id: string;
  journal_entry_id: string;
  account_id: string;
  account_code: string;
  account_name: string;
  account_friendly_label: string;
  account_type: AccountType;
  debit_cents: number;
  credit_cents: number;
  memo: string;
}

export interface JournalEntry {
  id: string;
  company_id: string;
  entry_date: string;
  description: string;
  source_type: string;
  source_id: string | null;
  reverses_entry_id: string | null;
  is_reversed: number;
  created_by: string;
  created_at: string;
  lines: JournalLine[];
}

export interface BankTransaction {
  id: string;
  company_id: string;
  tx_date: string;
  description: string;
  amount_cents: number;
  reference: string;
  status: 'unmatched' | 'matched' | 'ignored';
  matched_journal_entry_id: string | null;
  created_at: string;
  suggested_match?: {
    kind: 'invoice' | 'bill';
    id: string;
    label: string;
    amount_cents: number;
    date: string;
  } | null;
}

export interface AccountingPeriod {
  id: string;
  company_id: string;
  period_ym: string;
  locked_at: string;
  locked_by: string;
}

export interface AuditLogEntry {
  id: string;
  company_id: string;
  actor: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details_json: string;
  created_at: string;
}

export interface BooksCheckResult {
  balanced: boolean;
  total_debits_cents: number;
  total_credits_cents: number;
  unbalanced_entries_count: number;
  assets_cents: number;
  liabilities_plus_equity_plus_net_income_cents: number;
  equation_balanced: boolean;
  ar_control_cents: number;
  ar_invoices_owed_cents: number;
  ap_control_cents: number;
  ap_bills_owed_cents: number;
  checked_at: string;
}

export interface DashboardSummary {
  cash_balance_cents: number;
  money_in_month_cents: number;
  money_out_month_cents: number;
  net_month_cents: number;
  who_owes_me_cents: number;
  overdue_invoices_count: number;
  who_i_owe_cents: number;
  unmatched_bank_count: number;
  monthly_cash_flow: Array<{
    month: string;
    label: string;
    money_in_cents: number;
    money_out_cents: number;
  }>;
  recent_activity: Array<{
    id: string;
    date: string;
    description: string;
    source_type: string;
    amount_cents: number;
    direction: 'in' | 'out' | 'neutral';
  }>;
  books_check: BooksCheckResult;
}

export interface FinancialReports {
  start_date: string;
  end_date: string;
  as_of_date: string;
  profit_and_loss: {
    income: Array<{ account_id: string; code: string; name: string; friendly_label: string; amount_cents: number }>;
    expenses: Array<{ account_id: string; code: string; name: string; friendly_label: string; amount_cents: number }>;
    total_income_cents: number;
    total_expenses_cents: number;
    net_profit_cents: number;
  };
  balance_sheet: {
    assets: Array<{ account_id: string; code: string; name: string; friendly_label: string; amount_cents: number }>;
    liabilities: Array<{ account_id: string; code: string; name: string; friendly_label: string; amount_cents: number }>;
    equity: Array<{ account_id: string; code: string; name: string; friendly_label: string; amount_cents: number }>;
    current_earnings_cents: number;
    total_assets_cents: number;
    total_liabilities_cents: number;
    total_equity_cents: number;
  };
  aging: {
    receivables: Array<{
      contact_id: string;
      contact_name: string;
      current_cents: number;
      days_1_30_cents: number;
      days_31_60_cents: number;
      days_61_plus_cents: number;
      total_cents: number;
    }>;
    payables: Array<{
      contact_id: string;
      contact_name: string;
      current_cents: number;
      days_1_30_cents: number;
      days_31_60_cents: number;
      days_61_plus_cents: number;
      total_cents: number;
    }>;
  };
  tax_summary: Array<{
    tax_rate_id: string;
    tax_name: string;
    rate_bps: number;
    sales_taxable_cents: number;
    tax_collected_cents: number;
    purchases_taxable_cents: number;
    tax_paid_cents: number;
    net_tax_owed_cents: number;
  }>;
  trial_balance: Array<{
    account_id: string;
    code: string;
    name: string;
    type: AccountType;
    debit_cents: number;
    credit_cents: number;
  }>;
}

const CURRENCY_DECIMALS: Record<string, number> = {
  JPY: 0,
  KRW: 0,
  KWD: 3,
  BHD: 3,
  OMR: 3,
};

export function getCurrencyDecimals(currency: string): number {
  return CURRENCY_DECIMALS[currency.toUpperCase()] ?? 2;
}

export function formatMoney(minorUnits: number, currency = 'USD'): string {
  const decimals = getCurrencyDecimals(currency);
  const divisor = Math.pow(10, decimals);
  const value = minorUnits / divisor;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(decimals)}`;
  }
}

export function parseMoneyToMinorUnits(input: string | number, currency = 'USD'): number {
  const decimals = getCurrencyDecimals(currency);
  const factor = Math.pow(10, decimals);
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return 0;
    return Math.round(input * factor);
  }
  const cleaned = input.replace(/[^0-9.-]/g, '');
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return 0;
  return Math.round(parsed * factor);
}

export function formatMinorToInput(minorUnits: number, currency = 'USD'): string {
  const decimals = getCurrencyDecimals(currency);
  const divisor = Math.pow(10, decimals);
  return (minorUnits / divisor).toFixed(decimals);
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}
