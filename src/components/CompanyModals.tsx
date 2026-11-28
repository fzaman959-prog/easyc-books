import { useState } from 'react';
import { Download, Plus, X } from 'lucide-react';
import { api, downloadJson, type ActorContext } from '../lib/api';
import { formatBps, parseMoneyToMinorUnits, type Company, type Membership, type TaxRate, type UserRole } from '../shared/types';

interface NewCompanyModalProps {
  actor: ActorContext;
  onClose: () => void;
  onCreated: (company: Company) => void;
}

export function NewCompanyModal({ actor, onClose, onCreated }: NewCompanyModalProps) {
  const [name, setName] = useState('');
  const [country, setCountry] = useState<'US' | 'CA' | 'UK' | 'AU' | 'DE'>('US');
  const [taxId, setTaxId] = useState('');
  const [address, setAddress] = useState('');
  const [openingCash, setOpeningCash] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const countryCurrencyMap: Record<string, string> = {
    US: 'USD',
    CA: 'CAD',
    UK: 'GBP',
    AU: 'AUD',
    DE: 'EUR',
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const currency = countryCurrencyMap[country];
      const created = await api.createCompany(actor, {
        name,
        country,
        currency,
        tax_id: taxId,
        address,
        owner_name: actor.name,
        owner_email: 'owner@company.local',
        opening_cash_cents: openingCash ? parseMoneyToMinorUnits(openingCash, currency) : 0,
      });
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create company');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">Create new company books</h2>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {error && <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">{error}</div>}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Company legal name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Summit Web Studio LLC"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Country & Tax Template</label>
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value as 'US' | 'CA' | 'UK' | 'AU' | 'DE')}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                <option value="US">United States (USD)</option>
                <option value="CA">Canada (CAD · GST/HST)</option>
                <option value="UK">United Kingdom (GBP · VAT)</option>
                <option value="AU">Australia (AUD · GST)</option>
                <option value="DE">Germany (EUR · MwSt)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Opening cash ({countryCurrencyMap[country]})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder="0.00"
                value={openingCash}
                onChange={(e) => setOpeningCash(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Tax / Business ID (optional)</label>
            <input
              type="text"
              value={taxId}
              onChange={(e) => setTaxId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Business address</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>

          <p className="text-xs text-slate-500">
            Creates an isolated tenant with starter Chart of Accounts and regional tax rates.
          </p>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
            >
              {submitting ? 'Creating...' : 'Create Company'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface SettingsModalProps {
  company: Company;
  memberships: Membership[];
  taxRates: TaxRate[];
  actor: ActorContext;
  onChangeActor: (next: ActorContext) => void;
  onClose: () => void;
  onDataChanged: () => void;
}

export function SettingsModal({
  company,
  memberships,
  taxRates,
  actor,
  onChangeActor,
  onClose,
  onDataChanged,
}: SettingsModalProps) {
  const [taxName, setTaxName] = useState('');
  const [taxPct, setTaxPct] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleAddTaxRate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const bps = Math.round(Number(taxPct) * 100);
      await api.createTaxRate(company.id, actor, {
        name: taxName,
        rate_bps: bps,
        is_inclusive: taxInclusive,
      });
      setTaxName('');
      setTaxPct('');
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add tax rate');
    }
  }

  async function handleExportBackup() {
    setError(null);
    try {
      const data = await api.exportCompanyData(company.id, actor);
      downloadJson(`${company.name.toLowerCase().replace(/\s+/g, '-')}-backup.json`, data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export failed');
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-6">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Company Settings & Access</h2>
            <p className="text-xs text-slate-500">
              {company.name} · {company.country} · {company.currency}
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">{error}</div>}

        {/* Role & Team Access */}
        <div className="space-y-3">
          <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Active User Role (Server-Enforced RBAC)
          </h3>
          <p className="text-xs text-slate-500">
            Switch roles to test server-side permissions: Viewers are read-only, Staff cannot void or lock periods, Admins cannot unlock closed months.
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {(['Owner', 'Admin', 'Staff', 'Viewer'] as UserRole[]).map((role) => {
              const member = memberships.find((m) => m.role === role);
              const active = actor.role === role;
              return (
                <button
                  key={role}
                  type="button"
                  onClick={() => onChangeActor({ name: member?.user_name ?? `Demo ${role}`, role })}
                  className={`p-2.5 text-left border rounded-lg transition-colors ${
                    active ? 'border-emerald-700 bg-emerald-50 text-emerald-900' : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-semibold">{role}</div>
                  <div className="text-[11px] text-slate-500 truncate">{member?.user_name ?? 'Test role'}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Tax Rates */}
        <div className="space-y-3 pt-4 border-t border-slate-200">
          <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Company Tax Rates</h3>
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {taxRates.map((tr) => (
              <div key={tr.id} className="px-3.5 py-2 flex items-center justify-between text-xs">
                <span className="font-medium text-slate-900">{tr.name}</span>
                <span className="font-mono text-slate-500">
                  {formatBps(tr.rate_bps)} · {tr.is_inclusive ? 'Inclusive' : 'Added on top'}
                </span>
              </div>
            ))}
          </div>
          {(actor.role === 'Owner' || actor.role === 'Admin') && (
            <form onSubmit={handleAddTaxRate} className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                required
                placeholder="Tax name (e.g. Local Tax)"
                value={taxName}
                onChange={(e) => setTaxName(e.target.value)}
                className="flex-1 min-w-[140px] px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                max="50"
                required
                placeholder="Rate %"
                value={taxPct}
                onChange={(e) => setTaxPct(e.target.value)}
                className="w-24 px-3 py-1.5 text-xs border border-slate-200 rounded-lg font-mono"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={taxInclusive}
                  onChange={(e) => setTaxInclusive(e.target.checked)}
                />
                Inclusive
              </label>
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
            </form>
          )}
        </div>

        {/* Full Data Portability Export */}
        <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-slate-900">Full Company Backup (JSON)</div>
            <div className="text-xs text-slate-500">Download all accounts, invoices, bills, journal lines, and audit history.</div>
          </div>
          <button
            type="button"
            onClick={handleExportBackup}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Download Backup
          </button>
        </div>
      </div>
    </div>
  );
}
