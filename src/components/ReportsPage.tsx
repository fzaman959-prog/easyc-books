import { useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { api, downloadCsv, type ActorContext } from '../lib/api';
import { formatBps, formatMinorToInput, formatMoney, type Company, type FinancialReports } from '../shared/types';

interface ReportsPageProps {
  company: Company;
  actor: ActorContext;
  advancedMode: boolean;
}

export function ReportsPage({ company, actor, advancedMode }: ReportsPageProps) {
  const today = new Date().toISOString().slice(0, 10);
  const yearStart = `${today.slice(0, 4)}-01-01`;

  const [startDate, setStartDate] = useState(yearStart);
  const [endDate, setEndDate] = useState(today);
  const [asOfDate, setAsOfDate] = useState(today);
  const [activeTab, setActiveTab] = useState<'pnl' | 'balance' | 'aging' | 'tax' | 'trial'>('pnl');
  const [reports, setReports] = useState<FinancialReports | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setReports(await api.getReports(company.id, actor, startDate, endDate, asOfDate));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to generate reports');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [company.id, startDate, endDate, asOfDate]);

  useEffect(() => {
    if (!advancedMode && activeTab === 'trial') {
      setActiveTab('pnl');
    }
  }, [advancedMode]);

  function handleExportCsv() {
    if (!reports) return;
    const prefix = company.name.toLowerCase().replace(/\s+/g, '-');

    if (activeTab === 'pnl') {
      downloadCsv(
        `${prefix}-profit-and-loss.csv`,
        ['Section', 'Code', 'Account', 'Amount'],
        [
          ...reports.profit_and_loss.income.map((r) => [
            'Income',
            r.code,
            r.name,
            formatMinorToInput(r.amount_cents, company.currency),
          ]),
          ...reports.profit_and_loss.expenses.map((r) => [
            'Expense',
            r.code,
            r.name,
            formatMinorToInput(r.amount_cents, company.currency),
          ]),
          ['Summary', '', 'Net Profit', formatMinorToInput(reports.profit_and_loss.net_profit_cents, company.currency)],
        ],
      );
    } else if (activeTab === 'balance') {
      downloadCsv(
        `${prefix}-balance-sheet.csv`,
        ['Section', 'Code', 'Account', 'Amount'],
        [
          ...reports.balance_sheet.assets.map((r) => [
            'Asset',
            r.code,
            r.name,
            formatMinorToInput(r.amount_cents, company.currency),
          ]),
          ...reports.balance_sheet.liabilities.map((r) => [
            'Liability',
            r.code,
            r.name,
            formatMinorToInput(r.amount_cents, company.currency),
          ]),
          ...reports.balance_sheet.equity.map((r) => [
            'Equity',
            r.code,
            r.name,
            formatMinorToInput(r.amount_cents, company.currency),
          ]),
          ['Equity', '', 'Current Year Earnings', formatMinorToInput(reports.balance_sheet.current_earnings_cents, company.currency)],
        ],
      );
    } else if (activeTab === 'aging') {
      downloadCsv(
        `${prefix}-aging.csv`,
        ['Type', 'Contact', 'Current', '1-30 Days', '31-60 Days', '61+ Days', 'Total'],
        [
          ...reports.aging.receivables.map((r) => [
            'Who Owes Me',
            r.contact_name,
            formatMinorToInput(r.current_cents, company.currency),
            formatMinorToInput(r.days_1_30_cents, company.currency),
            formatMinorToInput(r.days_31_60_cents, company.currency),
            formatMinorToInput(r.days_61_plus_cents, company.currency),
            formatMinorToInput(r.total_cents, company.currency),
          ]),
          ...reports.aging.payables.map((r) => [
            'Who I Owe',
            r.contact_name,
            formatMinorToInput(r.current_cents, company.currency),
            formatMinorToInput(r.days_1_30_cents, company.currency),
            formatMinorToInput(r.days_31_60_cents, company.currency),
            formatMinorToInput(r.days_61_plus_cents, company.currency),
            formatMinorToInput(r.total_cents, company.currency),
          ]),
        ],
      );
    } else if (activeTab === 'tax') {
      downloadCsv(
        `${prefix}-tax-summary.csv`,
        ['Tax Rate', 'Rate', 'Taxable Sales', 'Tax Collected', 'Taxable Purchases', 'Input Tax Paid', 'Net Tax Owed'],
        reports.tax_summary.map((t) => [
          t.tax_name,
          formatBps(t.rate_bps),
          formatMinorToInput(t.sales_taxable_cents, company.currency),
          formatMinorToInput(t.tax_collected_cents, company.currency),
          formatMinorToInput(t.purchases_taxable_cents, company.currency),
          formatMinorToInput(t.tax_paid_cents, company.currency),
          formatMinorToInput(t.net_tax_owed_cents, company.currency),
        ]),
      );
    } else if (activeTab === 'trial') {
      downloadCsv(
        `${prefix}-trial-balance.csv`,
        ['Code', 'Account', 'Type', 'Debit', 'Credit'],
        reports.trial_balance.map((tb) => [
          tb.code,
          tb.name,
          tb.type,
          formatMinorToInput(tb.debit_cents, company.currency),
          formatMinorToInput(tb.credit_cents, company.currency),
        ]),
      );
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 no-print">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Financial reports</h1>
          <p className="text-sm text-slate-500 mt-1">
            Generated live from your accrual double-entry ledger · {company.currency}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!reports}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / PDF
          </button>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('pnl')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'pnl' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Profit & Loss
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('balance')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'balance' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Balance Sheet
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('aging')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'aging' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Who Owes Me / Who I Owe
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('tax')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'tax' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Tax Summary
          </button>
          {advancedMode && (
            <button
              type="button"
              onClick={() => setActiveTab('trial')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'trial' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Trial Balance
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {activeTab === 'pnl' || activeTab === 'tax' ? (
            <>
              <span className="text-slate-500">From</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono"
              />
              <span className="text-slate-500">To</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono"
              />
            </>
          ) : (
            <>
              <span className="text-slate-500">As of</span>
              <input
                type="date"
                value={asOfDate}
                onChange={(e) => setAsOfDate(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono"
              />
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {loading || !reports ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-3">
          <div className="h-5 bg-slate-100 rounded w-1/3 animate-pulse" />
          <div className="h-5 bg-slate-100 rounded w-full animate-pulse" />
          <div className="h-5 bg-slate-100 rounded w-5/6 animate-pulse" />
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl p-6 print-only-container">
          {/* Profit & Loss */}
          {activeTab === 'pnl' && (
            <div className="space-y-6">
              <div className="border-b border-slate-200 pb-4">
                <h2 className="text-lg font-semibold text-slate-900">
                  Profit & Loss ({company.name})
                </h2>
                <p className="text-xs text-slate-500 font-mono mt-0.5">
                  Period {reports.start_date} to {reports.end_date} · Accrual basis
                </p>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                  {advancedMode ? 'Income (Revenue Accounts)' : 'Money In (Income)'}
                </h3>
                <div className="divide-y divide-slate-100 border-t border-b border-slate-200">
                  {reports.profit_and_loss.income.length === 0 ? (
                    <div className="py-3 text-sm text-slate-500">No income recorded in this date range.</div>
                  ) : (
                    reports.profit_and_loss.income.map((row) => (
                      <div key={row.account_id} className="py-2.5 flex justify-between text-sm">
                        <span className="text-slate-800">
                          {advancedMode ? `${row.code} · ${row.name}` : row.friendly_label}
                        </span>
                        <span className="font-mono tabular-nums text-slate-900">
                          {formatMoney(row.amount_cents, company.currency)}
                        </span>
                      </div>
                    ))
                  )}
                  <div className="py-2.5 flex justify-between text-sm font-semibold bg-slate-50/70 px-2">
                    <span>Total Income</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(reports.profit_and_loss.total_income_cents, company.currency)}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                  {advancedMode ? 'Operating Expenses' : 'Money Out (Expenses)'}
                </h3>
                <div className="divide-y divide-slate-100 border-t border-b border-slate-200">
                  {reports.profit_and_loss.expenses.length === 0 ? (
                    <div className="py-3 text-sm text-slate-500">No expenses recorded in this date range.</div>
                  ) : (
                    reports.profit_and_loss.expenses.map((row) => (
                      <div key={row.account_id} className="py-2.5 flex justify-between text-sm">
                        <span className="text-slate-800">
                          {advancedMode ? `${row.code} · ${row.name}` : row.friendly_label}
                        </span>
                        <span className="font-mono tabular-nums text-slate-900">
                          {formatMoney(row.amount_cents, company.currency)}
                        </span>
                      </div>
                    ))
                  )}
                  <div className="py-2.5 flex justify-between text-sm font-semibold bg-slate-50/70 px-2">
                    <span>Total Expenses</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(reports.profit_and_loss.total_expenses_cents, company.currency)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="pt-2 flex justify-between items-center text-base font-semibold">
                <span>Net Profit</span>
                <span
                  className={`font-mono tabular-nums text-lg ${
                    reports.profit_and_loss.net_profit_cents >= 0 ? 'text-emerald-700' : 'text-red-600'
                  }`}
                >
                  {formatMoney(reports.profit_and_loss.net_profit_cents, company.currency)}
                </span>
              </div>
            </div>
          )}

          {/* Balance Sheet */}
          {activeTab === 'balance' && (
            <div className="space-y-6">
              <div className="border-b border-slate-200 pb-4">
                <h2 className="text-lg font-semibold text-slate-900">Balance Sheet ({company.name})</h2>
                <p className="text-xs text-slate-500 font-mono mt-0.5">As of {reports.as_of_date}</p>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                  {advancedMode ? 'Assets' : 'What you own (Assets)'}
                </h3>
                <div className="divide-y divide-slate-100 border-t border-b border-slate-200">
                  {reports.balance_sheet.assets.map((row) => (
                    <div key={row.account_id} className="py-2.5 flex justify-between text-sm">
                      <span>{advancedMode ? `${row.code} · ${row.name}` : row.friendly_label}</span>
                      <span className="font-mono tabular-nums">{formatMoney(row.amount_cents, company.currency)}</span>
                    </div>
                  ))}
                  <div className="py-2.5 flex justify-between text-sm font-semibold bg-slate-50/70 px-2">
                    <span>Total Assets</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(reports.balance_sheet.total_assets_cents, company.currency)}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                  {advancedMode ? 'Liabilities' : 'What you owe (Liabilities)'}
                </h3>
                <div className="divide-y divide-slate-100 border-t border-b border-slate-200">
                  {reports.balance_sheet.liabilities.length === 0 ? (
                    <div className="py-2.5 text-sm text-slate-500">No outstanding liabilities.</div>
                  ) : (
                    reports.balance_sheet.liabilities.map((row) => (
                      <div key={row.account_id} className="py-2.5 flex justify-between text-sm">
                        <span>{advancedMode ? `${row.code} · ${row.name}` : row.friendly_label}</span>
                        <span className="font-mono tabular-nums">{formatMoney(row.amount_cents, company.currency)}</span>
                      </div>
                    ))
                  )}
                  <div className="py-2.5 flex justify-between text-sm font-semibold bg-slate-50/70 px-2">
                    <span>Total Liabilities</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(reports.balance_sheet.total_liabilities_cents, company.currency)}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                  {advancedMode ? 'Equity' : 'Owner Stake & Retained Earnings'}
                </h3>
                <div className="divide-y divide-slate-100 border-t border-b border-slate-200">
                  {reports.balance_sheet.equity.map((row) => (
                    <div key={row.account_id} className="py-2.5 flex justify-between text-sm">
                      <span>{advancedMode ? `${row.code} · ${row.name}` : row.friendly_label}</span>
                      <span className="font-mono tabular-nums">{formatMoney(row.amount_cents, company.currency)}</span>
                    </div>
                  ))}
                  <div className="py-2.5 flex justify-between text-sm">
                    <span>Current Earnings (Net Income)</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(reports.balance_sheet.current_earnings_cents, company.currency)}
                    </span>
                  </div>
                  <div className="py-2.5 flex justify-between text-sm font-semibold bg-slate-50/70 px-2">
                    <span>Total Liabilities + Equity</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(
                        reports.balance_sheet.total_liabilities_cents + reports.balance_sheet.total_equity_cents,
                        company.currency,
                      )}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Aging */}
          {activeTab === 'aging' && (
            <div className="space-y-8">
              <div>
                <h2 className="text-base font-semibold text-slate-900 mb-3">Who owes me (Receivables aging)</h2>
                {reports.aging.receivables.length === 0 ? (
                  <p className="text-sm text-slate-500">All customer invoices are paid.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs text-slate-500">
                          <th className="py-2">Customer</th>
                          <th className="py-2 text-right">Current</th>
                          <th className="py-2 text-right">1–30 Days</th>
                          <th className="py-2 text-right">31–60 Days</th>
                          <th className="py-2 text-right">61+ Days</th>
                          <th className="py-2 text-right">Total Owed</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {reports.aging.receivables.map((r) => (
                          <tr key={r.contact_id}>
                            <td className="py-2.5 font-sans font-medium text-slate-900">{r.contact_name}</td>
                            <td className="py-2.5 text-right">{formatMoney(r.current_cents, company.currency)}</td>
                            <td className="py-2.5 text-right text-amber-700">{formatMoney(r.days_1_30_cents, company.currency)}</td>
                            <td className="py-2.5 text-right text-red-600">{formatMoney(r.days_31_60_cents, company.currency)}</td>
                            <td className="py-2.5 text-right text-red-700">{formatMoney(r.days_61_plus_cents, company.currency)}</td>
                            <td className="py-2.5 text-right font-semibold">{formatMoney(r.total_cents, company.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="pt-4 border-t border-slate-200">
                <h2 className="text-base font-semibold text-slate-900 mb-3">Who I owe (Payables aging)</h2>
                {reports.aging.payables.length === 0 ? (
                  <p className="text-sm text-slate-500">No unpaid supplier bills.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-xs text-slate-500">
                          <th className="py-2">Supplier</th>
                          <th className="py-2 text-right">Current</th>
                          <th className="py-2 text-right">1–30 Days</th>
                          <th className="py-2 text-right">31–60 Days</th>
                          <th className="py-2 text-right">61+ Days</th>
                          <th className="py-2 text-right">Total Owed</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {reports.aging.payables.map((r) => (
                          <tr key={r.contact_id}>
                            <td className="py-2.5 font-sans font-medium text-slate-900">{r.contact_name}</td>
                            <td className="py-2.5 text-right">{formatMoney(r.current_cents, company.currency)}</td>
                            <td className="py-2.5 text-right">{formatMoney(r.days_1_30_cents, company.currency)}</td>
                            <td className="py-2.5 text-right">{formatMoney(r.days_31_60_cents, company.currency)}</td>
                            <td className="py-2.5 text-right">{formatMoney(r.days_61_plus_cents, company.currency)}</td>
                            <td className="py-2.5 text-right font-semibold">{formatMoney(r.total_cents, company.currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tax Summary */}
          {activeTab === 'tax' && (
            <div className="space-y-5">
              <div className="border-b border-slate-200 pb-4">
                <h2 className="text-lg font-semibold text-slate-900">Tax Summary ({company.name})</h2>
                <p className="text-xs text-slate-500 mt-1">
                  Estimates for your accountant to review. ClearBooks records tax from invoices and bills; always confirm filings with a qualified accountant.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500">
                      <th className="py-2">Tax Rate</th>
                      <th className="py-2 text-right">Taxable Sales</th>
                      <th className="py-2 text-right">Tax Collected</th>
                      <th className="py-2 text-right">Taxable Purchases</th>
                      <th className="py-2 text-right">Input Tax Paid</th>
                      <th className="py-2 text-right">Net Tax Estimate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {reports.tax_summary.map((t) => (
                      <tr key={t.tax_rate_id}>
                        <td className="py-2.5 font-sans font-medium text-slate-900">{t.tax_name}</td>
                        <td className="py-2.5 text-right">{formatMoney(t.sales_taxable_cents, company.currency)}</td>
                        <td className="py-2.5 text-right">{formatMoney(t.tax_collected_cents, company.currency)}</td>
                        <td className="py-2.5 text-right">{formatMoney(t.purchases_taxable_cents, company.currency)}</td>
                        <td className="py-2.5 text-right">{formatMoney(t.tax_paid_cents, company.currency)}</td>
                        <td className="py-2.5 text-right font-semibold text-slate-900">
                          {formatMoney(t.net_tax_owed_cents, company.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Trial Balance (Advanced Mode) */}
          {activeTab === 'trial' && advancedMode && (
            <div className="space-y-4">
              <div className="border-b border-slate-200 pb-4">
                <h2 className="text-lg font-semibold text-slate-900">Trial Balance ({company.name})</h2>
                <p className="text-xs text-slate-500 font-mono mt-0.5">As of {reports.as_of_date}</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500">
                      <th className="py-2">Code</th>
                      <th className="py-2">Account</th>
                      <th className="py-2">Type</th>
                      <th className="py-2 text-right">Total Debits</th>
                      <th className="py-2 text-right">Total Credits</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {reports.trial_balance.map((tb) => (
                      <tr key={tb.account_id}>
                        <td className="py-2 text-xs text-slate-500">{tb.code}</td>
                        <td className="py-2 font-sans text-slate-900">{tb.name}</td>
                        <td className="py-2 font-sans text-xs capitalize text-slate-500">{tb.type}</td>
                        <td className="py-2 text-right">{formatMoney(tb.debit_cents, company.currency)}</td>
                        <td className="py-2 text-right">{formatMoney(tb.credit_cents, company.currency)}</td>
                      </tr>
                    ))}
                    <tr className="bg-slate-50 font-semibold">
                      <td colSpan={3} className="py-2.5 px-2 font-sans">Totals</td>
                      <td className="py-2.5 text-right">
                        {formatMoney(
                          reports.trial_balance.reduce((s, r) => s + r.debit_cents, 0),
                          company.currency,
                        )}
                      </td>
                      <td className="py-2.5 text-right">
                        {formatMoney(
                          reports.trial_balance.reduce((s, r) => s + r.credit_cents, 0),
                          company.currency,
                        )}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
