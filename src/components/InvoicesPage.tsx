import { useEffect, useState } from 'react';
import { CreditCard, Plus, Printer, RotateCcw, Search, X } from 'lucide-react';
import { api, downloadCsv, type ActorContext } from '../lib/api';
import {
  formatBps,
  formatMinorToInput,
  formatMoney,
  parseMoneyToMinorUnits,
  type Account,
  type Company,
  type Contact,
  type Invoice,
  type TaxRate,
} from '../shared/types';

interface InvoicesPageProps {
  company: Company;
  accounts: Account[];
  taxRates: TaxRate[];
  actor: ActorContext;
  openCreateTrigger: number;
  onDataChanged: () => void;
}

interface DraftLine {
  description: string;
  quantity: number;
  unitPriceInput: string;
  account_id: string;
  tax_rate_id: string;
}

export function InvoicesPage({
  company,
  accounts,
  taxRates,
  actor,
  openCreateTrigger,
  onDataChanged,
}: InvoicesPageProps) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'open' | 'paid' | 'voided'>('all');
  const [search, setSearch] = useState('');

  // Modals
  const [showCreate, setShowCreate] = useState(false);
  const [payingInvoice, setPayingInvoice] = useState<Invoice | null>(null);
  const [viewingInvoice, setViewingInvoice] = useState<Invoice | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const incomeAccounts = accounts.filter((a) => a.type === 'income');
  const customers = contacts.filter((c) => c.type === 'customer' || c.type === 'both');
  const canWrite = actor.role !== 'Viewer';
  const canVoid = actor.role === 'Owner' || actor.role === 'Admin';

  const today = new Date().toISOString().slice(0, 10);
  const plus30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

  // Create form state
  const [contactId, setContactId] = useState('');
  const [issueDate, setIssueDate] = useState(today);
  const [dueDate, setDueDate] = useState(plus30);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);

  // Payment form state
  const [payDate, setPayDate] = useState(today);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethod, setPayMethod] = useState('Bank Transfer');
  const [payRef, setPayRef] = useState('');

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [invList, conList] = await Promise.all([
        api.listInvoices(company.id, actor),
        api.listContacts(company.id, actor),
      ]);
      setInvoices(invList);
      setContacts(conList);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load invoices');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [company.id]);

  useEffect(() => {
    if (openCreateTrigger > 0 && canWrite) {
      openCreateModal();
    }
  }, [openCreateTrigger]);

  function openCreateModal() {
    const defaultAcc = incomeAccounts[0]?.id ?? '';
    const defaultTax = taxRates[0]?.id ?? '';
    setContactId(customers[0]?.id ?? '');
    setIssueDate(today);
    setDueDate(plus30);
    setNotes('');
    setLines([{ description: '', quantity: 1, unitPriceInput: '', account_id: defaultAcc, tax_rate_id: defaultTax }]);
    setError(null);
    setShowCreate(true);
  }

  function computeDraftTotals() {
    let sub = 0;
    let tax = 0;
    for (const l of lines) {
      const unitCents = parseMoneyToMinorUnits(l.unitPriceInput || '0', company.currency);
      const gross = (Number(l.quantity) || 0) * unitCents;
      const tr = taxRates.find((t) => t.id === l.tax_rate_id);
      if (tr && tr.rate_bps > 0) {
        if (tr.is_inclusive) {
          const tAmt = Math.round((gross * tr.rate_bps) / (10000 + tr.rate_bps));
          sub += gross - tAmt;
          tax += tAmt;
        } else {
          const tAmt = Math.round((gross * tr.rate_bps) / 10000);
          sub += gross;
          tax += tAmt;
        }
      } else {
        sub += gross;
      }
    }
    return { sub, tax, total: sub + tax };
  }

  async function handleCreateInvoice(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await api.createInvoice(company.id, actor, {
        contact_id: contactId,
        issue_date: issueDate,
        due_date: dueDate,
        notes,
        lines: lines.map((l) => ({
          description: l.description,
          quantity: Number(l.quantity),
          unit_price_cents: parseMoneyToMinorUnits(l.unitPriceInput, company.currency),
          account_id: l.account_id,
          tax_rate_id: l.tax_rate_id || null,
        })),
      });
      setShowCreate(false);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create invoice');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payingInvoice) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.recordInvoicePayment(company.id, payingInvoice.id, actor, {
        payment_date: payDate,
        amount_cents: parseMoneyToMinorUnits(payAmountInput, company.currency),
        method: payMethod,
        reference: payRef,
      });
      setPayingInvoice(null);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record payment');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVoidInvoice(inv: Invoice) {
    setError(null);
    try {
      await api.voidInvoice(company.id, inv.id, actor, 'Voided from invoices list');
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not void invoice');
    }
  }

  async function openInvoiceSheet(inv: Invoice) {
    try {
      const full = await api.getInvoice(company.id, inv.id, actor);
      setViewingInvoice(full);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load invoice details');
    }
  }

  const filtered = invoices.filter((inv) => {
    if (filter === 'open' && !['unpaid', 'partial', 'overdue'].includes(inv.payment_status)) return false;
    if (filter === 'paid' && inv.payment_status !== 'paid') return false;
    if (filter === 'voided' && inv.payment_status !== 'voided') return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return inv.invoice_number.toLowerCase().includes(q) || inv.contact_name.toLowerCase().includes(q);
    }
    return true;
  });

  const totals = computeDraftTotals();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 no-print">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Invoices (Money in)</h1>
          <p className="text-sm text-slate-500 mt-1">
            Sequential invoices post directly to your ledger; balances are calculated from actual payments received.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                `${company.name.toLowerCase().replace(/\s+/g, '-')}-invoices.csv`,
                ['Invoice #', 'Customer', 'Issue Date', 'Due Date', 'Status', 'Total', 'Paid', 'Owed'],
                filtered.map((i) => [
                  i.invoice_number,
                  i.contact_name,
                  i.issue_date,
                  i.due_date,
                  i.payment_status,
                  formatMinorToInput(i.total_cents, company.currency),
                  formatMinorToInput(i.paid_cents, company.currency),
                  formatMinorToInput(i.owed_cents, company.currency),
                ]),
              )
            }
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            Export CSV
          </button>
          {canWrite && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New Invoice
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-4 no-print">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-600 hover:text-red-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'open', 'paid', 'voided'] as const).map((tab) => (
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

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search invoice # or customer..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
          />
        </div>
      </div>

      {/* Invoices Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden no-print">
        {loading ? (
          <div className="p-8 space-y-3">
            <div className="h-5 bg-slate-100 rounded w-full animate-pulse" />
            <div className="h-5 bg-slate-100 rounded w-5/6 animate-pulse" />
            <div className="h-5 bg-slate-100 rounded w-4/6 animate-pulse" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-slate-600">No invoices match your current filter.</p>
            {canWrite && (
              <button
                type="button"
                onClick={openCreateModal}
                className="mt-3 inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                Create First Invoice
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Number</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Issued / Due</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Total</th>
                  <th className="py-3 px-4 text-right">Owed</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((inv) => {
                  const statusColor =
                    inv.payment_status === 'paid'
                      ? 'text-emerald-700'
                      : inv.payment_status === 'overdue'
                        ? 'text-red-600 font-medium'
                        : inv.payment_status === 'partial'
                          ? 'text-amber-700 font-medium'
                          : inv.payment_status === 'voided'
                            ? 'text-slate-400 line-through'
                            : 'text-slate-700';

                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono tabular-nums font-medium text-slate-900">
                        <button
                          type="button"
                          onClick={() => openInvoiceSheet(inv)}
                          className="hover:text-emerald-700 hover:underline"
                        >
                          {inv.invoice_number}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-slate-900">{inv.contact_name}</td>
                      <td className="py-3 px-4 text-xs text-slate-500 font-mono tabular-nums">
                        {inv.issue_date} · due {inv.due_date}
                      </td>
                      <td className={`py-3 px-4 text-xs capitalize ${statusColor}`}>
                        {inv.payment_status}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {formatMoney(inv.total_cents, inv.currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatMoney(inv.owed_cents, inv.currency)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openInvoiceSheet(inv)}
                            title="View & Print PDF"
                            className="p-1.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
                          >
                            <Printer className="w-4 h-4" />
                          </button>
                          {canWrite && inv.owed_cents > 0 && inv.status !== 'voided' && (
                            <button
                              type="button"
                              onClick={() => {
                                setPayingInvoice(inv);
                                setPayDate(today);
                                setPayAmountInput(formatMinorToInput(inv.owed_cents, inv.currency));
                                setPayRef('');
                                setError(null);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 whitespace-nowrap"
                            >
                              <CreditCard className="w-3.5 h-3.5" />
                              Record Payment
                            </button>
                          )}
                          {canVoid && inv.status === 'posted' && inv.paid_cents === 0 && (
                            <button
                              type="button"
                              onClick={() => handleVoidInvoice(inv)}
                              title="Void via Reversing Entry"
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Invoice Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <h2 className="text-lg font-semibold text-slate-900">Create new invoice</h2>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateInvoice} className="mt-5 space-y-5">
              {customers.length === 0 ? (
                <div className="p-4 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg">
                  Add a customer in Contacts before creating an invoice.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Customer</label>
                      <select
                        required
                        value={contactId}
                        onChange={(e) => setContactId(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
                      >
                        {customers.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Issue date</label>
                      <input
                        type="date"
                        required
                        value={issueDate}
                        onChange={(e) => setIssueDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Due date</label>
                      <input
                        type="date"
                        required
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg font-mono"
                      />
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-700">Line items</span>
                      <button
                        type="button"
                        onClick={() =>
                          setLines([
                            ...lines,
                            {
                              description: '',
                              quantity: 1,
                              unitPriceInput: '',
                              account_id: incomeAccounts[0]?.id ?? '',
                              tax_rate_id: taxRates[0]?.id ?? '',
                            },
                          ])
                        }
                        className="text-xs font-medium text-emerald-700 hover:text-emerald-800"
                      >
                        + Add line
                      </button>
                    </div>

                    {lines.map((line, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          type="text"
                          required
                          placeholder="Service or item description"
                          value={line.description}
                          onChange={(e) => {
                            const next = [...lines];
                            next[idx] = { ...line, description: e.target.value };
                            setLines(next);
                          }}
                          className="col-span-12 sm:col-span-4 px-3 py-2 text-sm border border-slate-200 rounded-lg"
                        />
                        <select
                          value={line.account_id}
                          onChange={(e) => {
                            const next = [...lines];
                            next[idx] = { ...line, account_id: e.target.value };
                            setLines(next);
                          }}
                          className="col-span-6 sm:col-span-3 px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          {incomeAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.friendly_label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min={1}
                          required
                          value={line.quantity}
                          onChange={(e) => {
                            const next = [...lines];
                            next[idx] = { ...line, quantity: Number(e.target.value) };
                            setLines(next);
                          }}
                          className="col-span-3 sm:col-span-1 px-2 py-2 text-sm border border-slate-200 rounded-lg font-mono text-right"
                        />
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          placeholder="0.00"
                          value={line.unitPriceInput}
                          onChange={(e) => {
                            const next = [...lines];
                            next[idx] = { ...line, unitPriceInput: e.target.value };
                            setLines(next);
                          }}
                          className="col-span-5 sm:col-span-2 px-2.5 py-2 text-sm border border-slate-200 rounded-lg font-mono text-right"
                        />
                        <select
                          value={line.tax_rate_id}
                          onChange={(e) => {
                            const next = [...lines];
                            next[idx] = { ...line, tax_rate_id: e.target.value };
                            setLines(next);
                          }}
                          className="col-span-8 sm:col-span-2 px-2 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          {taxRates.map((tr) => (
                            <option key={tr.id} value={tr.id}>
                              {tr.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end pt-3 border-t border-slate-200">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Notes on invoice</label>
                      <input
                        type="text"
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Payment terms or thank-you note"
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div className="text-right space-y-1 text-sm font-mono tabular-nums">
                      <div className="text-slate-500 text-xs">
                        Subtotal: {formatMoney(totals.sub, company.currency)} · Tax: {formatMoney(totals.tax, company.currency)}
                      </div>
                      <div className="text-lg font-semibold text-slate-900">
                        Total: {formatMoney(totals.total, company.currency)}
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowCreate(false)}
                      className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                    >
                      {submitting ? 'Posting...' : 'Post Invoice'}
                    </button>
                  </div>
                </>
              )}
            </form>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {payingInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                Record payment · {payingInvoice.invoice_number}
              </h2>
              <button type="button" onClick={() => setPayingInvoice(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} className="mt-4 space-y-4">
              <div className="text-xs text-slate-600">
                Customer: <span className="font-medium text-slate-900">{payingInvoice.contact_name}</span> · Remaining owed{' '}
                <span className="font-mono font-medium text-slate-900">
                  {formatMoney(payingInvoice.owed_cents, payingInvoice.currency)}
                </span>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Amount received ({payingInvoice.currency}) — partial payments supported
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={payAmountInput}
                  onChange={(e) => setPayAmountInput(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Payment date</label>
                  <input
                    type="date"
                    required
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Method</label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option>Bank Transfer</option>
                    <option>ACH Transfer</option>
                    <option>Card Payment</option>
                    <option>Check</option>
                    <option>Cash</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Reference</label>
                <input
                  type="text"
                  value={payRef}
                  onChange={(e) => setPayRef(e.target.value)}
                  placeholder="Optional bank or check reference"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setPayingInvoice(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Save Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Printable PDF Invoice Modal */}
      {viewingInvoice && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl p-8 print-only-container">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 no-print">
              <span className="text-xs font-medium text-slate-500">Printable Invoice Preview</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setViewingInvoice(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="mt-6 space-y-6">
              <div className="flex justify-between items-start gap-6">
                <div>
                  <h2 className="text-xl font-bold text-slate-900">{company.name}</h2>
                  <p className="text-xs text-slate-500 mt-1">{company.address}</p>
                  {company.tax_id && <p className="text-xs text-slate-500">{company.tax_id}</p>}
                </div>
                <div className="text-right">
                  <div className="text-xs uppercase tracking-wider text-slate-500">Invoice</div>
                  <div className="text-xl font-mono font-semibold text-slate-900">{viewingInvoice.invoice_number}</div>
                  <div className="text-xs text-slate-500 mt-1 font-mono">
                    Issued {viewingInvoice.issue_date} · Due {viewingInvoice.due_date}
                  </div>
                </div>
              </div>

              <div className="py-4 border-t border-b border-slate-200 flex justify-between items-center text-sm">
                <div>
                  <div className="text-xs text-slate-500">Bill to</div>
                  <div className="font-medium text-slate-900 mt-0.5">{viewingInvoice.contact_name}</div>
                  {viewingInvoice.contact_email && <div className="text-xs text-slate-500">{viewingInvoice.contact_email}</div>}
                </div>
                <div className="text-right">
                  <div className="text-xs text-slate-500">Status</div>
                  <div className="font-medium capitalize text-slate-900 mt-0.5">{viewingInvoice.payment_status}</div>
                </div>
              </div>

              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2">Description</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Unit Price</th>
                    <th className="py-2 text-right">Tax</th>
                    <th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(viewingInvoice.lines ?? []).map((l) => (
                    <tr key={l.id}>
                      <td className="py-2.5 text-slate-900">{l.description}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{l.quantity}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatMoney(l.unit_price_cents, viewingInvoice.currency)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-xs text-slate-500">
                        {formatMoney(l.line_tax_cents, viewingInvoice.currency)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-medium">
                        {formatMoney(l.line_subtotal_cents + l.line_tax_cents, viewingInvoice.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="flex justify-end">
                <div className="w-64 space-y-1.5 text-sm font-mono tabular-nums">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal</span>
                    <span>{formatMoney(viewingInvoice.subtotal_cents, viewingInvoice.currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Tax</span>
                    <span>{formatMoney(viewingInvoice.tax_cents, viewingInvoice.currency)}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-slate-900 pt-1.5 border-t border-slate-200">
                    <span>Total</span>
                    <span>{formatMoney(viewingInvoice.total_cents, viewingInvoice.currency)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700 text-xs">
                    <span>Paid to date</span>
                    <span>-{formatMoney(viewingInvoice.paid_cents, viewingInvoice.currency)}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-slate-900 pt-1 border-t border-slate-200">
                    <span>Amount Due</span>
                    <span>{formatMoney(viewingInvoice.owed_cents, viewingInvoice.currency)}</span>
                  </div>
                </div>
              </div>

              {viewingInvoice.notes && (
                <div className="pt-4 border-t border-slate-100 text-xs text-slate-500">
                  Notes: {viewingInvoice.notes}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
