import { ArrowDownLeft, ArrowUpRight, CheckCircle2, FileText, Landmark, Plus, Receipt, ShieldCheck } from 'lucide-react';
import type { Company, DashboardSummary, UserRole } from '../shared/types';
import { formatMoney } from '../shared/types';
import { CashFlowChart } from './CashFlowChart';

interface OverviewPageProps {
  company: Company;
  summary: DashboardSummary;
  advancedMode: boolean;
  actorRole: UserRole;
  onNavigate: (tab: 'invoices' | 'expenses' | 'bank' | 'reports' | 'ledger') => void;
  onQuickAction: (action: 'new-invoice' | 'new-expense') => void;
}

export function OverviewPage({
  company,
  summary,
  advancedMode,
  actorRole,
  onNavigate,
  onQuickAction,
}: OverviewPageProps) {
  const canWrite = actorRole !== 'Viewer';
  const books = summary.books_check;
  const allChecksPass =
    books.balanced &&
    books.equation_balanced &&
    books.ar_control_cents === books.ar_invoices_owed_cents &&
    books.ap_control_cents === books.ap_bills_owed_cents;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Where you stand</h1>
          <p className="text-sm text-slate-500 mt-1">
            {company.name} · Base currency {company.currency} · Accrual ledger
          </p>
        </div>
        {canWrite && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onQuickAction('new-expense')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Receipt className="w-4 h-4 text-slate-500" />
              Record Expense
            </button>
            <button
              type="button"
              onClick={() => onQuickAction('new-invoice')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              New Invoice
            </button>
          </div>
        )}
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Cash on hand</div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatMoney(summary.cash_balance_cents, company.currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            Business bank ledger balance
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">This month (Net)</div>
          <div
            className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
              summary.net_month_cents >= 0 ? 'text-emerald-700' : 'text-red-600'
            }`}
          >
            {summary.net_month_cents >= 0 ? '+' : ''}
            {formatMoney(summary.net_month_cents, company.currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500 font-mono tabular-nums">
            In {formatMoney(summary.money_in_month_cents, company.currency)} · Out{' '}
            {formatMoney(summary.money_out_month_cents, company.currency)}
          </div>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('invoices')}
          className="text-left bg-white border border-slate-200 rounded-xl p-5 hover:border-slate-300 transition-colors"
        >
          <div className="text-xs font-medium text-slate-500">Who owes me</div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatMoney(summary.who_owes_me_cents, company.currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {summary.overdue_invoices_count > 0 ? (
              <span className="text-red-600 font-medium">
                {summary.overdue_invoices_count} overdue invoice{summary.overdue_invoices_count > 1 ? 's' : ''}
              </span>
            ) : (
              <span>No overdue invoices</span>
            )}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('expenses')}
          className="text-left bg-white border border-slate-200 rounded-xl p-5 hover:border-slate-300 transition-colors"
        >
          <div className="text-xs font-medium text-slate-500">Who I owe</div>
          <div className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatMoney(summary.who_i_owe_cents, company.currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {summary.unmatched_bank_count > 0
              ? `${summary.unmatched_bank_count} bank items awaiting match`
              : 'All bank items matched'}
          </div>
        </button>
      </div>

      {/* Main Split: Cash Flow + Books Check / Tasks */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between gap-4 mb-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Money in vs. money out</h2>
              <p className="text-xs text-slate-500 mt-0.5">Last 6 months across posted income and expenses</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
            >
              Open Profit & Loss
            </button>
          </div>
          <CashFlowChart data={summary.monthly_cash_flow} currency={company.currency} />
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between gap-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900">Books check</h2>
              <ShieldCheck className={`w-5 h-5 ${allChecksPass ? 'text-emerald-700' : 'text-red-600'}`} />
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Live database check verifying every ledger entry balances to the cent.
            </p>

            <div className="mt-4 divide-y divide-slate-100 border-t border-b border-slate-100 text-xs">
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-600">Double-entry balance</span>
                <span className={`font-medium inline-flex items-center gap-1 ${books.balanced ? 'text-emerald-700' : 'text-red-600'}`}>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {books.balanced ? 'Balanced' : 'Mismatch'}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-600">Accounting equation</span>
                <span className={`font-medium ${books.equation_balanced ? 'text-emerald-700' : 'text-red-600'}`}>
                  {books.equation_balanced ? 'Verified' : 'Out of balance'}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-slate-600">Invoices vs. ledger</span>
                <span className="font-mono tabular-nums text-slate-900">
                  {formatMoney(books.ar_invoices_owed_cents, company.currency)}
                </span>
              </div>
              {advancedMode && (
                <div className="py-2.5 flex items-center justify-between gap-2">
                  <span className="text-slate-600">Total debits = credits</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    {formatMoney(books.total_debits_cents, company.currency)}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            {summary.unmatched_bank_count > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('bank')}
                className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100/70 transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <Landmark className="w-4 h-4" />
                  Reconcile {summary.unmatched_bank_count} bank transaction{summary.unmatched_bank_count > 1 ? 's' : ''}
                </span>
                <span>Review</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('ledger')}
              className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
            >
              <span className="inline-flex items-center gap-2">
                <FileText className="w-4 h-4 text-slate-500" />
                {advancedMode ? 'Inspect General Journal & Locks' : 'Period locks & audit trail'}
              </span>
              <span>Open</span>
            </button>
          </div>
        </div>
      </div>

      {/* Recent Activity */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent ledger activity</h2>
            <p className="text-xs text-slate-500 mt-0.5">All posted transactions are immutable and timestamped</p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ledger')}
            className="text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            View full history
          </button>
        </div>

        {summary.recent_activity.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No transactions recorded yet. Create your first invoice or expense to start your books.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {summary.recent_activity.map((item) => (
              <div key={item.id} className="px-6 py-3 flex items-center justify-between gap-4 hover:bg-slate-50/70">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="text-slate-400 shrink-0">
                    {item.direction === 'in' ? (
                      <ArrowDownLeft className="w-4 h-4 text-emerald-700" />
                    ) : item.direction === 'out' ? (
                      <ArrowUpRight className="w-4 h-4 text-slate-600" />
                    ) : (
                      <FileText className="w-4 h-4 text-slate-400" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm text-slate-900 truncate">{item.description}</div>
                    <div className="text-xs text-slate-500 font-mono tabular-nums">
                      {item.date} · {item.source_type.replace('_', ' ')}
                    </div>
                  </div>
                </div>
                <div className="text-sm font-mono tabular-nums font-medium text-slate-900 shrink-0">
                  {formatMoney(item.amount_cents, company.currency)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
