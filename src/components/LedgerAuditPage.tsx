import { useEffect, useState } from 'react';
import { Lock, RotateCcw, Unlock, X } from 'lucide-react';
import { api, type ActorContext } from '../lib/api';
import {
  formatMoney,
  type Account,
  type AccountingPeriod,
  type AuditLogEntry,
  type Company,
  type JournalEntry,
} from '../shared/types';

interface LedgerAuditPageProps {
  company: Company;
  accounts: Account[];
  periods: AccountingPeriod[];
  actor: ActorContext;
  advancedMode: boolean;
  onEnableAdvanced: () => void;
  onDataChanged: () => void;
}

export function LedgerAuditPage({
  company,
  accounts,
  periods,
  actor,
  advancedMode,
  onEnableAdvanced,
  onDataChanged,
}: LedgerAuditPageProps) {
  const [tab, setTab] = useState<'periods' | 'audit' | 'journal' | 'coa'>(advancedMode ? 'journal' : 'periods');
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [auditLog, setAuditLog] = useState<AuditLogEntry[]>([]);
  const [newPeriodYm, setNewPeriodYm] = useState(new Date().toISOString().slice(0, 7));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const canLock = actor.role === 'Owner' || actor.role === 'Admin';
  const canUnlock = actor.role === 'Owner';

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [jList, aList] = await Promise.all([
        api.listJournal(company.id, actor),
        api.listAuditLog(company.id, actor),
      ]);
      setJournal(jList);
      setAuditLog(aList);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load ledger & audit data');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [company.id]);

  async function handleLockPeriod(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.lockPeriod(company.id, actor, newPeriodYm);
      onDataChanged();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to lock period');
    }
  }

  async function handleUnlockPeriod(ym: string) {
    setError(null);
    try {
      await api.unlockPeriod(company.id, actor, ym);
      onDataChanged();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unlock period');
    }
  }

  async function handleReverseEntry(entry: JournalEntry) {
    setError(null);
    try {
      await api.reverseJournalEntry(company.id, entry.id, actor, 'Correction via reversing entry');
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reverse entry');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            {advancedMode ? 'General Ledger, Periods & Audit' : 'Period Locks & Audit Trail'}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Posted entries cannot be edited or deleted. Close monthly periods to block backdated changes.
          </p>
        </div>
        {!advancedMode && (
          <button
            type="button"
            onClick={() => {
              onEnableAdvanced();
              setTab('journal');
            }}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            Show Accounting Debits & Credits
          </button>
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

      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
        <button
          type="button"
          onClick={() => setTab('periods')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
            tab === 'periods' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Period Locks ({periods.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('audit')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
            tab === 'audit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Audit Log ({auditLog.length})
        </button>
        {advancedMode && (
          <>
            <button
              type="button"
              onClick={() => setTab('journal')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === 'journal' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              General Journal ({journal.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('coa')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === 'coa' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Chart of Accounts ({accounts.length})
            </button>
          </>
        )}
      </div>

      {/* Period Locks */}
      {tab === 'periods' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Closed accounting months</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Any invoice, expense, payment, or reversal dated inside a locked month is rejected by the database.
              </p>
            </div>
            {canLock && (
              <form onSubmit={handleLockPeriod} className="flex items-center gap-2">
                <input
                  type="month"
                  required
                  value={newPeriodYm}
                  onChange={(e) => setNewPeriodYm(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-slate-200 rounded-lg font-mono"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                >
                  <Lock className="w-3.5 h-3.5" />
                  Lock Month
                </button>
              </form>
            )}
          </div>

          {periods.length === 0 ? (
            <p className="text-sm text-slate-500">No accounting periods locked yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 border-t border-slate-200">
              {periods.map((p) => (
                <div key={p.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                  <div>
                    <span className="font-mono font-semibold text-slate-900">{p.period_ym}</span>
                    <span className="text-xs text-slate-500 ml-3">
                      Locked by {p.locked_by} on {p.locked_at.slice(0, 10)}
                    </span>
                  </div>
                  {canUnlock && (
                    <button
                      type="button"
                      onClick={() => handleUnlockPeriod(p.period_ym)}
                      className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900"
                    >
                      <Unlock className="w-3.5 h-3.5" />
                      Unlock (Owner)
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Audit Log */}
      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-sm text-slate-500">Loading audit trail...</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4">Timestamp (UTC)</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLog.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-slate-500 whitespace-nowrap">
                        {row.created_at.replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="py-2.5 px-4 font-medium text-slate-900">{row.actor}</td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-700">{row.action}</td>
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-500 max-w-md truncate">
                        {row.details_json}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* General Journal (Advanced) */}
      {tab === 'journal' && advancedMode && (
        <div className="space-y-4">
          {journal.map((entry) => (
            <div key={entry.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-slate-900">{entry.description}</div>
                  <div className="text-xs text-slate-500 font-mono tabular-nums">
                    {entry.entry_date} · {entry.id} · by {entry.created_by}
                    {entry.is_reversed === 1 && ' · Reversed'}
                    {entry.reverses_entry_id && ` · Reverses ${entry.reverses_entry_id}`}
                  </div>
                </div>
                {canLock && entry.is_reversed === 0 && !entry.reverses_entry_id && (
                  <button
                    type="button"
                    onClick={() => handleReverseEntry(entry)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Post Reversal
                  </button>
                )}
              </div>
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-500">
                    <th className="py-2 px-5">Account</th>
                    <th className="py-2 px-5">Memo</th>
                    <th className="py-2 px-5 text-right">Debit</th>
                    <th className="py-2 px-5 text-right">Credit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {entry.lines.map((line) => (
                    <tr key={line.id}>
                      <td className="py-2 px-5 text-slate-900">
                        <span className="font-mono text-slate-500 mr-2">{line.account_code}</span>
                        {line.account_name}
                      </td>
                      <td className="py-2 px-5 text-slate-500">{line.memo}</td>
                      <td className="py-2 px-5 text-right font-mono tabular-nums text-slate-900">
                        {line.debit_cents > 0 ? formatMoney(line.debit_cents, company.currency) : '—'}
                      </td>
                      <td className="py-2 px-5 text-right font-mono tabular-nums text-slate-900">
                        {line.credit_cents > 0 ? formatMoney(line.credit_cents, company.currency) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {/* Chart of Accounts (Advanced) */}
      {tab === 'coa' && advancedMode && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <table className="w-full text-left text-sm border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Code</th>
                <th className="py-3 px-4">Account Name</th>
                <th className="py-3 px-4">Non-Accountant Label</th>
                <th className="py-3 px-4">Type</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.map((acc) => (
                <tr key={acc.id}>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-slate-600">{acc.code}</td>
                  <td className="py-2.5 px-4 font-medium text-slate-900">{acc.name}</td>
                  <td className="py-2.5 px-4 text-slate-600">{acc.friendly_label}</td>
                  <td className="py-2.5 px-4 text-xs capitalize text-slate-500">{acc.type}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
