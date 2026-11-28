import { useEffect, useState } from 'react';
import { CreditCard, Image as ImageIcon, Plus, RotateCcw, Search, Upload, X } from 'lucide-react';
import { api, downloadCsv, type ActorContext } from '../lib/api';
import { compressReceiptImage } from '../lib/imageCompress';
import {
  formatMinorToInput,
  formatMoney,
  parseMoneyToMinorUnits,
  type Account,
  type Bill,
  type Company,
  type Contact,
  type TaxRate,
} from '../shared/types';

interface ExpensesPageProps {
  company: Company;
  accounts: Account[];
  taxRates: TaxRate[];
  actor: ActorContext;
  openCreateTrigger: number;
  onDataChanged: () => void;
}

export function ExpensesPage({
  company,
  accounts,
  taxRates,
  actor,
  openCreateTrigger,
  onDataChanged,
}: ExpensesPageProps) {
  const [bills, setBills] = useState<Bill[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'unpaid' | 'paid' | 'voided'>('all');
  const [search, setSearch] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [payingBill, setPayingBill] = useState<Bill | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<Bill | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const expenseCategories = accounts.filter((a) => a.type === 'expense' || a.code === '1500');
  const suppliers = contacts.filter((c) => c.type === 'supplier' || c.type === 'both');
  const canWrite = actor.role !== 'Viewer';
  const canVoid = actor.role === 'Owner' || actor.role === 'Admin';
  const today = new Date().toISOString().slice(0, 10);

  // Create form state
  const [paidImmediately, setPaidImmediately] = useState(true);
  const [contactId, setContactId] = useState('');
  const [billDate, setBillDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [categoryAccountId, setCategoryAccountId] = useState('');
  const [taxRateId, setTaxRateId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [description, setDescription] = useState('');
  const [receiptDataUrl, setReceiptDataUrl] = useState<string | null>(null);
  const [receiptFilename, setReceiptFilename] = useState<string | null>(null);
  const [receiptSizeKb, setReceiptSizeKb] = useState<number | null>(null);

  // Pay bill state
  const [payDate, setPayDate] = useState(today);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethod, setPayMethod] = useState('Bank Transfer');

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [billList, conList] = await Promise.all([
        api.listBills(company.id, actor),
        api.listContacts(company.id, actor),
      ]);
      setBills(billList);
      setContacts(conList);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load expenses');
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
    setPaidImmediately(true);
    setContactId('');
    setBillDate(today);
    setDueDate(today);
    setCategoryAccountId(expenseCategories[0]?.id ?? '');
    setTaxRateId(taxRates[0]?.id ?? '');
    setAmountInput('');
    setDescription('');
    setReceiptDataUrl(null);
    setReceiptFilename(null);
    setReceiptSizeKb(null);
    setError(null);
    setShowCreate(true);
  }

  async function handleReceiptUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressReceiptImage(file);
      setReceiptDataUrl(compressed.dataUrl);
      setReceiptFilename(compressed.filename);
      setReceiptSizeKb(compressed.sizeKb);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process receipt image');
    }
  }

  async function handleCreateExpense(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await api.createBill(company.id, actor, {
        contact_id: contactId || null,
        bill_date: billDate,
        due_date: paidImmediately ? billDate : dueDate,
        category_account_id: categoryAccountId,
        tax_rate_id: taxRateId || null,
        amount_cents: parseMoneyToMinorUnits(amountInput, company.currency),
        paid_immediately: paidImmediately,
        description,
        receipt_data_url: receiptDataUrl,
        receipt_filename: receiptFilename,
      });
      setShowCreate(false);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record expense');
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePayBill(e: React.FormEvent) {
    e.preventDefault();
    if (!payingBill) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.payBill(company.id, payingBill.id, actor, {
        payment_date: payDate,
        amount_cents: parseMoneyToMinorUnits(payAmountInput, company.currency),
        method: payMethod,
      });
      setPayingBill(null);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pay bill');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVoidBill(bill: Bill) {
    setError(null);
    try {
      await api.voidBill(company.id, bill.id, actor, 'Voided from expenses view');
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not void expense');
    }
  }

  const filtered = bills.filter((b) => {
    if (filter === 'unpaid' && !['unpaid', 'partial', 'overdue'].includes(b.payment_status)) return false;
    if (filter === 'paid' && b.payment_status !== 'paid') return false;
    if (filter === 'voided' && b.payment_status !== 'voided') return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        b.bill_number.toLowerCase().includes(q) ||
        b.contact_name.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q) ||
        b.category_label.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Expenses & Bills (Money out)</h1>
          <p className="text-sm text-slate-500 mt-1">
            Pick a plain category for what you spent money on; receipt photos are compressed automatically before saving.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() =>
              downloadCsv(
                `${company.name.toLowerCase().replace(/\s+/g, '-')}-expenses.csv`,
                ['Number', 'Date', 'Supplier', 'What Was This For', 'Description', 'Status', 'Total', 'Owed'],
                filtered.map((b) => [
                  b.bill_number,
                  b.bill_date,
                  b.contact_name,
                  b.category_label,
                  b.description,
                  b.payment_status,
                  formatMinorToInput(b.total_cents, company.currency),
                  formatMinorToInput(b.owed_cents, company.currency),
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
              Record Expense
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-4">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-600 hover:text-red-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'unpaid', 'paid', 'voided'] as const).map((tab) => (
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
            placeholder="Search supplier, category, note..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
          />
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            <div className="h-5 bg-slate-100 rounded w-full animate-pulse" />
            <div className="h-5 bg-slate-100 rounded w-5/6 animate-pulse" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-slate-600">No expenses or supplier bills found.</p>
            {canWrite && (
              <button
                type="button"
                onClick={openCreateModal}
                className="mt-3 inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                Record First Expense
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Ref</th>
                  <th className="py-3 px-4">What was this for?</th>
                  <th className="py-3 px-4">Supplier & Note</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Total</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono tabular-nums text-xs font-medium text-slate-700">
                      {b.bill_number}
                    </td>
                    <td className="py-3 px-4 text-slate-900 font-medium">{b.category_label}</td>
                    <td className="py-3 px-4">
                      <div className="text-slate-900">{b.description}</div>
                      <div className="text-xs text-slate-500">{b.contact_name}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 font-mono tabular-nums">{b.bill_date}</td>
                    <td
                      className={`py-3 px-4 text-xs capitalize ${
                        b.payment_status === 'paid'
                          ? 'text-emerald-700'
                          : b.payment_status === 'voided'
                            ? 'text-slate-400 line-through'
                            : 'text-amber-700 font-medium'
                      }`}
                    >
                      {b.payment_status}
                      {b.owed_cents > 0 && ` (${formatMoney(b.owed_cents, company.currency)})`}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                      {formatMoney(b.total_cents, company.currency)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        {b.receipt_data_url && (
                          <button
                            type="button"
                            onClick={() => setReceiptPreview(b)}
                            title="View Receipt"
                            className="p-1.5 text-slate-500 hover:text-slate-900 rounded hover:bg-slate-100"
                          >
                            <ImageIcon className="w-4 h-4" />
                          </button>
                        )}
                        {canWrite && b.owed_cents > 0 && b.status !== 'voided' && (
                          <button
                            type="button"
                            onClick={() => {
                              setPayingBill(b);
                              setPayDate(today);
                              setPayAmountInput(formatMinorToInput(b.owed_cents, company.currency));
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 whitespace-nowrap"
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            Pay Bill
                          </button>
                        )}
                        {canVoid && b.status === 'posted' && (b.paid_immediately === 1 || b.paid_cents === 0) && (
                          <button
                            type="button"
                            onClick={() => handleVoidBill(b)}
                            title="Void via Reversing Entry"
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded hover:bg-red-50"
                          >
                            <RotateCcw className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Record Expense Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Record expense or supplier bill</h2>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateExpense} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setPaidImmediately(true)}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    paidImmediately ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Paid Now (Expense)
                </button>
                <button
                  type="button"
                  onClick={() => setPaidImmediately(false)}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                    !paidImmediately ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  Pay Later (Supplier Bill)
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">What was this for?</label>
                <select
                  required
                  value={categoryAccountId}
                  onChange={(e) => setCategoryAccountId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {expenseCategories.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.friendly_label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input
                  type="text"
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g., Monthly cloud hosting or printer paper"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Supplier (optional)</label>
                  <select
                    value={contactId}
                    onChange={(e) => setContactId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="">Direct / Merchant</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Tax rate</label>
                  <select
                    value={taxRateId}
                    onChange={(e) => setTaxRateId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    {taxRates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Amount ({company.currency})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    placeholder="0.00"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {paidImmediately ? 'Expense date' : 'Bill date'}
                  </label>
                  <input
                    type="date"
                    required
                    value={billDate}
                    onChange={(e) => setBillDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                  />
                </div>
              </div>

              {!paidImmediately && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Due date</label>
                  <input
                    type="date"
                    required
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Receipt photo (compressed automatically in browser)
                </label>
                <label className="flex items-center justify-between px-3 py-2.5 border border-dashed border-slate-300 rounded-lg cursor-pointer hover:bg-slate-50">
                  <span className="inline-flex items-center gap-2 text-xs text-slate-600">
                    <Upload className="w-4 h-4 text-slate-400" />
                    {receiptFilename
                      ? `${receiptFilename} (${receiptSizeKb} KB compressed)`
                      : 'Attach receipt photo (JPG/PNG)'}
                  </span>
                  <input type="file" accept="image/*" onChange={handleReceiptUpload} className="hidden" />
                </label>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                >
                  {submitting ? 'Posting...' : paidImmediately ? 'Save Expense' : 'Save Bill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pay Bill Modal */}
      {payingBill && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Pay bill · {payingBill.bill_number}</h2>
              <button type="button" onClick={() => setPayingBill(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handlePayBill} className="mt-4 space-y-4">
              <div className="text-xs text-slate-600">
                Supplier: <span className="font-medium text-slate-900">{payingBill.contact_name}</span> · Remaining owed{' '}
                <span className="font-mono font-medium text-slate-900">
                  {formatMoney(payingBill.owed_cents, company.currency)}
                </span>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Amount ({company.currency})</label>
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
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setPayingBill(null)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Pay Bill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receipt Lightbox */}
      {receiptPreview && receiptPreview.receipt_data_url && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">{receiptPreview.bill_number} Receipt</h3>
                <p className="text-xs text-slate-500">{receiptPreview.receipt_filename}</p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptPreview(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <img
              src={receiptPreview.receipt_data_url}
              alt={`Receipt for ${receiptPreview.bill_number}`}
              className="w-full max-h-[65vh] object-contain rounded-lg border border-slate-200 bg-slate-50"
            />
          </div>
        </div>
      )}
    </div>
  );
}
