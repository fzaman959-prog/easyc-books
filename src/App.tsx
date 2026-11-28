import { useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Building2,
  FileText,
  Landmark,
  LayoutDashboard,
  Menu,
  Plus,
  Receipt,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { BankReconciliationPage } from './components/BankReconciliationPage';
import { NewCompanyModal, SettingsModal } from './components/CompanyModals';
import { ContactsPage } from './components/ContactsPage';
import { ExpensesPage } from './components/ExpensesPage';
import { InvoicesPage } from './components/InvoicesPage';
import { LedgerAuditPage } from './components/LedgerAuditPage';
import { OverviewPage } from './components/OverviewPage';
import { ReportsPage } from './components/ReportsPage';
import { api, type ActorContext, type WorkspacePayload } from './lib/api';
import type { Company } from './shared/types';

type NavTab = 'overview' | 'invoices' | 'expenses' | 'bank' | 'contacts' | 'reports' | 'ledger';

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'invoices', label: 'Invoices', icon: FileText },
  { id: 'expenses', label: 'Expenses & Bills', icon: Receipt },
  { id: 'bank', label: 'Bank Matching', icon: Landmark },
  { id: 'contacts', label: 'Contacts', icon: Users },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'ledger', label: 'Periods & Audit', icon: BookOpen },
];

