import { useEffect, useState } from 'react';
import { Plus, ShieldAlert, X } from 'lucide-react';
import { api, type ActorContext } from '../lib/api';
import { formatMoney, type Company, type Contact } from '../shared/types';

interface ContactsPageProps {
  company: Company;
  actor: ActorContext;
  onDataChanged: () => void;
}

export function ContactsPage({ company, actor, onDataChanged }: ContactsPageProps) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'customer' | 'supplier'>('all');
  const [showCreate, setShowCreate] = useState(false);

  const [type, setType] = useState<'customer' | 'supplier' | 'both'>('customer');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const canWrite = actor.role !== 'Viewer';
  const canAdmin = actor.role === 'Owner' || actor.role === 'Admin';

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setContacts(await api.listContacts(company.id, actor));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load contacts');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [company.id]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await api.createContact(company.id, actor, { type, name, email, phone, address });
      setShowCreate(false);
      setName('');
      setEmail('');
      setPhone('');
      setAddress('');
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add contact');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAnonymize(contact: Contact) {
    setError(null);
    try {
      await api.anonymizeContact(company.id, contact.id, actor);
      await load();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anonymization failed');
    }
  }

  const filtered = contacts.filter((c) => {
    if (filter === 'customer') return c.type === 'customer' || c.type === 'both';
    if (filter === 'supplier') return c.type === 'supplier' || c.type === 'both';
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Customers & Suppliers</h1>
          <p className="text-sm text-slate-500 mt-1">
            Balances update live from invoices and bills; personal details can be anonymized for privacy compliance without altering financial totals.
          </p>
        </div>
        {canWrite && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Add Contact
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

      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {(['all', 'customer', 'supplier'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilter(tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors capitalize whitespace-nowrap ${
              filter === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab === 'all' ? 'All Contacts' : `${tab}s`}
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
            No contacts added yet for {company.name}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Name</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Contact Info</th>
                  <th className="py-3 px-4 text-right">Owes You</th>
                  <th className="py-3 px-4 text-right">You Owe</th>
                  <th className="py-3 px-4 text-right">Privacy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-medium text-slate-900">{c.name}</td>
                    <td className="py-3 px-4 text-xs capitalize text-slate-600">{c.type}</td>
                    <td className="py-3 px-4 text-xs text-slate-500">
                      {c.is_anonymized
                        ? 'Personal data removed'
                        : [c.email, c.phone].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                      {formatMoney(c.receivable_cents ?? 0, company.currency)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                      {formatMoney(c.payable_cents ?? 0, company.currency)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      {canAdmin && !c.is_anonymized && (
                        <button
                          type="button"
                          onClick={() => handleAnonymize(c)}
                          title="Anonymize personal fields while keeping financial history"
                          className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-600"
                        >
                          <ShieldAlert className="w-3.5 h-3.5" />
                          Anonymize PII
                        </button>
                      )}
                      {c.is_anonymized === 1 && <span className="text-xs text-slate-400">Anonymized</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Add customer or supplier</h2>
              <button type="button" onClick={() => setShowCreate(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Type</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as 'customer' | 'supplier' | 'both')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  <option value="customer">Customer</option>
                  <option value="supplier">Supplier</option>
                  <option value="both">Both Customer & Supplier</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Business or person name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Billing address</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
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
                  {submitting ? 'Saving...' : 'Save Contact'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
