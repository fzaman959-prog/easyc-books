import { useEffect, useState } from 'react';
import { Check, FileSpreadsheet, Upload, X } from 'lucide-react';
import { api, type ActorContext } from '../lib/api';
import {
  formatMoney,
  parseMoneyToMinorUnits,
  type Account,
  type BankTransaction,
  type Bill,
  type Company,
  type Invoice,
} from '../shared/types';

interface BankReconciliationPageProps {
  company: Company;
  accounts: Account[];
  actor: ActorContext;
  onDataChanged: () => void;
}

export function BankReconciliationPage({
  company,
  accounts,
  actor,
  onDataChanged,
}: BankReconciliationPageProps) {
  const [transactions, setTransactions] = useState<BankTransaction[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [bills, setBills] = useState<Bill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'unmatched' | 'matched' | 'all'>('unmatched');
  const [selectedCategories, setSelectedCategories] = useState<Record<string, string>>({});

  const canWrite = actor.role !== 'Viewer';
  const incomeAccounts = accounts.filter((a) => a.type === 'income');
  const expenseAccounts = accounts.filter((a) => a.type === 'expense');

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [txList, invList, billList] = await Promise.all([
        api.listBankTransactions(company.id, actor),
        api.listInvoices(company.id, actor),
        api.listBills(company.id, actor),
      ]);
      setTransactions(txList);
      setInvoices(invList.filter((i) => i.owed_cents > 0));
      setBills(billList.filter((b) => b.owed_cents > 0));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load bank transactions');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [company.id]);

  async function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length < 2) throw new Error('CSV must include a header row and at least one transaction row.');

      const parsedRows: Array<{ tx_date: string; description: string; amount_cents: number; reference?: string }> = [];
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
        if (cols.length < 3) continue;
        const [tx_date, description, amountStr, reference] = cols;
        const amount_cents = parseMoneyToMinorUnits(amountStr, company.currency);
        if (tx_date && description && amount_cents !== 0) {
          parsedRows.push({ tx_date, description, amount_cents, reference: reference || '' });
        }
      }

      if (!parsedRows.length) {
        throw new Error('No valid rows found. Expected CSV columns: date (YYYY-MM-DD), description, amount, reference.');
      }

      await api.importBankCsv(company.id, actor, parsedRows);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV import failed');
    } finally {
      e.target.value = '';
    }
  }

  async function handleLoadSampleCsv() {
    setError(null);
    const today = new Date().toISOString().slice(0, 10);
    try {
      await api.importBankCsv(company.id, actor, [
        { tx_date: today, description: 'DIRECT CLIENT DEPOSIT', amount_cents: 85000, reference: 'CSV-101' },
        { tx_date: today, description: 'OFFICE SUPPLIES & SHIPPING', amount_cents: -9450, reference: 'CSV-102' },
      ]);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import sample rows');
    }
  }

  async function handleMatch(
    txId: string,
    payload:
      | { mode: 'invoice'; invoice_id: string }
      | { mode: 'bill'; bill_id: string }
      | { mode: 'categorize'; account_id: string; memo?: string }
      | { mode: 'ignore' },
  ) {
    setError(null);
    try {
      await api.matchBankTransaction(company.id, txId, actor, payload);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Match failed');
    }
  }

  const filtered = transactions.filter((t) => {
    if (filter === 'unmatched') return t.status === 'unmatched';
    if (filter === 'matched') return t.status === 'matched';
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Bank reconciliation</h1>
          <p className="text-sm text-slate-500 mt-1">
            Import bank CSV lines (date, description, amount) and match deposits to invoices or categorize direct spending.
          </p>
        </div>
        {canWrite && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleLoadSampleCsv}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-4 h-4 text-slate-500" />
              Import Sample CSV
            </button>
            <label className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 cursor-pointer whitespace-nowrap">
              <Upload className="w-4 h-4" />
              Upload Bank CSV
              <input type="file" accept=".csv,text/csv" onChange={handleCsvFile} className="hidden" />
            </label>
          </div>
        )}
      </div>

      {error && (
        <div className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-600 hover:text-red-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {(['unmatched', 'matched', 'all'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilter(tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors capitalize whitespace-nowrap ${
              filter === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            <div className="h-5 bg-slate-100 rounded w-full animate-pulse" />
            <div className="h-5 bg-slate-100 rounded w-5/6 animate-pulse" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            {filter === 'unmatched'
              ? 'All imported bank transactions are reconciled.'
              : 'No bank transactions found for this filter.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filtered.map((tx) => {
              const isDeposit = tx.amount_cents > 0;
              const categoryOptions = isDeposit ? incomeAccounts : expenseAccounts;
              const selectedCat = selectedCategories[tx.id] ?? categoryOptions[0]?.id ?? '';

              return (
                <div key={tx.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/50">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-mono tabular-nums text-slate-500">{tx.tx_date}</span>
                      <span className="text-sm font-medium text-slate-900 truncate">{tx.description}</span>
                    </div>
                    <div className="text-xs text-slate-500 font-mono">
                      {tx.reference || 'No reference'} · Status: {tx.status}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div
                      className={`text-base font-mono tabular-nums font-semibold mr-2 ${
                        isDeposit ? 'text-emerald-700' : 'text-slate-900'
                      }`}
                    >
                      {isDeposit ? '+' : ''}
                      {formatMoney(tx.amount_cents, company.currency)}
                    </div>

                    {tx.status === 'unmatched' && canWrite && (
                      <>
                        {tx.suggested_match && (
                          <button
                            type="button"
                            onClick={() =>
                              handleMatch(
                                tx.id,
                                tx.suggested_match!.kind === 'invoice'
                                  ? { mode: 'invoice', invoice_id: tx.suggested_match!.id }
                                  : { mode: 'bill', bill_id: tx.suggested_match!.id },
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Match {tx.suggested_match.label}
                          </button>
                        )}

                        {isDeposit && invoices.length > 0 && !tx.suggested_match && (
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              if (e.target.value) handleMatch(tx.id, { mode: 'invoice', invoice_id: e.target.value });
                            }}
                            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            <option value="">Match to invoice...</option>
                            {invoices.map((inv) => (
                              <option key={inv.id} value={inv.id}>
                                {inv.invoice_number} · {inv.contact_name} ({formatMoney(inv.owed_cents, company.currency)})
                              </option>
                            ))}
                          </select>
                        )}

                        {!isDeposit && bills.length > 0 && !tx.suggested_match && (
                          <select
                            defaultValue=""
                            onChange={(e) => {
                              if (e.target.value) handleMatch(tx.id, { mode: 'bill', bill_id: e.target.value });
                            }}
                            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            <option value="">Match to bill...</option>
                            {bills.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.bill_number} · {b.contact_name} ({formatMoney(b.owed_cents, company.currency)})
                              </option>
                            ))}
                          </select>
                        )}

                        <div className="inline-flex items-center gap-1.5">
                          <select
                            value={selectedCat}
                            onChange={(e) =>
                              setSelectedCategories({ ...selectedCategories, [tx.id]: e.target.value })
                            }
                            className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white max-w-[180px]"
                          >
                            {categoryOptions.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.friendly_label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => handleMatch(tx.id, { mode: 'categorize', account_id: selectedCat })}
                            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                          >
                            Post Category
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleMatch(tx.id, { mode: 'ignore' })}
                          className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-800"
                        >
                          Ignore
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