export default function App() {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [activeCompanyId, setActiveCompanyId] = useState<string>('');
  const [workspace, setWorkspace] = useState<WorkspacePayload | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [advancedMode, setAdvancedMode] = useState(false);
  const [actor, setActor] = useState<ActorContext>({ name: 'Elena Vance', role: 'Owner' });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showNewCompany, setShowNewCompany] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  const [invoiceTrigger, setInvoiceTrigger] = useState(0);
  const [expenseTrigger, setExpenseTrigger] = useState(0);

  async function loadCompanies(selectId?: string) {
    setLoading(true);
    setError(null);
    try {
      const list = await api.listCompanies(actor);
      setCompanies(list);
      const targetId = selectId || activeCompanyId || list[0]?.id || '';
      if (targetId) {
        setActiveCompanyId(targetId);
        const ws = await api.getWorkspace(targetId, actor);
        setWorkspace(ws);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load workspace');
    } finally {
      setLoading(false);
    }
  }

  async function refreshWorkspace(companyId = activeCompanyId) {
    if (!companyId) return;
    try {
      const ws = await api.getWorkspace(companyId, actor);
      setWorkspace(ws);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to refresh workspace');
    }
  }

  useEffect(() => {
    loadCompanies();
  }, []);

  async function handleSelectCompany(id: string) {
    setActiveCompanyId(id);
    setMobileMenuOpen(false);
    await refreshWorkspace(id);
  }

  function handleQuickAction(action: 'new-invoice' | 'new-expense') {
    if (action === 'new-invoice') {
      setActiveTab('invoices');
      setInvoiceTrigger((c) => c + 1);
    } else {
      setActiveTab('expenses');
      setExpenseTrigger((c) => c + 1);
    }
  }

  const activeNavLabel =
    activeTab === 'ledger' && advancedMode
      ? 'General Ledger & Audit'
      : NAV_ITEMS.find((n) => n.id === activeTab)?.label ?? 'Overview';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-white border-r border-slate-200 no-print">
        <div className="px-5 h-16 flex items-center justify-between border-b border-slate-200">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">ClearBooks</span>
        </div>

        {/* Company Switcher */}
        <div className="p-4 border-b border-slate-200 space-y-2">
          <div className="text-xs font-medium text-slate-500">Active company</div>
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Active company"
              value={activeCompanyId}
              onChange={(e) => handleSelectCompany(e.target.value)}
              className="flex-1 min-w-0 px-2.5 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900 truncate"
            >
              {companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.currency})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowNewCompany(true)}
              title="Create new company"
              className="p-2 text-slate-600 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 shrink-0"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Primary Nav */}
        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const label = item.id === 'ledger' && advancedMode ? 'Ledger & Audit' : item.label;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-emerald-50 text-emerald-900'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="inline-flex items-center gap-3">
                  <Icon className={`w-4 h-4 ${isActive ? 'text-emerald-700' : 'text-slate-400'}`} />
                  {label}
                </span>
                {item.id === 'bank' && (workspace?.summary.unmatched_bank_count ?? 0) > 0 && (
                  <span className="text-xs font-mono tabular-nums text-amber-700">
                    {workspace?.summary.unmatched_bank_count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Workspace Controls */}
        <div className="p-4 border-t border-slate-200 space-y-3">
          <label className="flex items-center justify-between gap-2 cursor-pointer text-xs text-slate-700">
            <span className="font-medium">Accounting mode</span>
            <input
              type="checkbox"
              checked={advancedMode}
              onChange={(e) => setAdvancedMode(e.target.checked)}
              className="accent-emerald-700 w-4 h-4"
            />
          </label>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            {advancedMode
              ? 'Showing debits, credits, Chart of Accounts, and Trial Balance.'
              : 'Plain language mode. Toggle to inspect double-entry debits & credits.'}
          </p>
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Settings className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span className="truncate">{actor.name} · {actor.role}</span>
            </span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden bg-slate-900/40 flex no-print">
          <div className="w-72 bg-white h-full flex flex-col border-r border-slate-200">
            <div className="px-5 h-16 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold tracking-tight text-slate-900">ClearBooks</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="text-slate-500">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 border-b border-slate-200 space-y-2">
              <select
                value={activeCompanyId}
                onChange={(e) => handleSelectCompany(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg"
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.currency})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setShowNewCompany(true);
                }}
                className="w-full py-2 text-xs font-medium text-emerald-700 border border-emerald-200 rounded-lg"
              >
                + New Company
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      activeTab === item.id ? 'bg-emerald-50 text-emerald-900' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-2">
              <label className="flex items-center justify-between text-xs text-slate-700">
                <span>Accounting mode</span>
                <input
                  type="checkbox"
                  checked={advancedMode}
                  onChange={(e) => setAdvancedMode(e.target.checked)}
                  className="accent-emerald-700 w-4 h-4"
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setShowSettings(true);
                }}
                className="w-full py-2 px-3 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg text-left"
              >
                Settings · {actor.role}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Context Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-8 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 min-w-0 truncate">
              <Building2 className="w-4 h-4 text-slate-400 shrink-0 hidden sm:block" />
              <span className="truncate font-medium text-slate-900">
                {workspace?.company.name ?? 'Loading...'}
              </span>
              <span aria-hidden="true">/</span>
              <span className="whitespace-nowrap">{activeNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Role: {actor.role}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1280px] w-full mx-auto">
          {error && (
            <div className="mb-6 px-4 py-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between no-print">
              <span>{error}</span>
              <button type="button" onClick={() => setError(null)} className="text-red-600">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {loading || !workspace ? (
            <div className="space-y-4">
              <div className="h-8 w-48 bg-slate-200 rounded animate-pulse" />
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
                <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
                <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
                <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'overview' && (
                <OverviewPage
                  company={workspace.company}
                  summary={workspace.summary}
                  advancedMode={advancedMode}
                  actorRole={actor.role}
                  onNavigate={(t) => setActiveTab(t)}
                  onQuickAction={handleQuickAction}
                />
              )}
              {activeTab === 'invoices' && (
                <InvoicesPage
                  company={workspace.company}
                  accounts={workspace.accounts}
                  taxRates={workspace.taxRates}
                  actor={actor}
                  openCreateTrigger={invoiceTrigger}
                  onDataChanged={() => refreshWorkspace()}
                />
              )}
              {activeTab === 'expenses' && (
                <ExpensesPage
                  company={workspace.company}
                  accounts={workspace.accounts}
                  taxRates={workspace.taxRates}
                  actor={actor}
                  openCreateTrigger={expenseTrigger}
                  onDataChanged={() => refreshWorkspace()}
                />
              )}
              {activeTab === 'bank' && (
                <BankReconciliationPage
                  company={workspace.company}
                  accounts={workspace.accounts}
                  actor={actor}
                  onDataChanged={() => refreshWorkspace()}
                />
              )}
              {activeTab === 'contacts' && (
                <ContactsPage
                  company={workspace.company}
                  actor={actor}
                  onDataChanged={() => refreshWorkspace()}
                />
              )}
              {activeTab === 'reports' && (
                <ReportsPage
                  company={workspace.company}
                  actor={actor}
                  advancedMode={advancedMode}
                />
              )}
              {activeTab === 'ledger' && (
                <LedgerAuditPage
                  company={workspace.company}
                  accounts={workspace.accounts}
                  periods={workspace.periods}
                  actor={actor}
                  advancedMode={advancedMode}
                  onEnableAdvanced={() => setAdvancedMode(true)}
                  onDataChanged={() => refreshWorkspace()}
                />
              )}
            </>
          )}
        </main>
      </div>

      {showNewCompany && (
        <NewCompanyModal
          actor={actor}
          onClose={() => setShowNewCompany(false)}
          onCreated={async (created) => {
            setShowNewCompany(false);
            await loadCompanies(created.id);
            setActiveTab('overview');
          }}
        />
      )}

      {showSettings && workspace && (
        <SettingsModal
          company={workspace.company}
          memberships={workspace.memberships}
          taxRates={workspace.taxRates}
          actor={actor}
          onChangeActor={(next) => setActor(next)}
          onClose={() => setShowSettings(false)}
          onDataChanged={() => refreshWorkspace()}
        />
      )}
    </div>
  );
}
