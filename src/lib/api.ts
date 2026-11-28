import type {
  Account,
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
  Membership,
  TaxRate,
  UserRole,
} from '../shared/types';

export interface ActorContext {
  name: string;
  role: UserRole;
  accessToken?: string;
}

export interface SupabaseStatusPayload {
  server_configured: boolean;
  client_configured: boolean;
  project_host: string | null;
  schema_ready: boolean;
  status_message: string;
}

export interface WorkspacePayload {
  company: Company;
  memberships: Membership[];
  accounts: Account[];
  taxRates: TaxRate[];
  periods: AccountingPeriod[];
  summary: DashboardSummary;
}

async function request<T>(url: string, actor: ActorContext, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-actor-name': actor.name,
    'x-actor-role': actor.role,
  };
  if (actor.accessToken) {
    headers['Authorization'] = `Bearer ${actor.accessToken}`;
  }
  const res = await fetch(url, {
    ...init,
    headers: {
      ...headers,
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  listCompanies: (actor: ActorContext) => request<Company[]>('/api/companies', actor),
  createCompany: (
    actor: ActorContext,
    body: {
      name: string;
      country: 'US' | 'CA' | 'UK' | 'AU' | 'DE';
      currency?: string;
      tax_id?: string;
      address?: string;
      owner_name: string;
      owner_email: string;
      opening_cash_cents?: number;
    },
  ) => request<Company>('/api/companies', actor, { method: 'POST', body: JSON.stringify(body) }),

  getWorkspace: (companyId: string, actor: ActorContext) =>
    request<WorkspacePayload>(`/api/companies/${companyId}/workspace`, actor),

  runBooksCheck: (companyId: string, actor: ActorContext) =>
    request<BooksCheckResult>(`/api/companies/${companyId}/books-check`, actor),

  createTaxRate: (
    companyId: string,
    actor: ActorContext,
    body: { name: string; rate_bps: number; is_inclusive: boolean },
  ) => request<TaxRate>(`/api/companies/${companyId}/tax-rates`, actor, { method: 'POST', body: JSON.stringify(body) }),

  listContacts: (companyId: string, actor: ActorContext) =>
    request<Contact[]>(`/api/companies/${companyId}/contacts`, actor),
  createContact: (
    companyId: string,
    actor: ActorContext,
    body: { type: 'customer' | 'supplier' | 'both'; name: string; email?: string; phone?: string; tax_number?: string; address?: string },
  ) => request<Contact>(`/api/companies/${companyId}/contacts`, actor, { method: 'POST', body: JSON.stringify(body) }),
  anonymizeContact: (companyId: string, contactId: string, actor: ActorContext) =>
    request<Contact>(`/api/companies/${companyId}/contacts/${contactId}/anonymize`, actor, { method: 'POST', body: '{}' }),

  listInvoices: (companyId: string, actor: ActorContext) =>
    request<Invoice[]>(`/api/companies/${companyId}/invoices`, actor),
  getInvoice: (companyId: string, invoiceId: string, actor: ActorContext) =>
    request<Invoice>(`/api/companies/${companyId}/invoices/${invoiceId}`, actor),
  createInvoice: (
    companyId: string,
    actor: ActorContext,
    body: {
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
  ) => request<Invoice>(`/api/companies/${companyId}/invoices`, actor, { method: 'POST', body: JSON.stringify(body) }),
  recordInvoicePayment: (
    companyId: string,
    invoiceId: string,
    actor: ActorContext,
    body: { payment_date: string; amount_cents: number; method?: string; reference?: string },
  ) =>
    request<Invoice>(`/api/companies/${companyId}/invoices/${invoiceId}/payments`, actor, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  voidInvoice: (companyId: string, invoiceId: string, actor: ActorContext, reason?: string) =>
    request<Invoice>(`/api/companies/${companyId}/invoices/${invoiceId}/void`, actor, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  listBills: (companyId: string, actor: ActorContext) =>
    request<Bill[]>(`/api/companies/${companyId}/bills`, actor),
  createBill: (
    companyId: string,
    actor: ActorContext,
    body: {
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
  ) => request<Bill>(`/api/companies/${companyId}/bills`, actor, { method: 'POST', body: JSON.stringify(body) }),
  payBill: (
    companyId: string,
    billId: string,
    actor: ActorContext,
    body: { payment_date: string; amount_cents: number; method?: string; reference?: string },
  ) =>
    request<Bill>(`/api/companies/${companyId}/bills/${billId}/payments`, actor, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  voidBill: (companyId: string, billId: string, actor: ActorContext, reason?: string) =>
    request<Bill>(`/api/companies/${companyId}/bills/${billId}/void`, actor, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  listBankTransactions: (companyId: string, actor: ActorContext) =>
    request<BankTransaction[]>(`/api/companies/${companyId}/bank-transactions`, actor),
  importBankCsv: (
    companyId: string,
    actor: ActorContext,
    rows: Array<{ tx_date: string; description: string; amount_cents: number; reference?: string }>,
  ) =>
    request<BankTransaction[]>(`/api/companies/${companyId}/bank-transactions/import`, actor, {
      method: 'POST',
      body: JSON.stringify({ rows }),
    }),
  matchBankTransaction: (
    companyId: string,
    txId: string,
    actor: ActorContext,
    body:
      | { mode: 'invoice'; invoice_id: string }
      | { mode: 'bill'; bill_id: string }
      | { mode: 'categorize'; account_id: string; memo?: string }
      | { mode: 'ignore' },
  ) =>
    request<BankTransaction[]>(`/api/companies/${companyId}/bank-transactions/${txId}/match`, actor, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getReports: (companyId: string, actor: ActorContext, startDate: string, endDate: string, asOfDate: string) =>
    request<FinancialReports>(
      `/api/companies/${companyId}/reports?start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}&as_of_date=${encodeURIComponent(asOfDate)}`,
      actor,
    ),

  listJournal: (companyId: string, actor: ActorContext) =>
    request<JournalEntry[]>(`/api/companies/${companyId}/journal`, actor),
  reverseJournalEntry: (companyId: string, entryId: string, actor: ActorContext, reason: string) =>
    request<{ reversal_entry_id: string }>(`/api/companies/${companyId}/journal/${entryId}/reverse`, actor, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  listAuditLog: (companyId: string, actor: ActorContext) =>
    request<AuditLogEntry[]>(`/api/companies/${companyId}/audit-log`, actor),
  lockPeriod: (companyId: string, actor: ActorContext, period_ym: string) =>
    request<AccountingPeriod[]>(`/api/companies/${companyId}/periods/lock`, actor, {
      method: 'POST',
      body: JSON.stringify({ period_ym }),
    }),
  unlockPeriod: (companyId: string, actor: ActorContext, period_ym: string) =>
    request<AccountingPeriod[]>(`/api/companies/${companyId}/periods/unlock`, actor, {
      method: 'POST',
      body: JSON.stringify({ period_ym }),
    }),

  exportCompanyData: (companyId: string, actor: ActorContext) =>
    request<Record<string, unknown>>(`/api/companies/${companyId}/export`, actor),

  getSupabaseStatus: (actor: ActorContext) => request<SupabaseStatusPayload>('/api/supabase/status', actor),
  getSupabaseMigrationSql: (actor: ActorContext) =>
    request<{ migrationSql: string; pgTapTestSql: string }>('/api/supabase/migration-sql', actor),
  syncCompanyToSupabase: (companyId: string, actor: ActorContext) =>
    request<{ supabase_company_id: string; synced_accounts: number; synced_entries: number }>(
      `/api/supabase/sync-company/${companyId}`,
      actor,
      { method: 'POST', body: '{}' },
    ),
};

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
  const escapeCell = (val: string | number) => {
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
