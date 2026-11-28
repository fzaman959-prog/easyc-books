import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { getDb } from './server/db.ts';
import {
  LedgerError,
  anonymizeContactPII,
  appendAuditLog,
  assertCompanyExists,
  assertRole,
  createAndPostInvoice,
  createCompanyWithSeed,
  getDashboardSummary,
  getFinancialReports,
  getInvoiceById,
  importBankCsvRows,
  listBankTransactions,
  listBills,
  listContactsWithBalances,
  listInvoices,
  listJournalEntries,
  matchBankTransaction,
  payBill,
  recordExpenseOrBill,
  recordInvoicePayment,
  reverseJournalEntry,
  runBooksCheck,
  seedInitialCompaniesIfEmpty,
  voidBill,
  voidInvoice,
  withTransaction,
} from './server/ledger.ts';
import {
  getSupabaseConnectionStatus,
  readMigrationBundle,
  syncCompanyToSupabase,
  verifySupabaseBearerToken,
} from './server/supabase.ts';
import type { UserRole } from './src/shared/types.ts';

const db = getDb();
seedInitialCompaniesIfEmpty(db);

const app = express();
app.use(express.json({ limit: '2mb' }));

const RoleSchema = z.enum(['Owner', 'Admin', 'Staff', 'Viewer']);

interface AuthedRequest extends express.Request {
  verifiedEmail?: string;
}

app.use(async (req: AuthedRequest, _res, next) => {
  const authHeader = req.header('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    try {
      const user = await verifySupabaseBearerToken(authHeader);
      if (user?.email) {
        req.verifiedEmail = user.email;
      }
    } catch {
      // Ignore invalid optional token; actor headers remain active for demo roles
    }
  }
  next();
});

function getActor(req: AuthedRequest): { actorName: string; actorRole: UserRole } {
  const rawName = String(req.verifiedEmail || req.header('x-actor-name') || 'Elena Vance').trim().slice(0, 80);
  const rawRole = String(req.header('x-actor-role') ?? 'Owner').trim();
  const parsedRole = RoleSchema.safeParse(rawRole);
  return {
    actorName: rawName || 'Elena Vance',
    actorRole: parsedRole.success ? parsedRole.data : 'Viewer',
  };
}

function handleRoute(
  fn: (req: express.Request, res: express.Response) => unknown | Promise<unknown>,
): express.RequestHandler {
  return async (req, res) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent) {
        res.json(result);
      }
    } catch (err) {
      if (err instanceof LedgerError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
        return;
      }
      const message = err instanceof Error ? err.message : 'Unexpected server error';
      res.status(500).json({ error: message });
    }
  };
}

// Companies
app.get(
  '/api/companies',
  handleRoute(() => {
    return db.prepare('SELECT * FROM companies ORDER BY created_at ASC').all();
  }),
);

app.post(
  '/api/companies',
  handleRoute((req) => {
    const schema = z.object({
      name: z.string().min(2).max(120),
      country: z.enum(['US', 'CA', 'UK', 'AU', 'DE']),
      currency: z.string().length(3).optional(),
      fiscal_year_start_month: z.number().int().min(1).max(12).optional(),
      tax_id: z.string().max(60).optional(),
      address: z.string().max(240).optional(),
      owner_name: z.string().min(2).max(80).default('Elena Vance'),
      owner_email: z.string().email().default('elena@northstardesign.co'),
      opening_cash_cents: z.number().int().min(0).optional(),
    });
    const body = schema.parse(req.body);
    return createCompanyWithSeed(db, body);
  }),
);

app.get(
  '/api/companies/:companyId/workspace',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    const company = assertCompanyExists(db, companyId);
    const memberships = db.prepare('SELECT * FROM memberships WHERE company_id = ?').all(companyId);
    const accounts = db.prepare('SELECT * FROM accounts WHERE company_id = ? ORDER BY code ASC').all(companyId);
    const taxRates = db.prepare('SELECT * FROM tax_rates WHERE company_id = ? ORDER BY rate_bps ASC').all(companyId);
    const periods = db
      .prepare('SELECT * FROM accounting_periods WHERE company_id = ? ORDER BY period_ym DESC')
      .all(companyId);
    const summary = getDashboardSummary(db, companyId);
    return { company, memberships, accounts, taxRates, periods, summary };
  }),
);

app.get(
  '/api/companies/:companyId/books-check',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    return runBooksCheck(db, companyId);
  }),
);

app.post(
  '/api/companies/:companyId/tax-rates',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    const { actorName, actorRole } = getActor(req);
    assertRole(actorRole, ['Owner', 'Admin']);

    const schema = z.object({
      name: z.string().min(2).max(80),
      rate_bps: z.number().int().min(0).max(5000),
      is_inclusive: z.boolean().default(false),
    });
    const body = schema.parse(req.body);

    return withTransaction(db, () => {
      const taxAcc = db
        .prepare("SELECT id FROM accounts WHERE company_id = ? AND system_key = 'tax_output'")
        .get(companyId) as { id: string };
      const id = `tax_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      db.prepare(
        `INSERT INTO tax_rates (id, company_id, name, rate_bps, is_inclusive, account_id, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
      ).run(id, companyId, body.name.trim(), body.rate_bps, body.is_inclusive ? 1 : 0, taxAcc.id);
      appendAuditLog(db, companyId, actorName, 'tax_rate.created', 'tax_rate', id, body);
      return db.prepare('SELECT * FROM tax_rates WHERE id = ?').get(id);
    });
  }),
);

// Contacts
app.get(
  '/api/companies/:companyId/contacts',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    return listContactsWithBalances(db, companyId);
  }),
);

app.post(
  '/api/companies/:companyId/contacts',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    const { actorName, actorRole } = getActor(req);
    assertRole(actorRole, ['Owner', 'Admin', 'Staff']);

    const schema = z.object({
      type: z.enum(['customer', 'supplier', 'both']),
      name: z.string().min(1).max(120),
      email: z.string().max(120).optional().default(''),
      phone: z.string().max(40).optional().default(''),
      tax_number: z.string().max(60).optional().default(''),
      address: z.string().max(240).optional().default(''),
    });
    const body = schema.parse(req.body);

    return withTransaction(db, () => {
      const id = `con_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
      db.prepare(
        `INSERT INTO contacts (id, company_id, type, name, email, phone, tax_number, address, is_anonymized, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      ).run(
        id,
        companyId,
        body.type,
        body.name.trim(),
        body.email.trim(),
        body.phone.trim(),
        body.tax_number.trim(),
        body.address.trim(),
        new Date().toISOString(),
      );
      appendAuditLog(db, companyId, actorName, 'contact.created', 'contact', id, { name: body.name, type: body.type });
      return listContactsWithBalances(db, companyId).find((c) => c.id === id);
    });
  }),
);

app.post(
  '/api/companies/:companyId/contacts/:contactId/anonymize',
  handleRoute((req) => {
    const { companyId, contactId } = req.params;
    assertCompanyExists(db, companyId);
    const { actorName, actorRole } = getActor(req);
    return anonymizeContactPII(db, companyId, contactId, actorName, actorRole);
  }),
);

// Invoices
app.get(
  '/api/companies/:companyId/invoices',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    return listInvoices(db, companyId);
  }),
);

app.get(
  '/api/companies/:companyId/invoices/:invoiceId',
  handleRoute((req) => {
    const { companyId, invoiceId } = req.params;
    assertCompanyExists(db, companyId);
    return getInvoiceById(db, companyId, invoiceId);
  }),
);

app.post(
  '/api/companies/:companyId/invoices',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({
      contact_id: z.string().min(1),
      issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      notes: z.string().max(500).optional(),
      lines: z
        .array(
          z.object({
            description: z.string().min(1).max(200),
            quantity: z.number().int().positive(),
            unit_price_cents: z.number().int().min(0),
            account_id: z.string().min(1),
            tax_rate_id: z.string().nullable().optional(),
          }),
        )
        .min(1),
    });
    const body = schema.parse(req.body);
    return createAndPostInvoice(db, companyId, actorName, actorRole, body);
  }),
);

app.post(
  '/api/companies/:companyId/invoices/:invoiceId/payments',
  handleRoute((req) => {
    const { companyId, invoiceId } = req.params;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({
      payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      amount_cents: z.number().int().positive(),
      method: z.string().max(60).optional(),
      reference: z.string().max(120).optional(),
    });
    const body = schema.parse(req.body);
    return recordInvoicePayment(db, companyId, invoiceId, actorName, actorRole, body);
  }),
);

app.post(
  '/api/companies/:companyId/invoices/:invoiceId/void',
  handleRoute((req) => {
    const { companyId, invoiceId } = req.params;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({ reason: z.string().max(200).optional() });
    const body = schema.parse(req.body ?? {});
    return voidInvoice(db, companyId, invoiceId, actorName, actorRole, body.reason);
  }),
);

// Expenses & Bills
app.get(
  '/api/companies/:companyId/bills',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    return listBills(db, companyId);
  }),
);

app.post(
  '/api/companies/:companyId/bills',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({
      contact_id: z.string().nullable().optional(),
      bill_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      category_account_id: z.string().min(1),
      tax_rate_id: z.string().nullable().optional(),
      amount_cents: z.number().int().positive(),
      paid_immediately: z.boolean(),
      description: z.string().min(1).max(240),
      receipt_data_url: z
        .string()
        .max(600000)
        .refine((v) => v.startsWith('data:image/'), 'Receipt must be a compressed image data URL')
        .nullable()
        .optional(),
      receipt_filename: z.string().max(120).nullable().optional(),
    });
    const body = schema.parse(req.body);
    return recordExpenseOrBill(db, companyId, actorName, actorRole, body);
  }),
);

app.post(
  '/api/companies/:companyId/bills/:billId/payments',
  handleRoute((req) => {
    const { companyId, billId } = req.params;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({
      payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      amount_cents: z.number().int().positive(),
      method: z.string().max(60).optional(),
      reference: z.string().max(120).optional(),
    });
    const body = schema.parse(req.body);
    return payBill(db, companyId, billId, actorName, actorRole, body);
  }),
);

app.post(
  '/api/companies/:companyId/bills/:billId/void',
  handleRoute((req) => {
    const { companyId, billId } = req.params;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({ reason: z.string().max(200).optional() });
    const body = schema.parse(req.body ?? {});
    return voidBill(db, companyId, billId, actorName, actorRole, body.reason);
  }),
);

// Bank Transactions & CSV Reconciliation
app.get(
  '/api/companies/:companyId/bank-transactions',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    return listBankTransactions(db, companyId);
  }),
);

app.post(
  '/api/companies/:companyId/bank-transactions/import',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({
      rows: z
        .array(
          z.object({
            tx_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            description: z.string().min(1).max(200),
            amount_cents: z.number().int(),
            reference: z.string().max(80).optional(),
          }),
        )
        .min(1)
        .max(500),
    });
    const body = schema.parse(req.body);
    return importBankCsvRows(db, companyId, actorName, actorRole, body.rows);
  }),
);

app.post(
  '/api/companies/:companyId/bank-transactions/:txId/match',
  handleRoute((req) => {
    const { companyId, txId } = req.params;
    const { actorName, actorRole } = getActor(req);
    const schema = z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('invoice'), invoice_id: z.string().min(1) }),
      z.object({ mode: z.literal('bill'), bill_id: z.string().min(1) }),
      z.object({ mode: z.literal('categorize'), account_id: z.string().min(1), memo: z.string().max(200).optional() }),
      z.object({ mode: z.literal('ignore') }),
    ]);
    const body = schema.parse(req.body);
    return matchBankTransaction(db, companyId, txId, actorName, actorRole, body);
  }),
);

// Reports
app.get(
  '/api/companies/:companyId/reports',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    const today = new Date().toISOString().slice(0, 10);
    const yearStart = `${today.slice(0, 4)}-01-01`;
    const startDate = String(req.query.start_date ?? yearStart);
    const endDate = String(req.query.end_date ?? today);
    const asOfDate = String(req.query.as_of_date ?? endDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) {
      throw new LedgerError('Invalid report date query parameter. Use YYYY-MM-DD.');
    }
    return getFinancialReports(db, companyId, startDate, endDate, asOfDate);
  }),
);

// Journal, Periods & Audit Log
app.get(
  '/api/companies/:companyId/journal',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    return listJournalEntries(db, companyId);
  }),
);

app.post(
  '/api/companies/:companyId/journal/:entryId/reverse',
  handleRoute((req) => {
    const { companyId, entryId } = req.params;
    const { actorName, actorRole } = getActor(req);
    const schema = z.object({
      reason: z.string().min(2).max(200),
      reversal_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    });
    const body = schema.parse(req.body);
    const reversalId = reverseJournalEntry(db, companyId, entryId, actorName, actorRole, body.reason, body.reversal_date);
    return { reversal_entry_id: reversalId };
  }),
);

app.get(
  '/api/companies/:companyId/audit-log',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    return db
      .prepare('SELECT * FROM audit_log WHERE company_id = ? ORDER BY created_at DESC LIMIT 200')
      .all(companyId);
  }),
);

app.post(
  '/api/companies/:companyId/periods/lock',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    const { actorName, actorRole } = getActor(req);
    assertRole(actorRole, ['Owner', 'Admin']);

    const schema = z.object({ period_ym: z.string().regex(/^\d{4}-\d{2}$/) });
    const body = schema.parse(req.body);

    return withTransaction(db, () => {
      const existing = db
        .prepare('SELECT id FROM accounting_periods WHERE company_id = ? AND period_ym = ?')
        .get(companyId, body.period_ym);
      if (existing) throw new LedgerError(`Period ${body.period_ym} is already locked.`, 409);

      const id = `per_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      db.prepare(
        `INSERT INTO accounting_periods (id, company_id, period_ym, locked_at, locked_by)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(id, companyId, body.period_ym, new Date().toISOString(), actorName);

      appendAuditLog(db, companyId, actorName, 'period.locked', 'accounting_period', body.period_ym, {
        period_ym: body.period_ym,
      });
      return db.prepare('SELECT * FROM accounting_periods WHERE company_id = ? ORDER BY period_ym DESC').all(companyId);
    });
  }),
);

app.post(
  '/api/companies/:companyId/periods/unlock',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    const { actorName, actorRole } = getActor(req);
    assertRole(actorRole, ['Owner']);

    const schema = z.object({ period_ym: z.string().regex(/^\d{4}-\d{2}$/) });
    const body = schema.parse(req.body);

    return withTransaction(db, () => {
      db.prepare('DELETE FROM accounting_periods WHERE company_id = ? AND period_ym = ?').run(companyId, body.period_ym);
      appendAuditLog(db, companyId, actorName, 'period.unlocked', 'accounting_period', body.period_ym, {
        period_ym: body.period_ym,
      });
      return db.prepare('SELECT * FROM accounting_periods WHERE company_id = ? ORDER BY period_ym DESC').all(companyId);
    });
  }),
);

app.get(
  '/api/companies/:companyId/export',
  handleRoute((req) => {
    const companyId = req.params.companyId;
    const company = assertCompanyExists(db, companyId);
    const { actorName } = getActor(req);
    appendAuditLog(db, companyId, actorName, 'company.data_exported', 'company', companyId, {});

    return {
      exported_at: new Date().toISOString(),
      company,
      accounts: db.prepare('SELECT * FROM accounts WHERE company_id = ?').all(companyId),
      tax_rates: db.prepare('SELECT * FROM tax_rates WHERE company_id = ?').all(companyId),
      contacts: listContactsWithBalances(db, companyId),
      invoices: listInvoices(db, companyId),
      bills: listBills(db, companyId),
      journal_entries: listJournalEntries(db, companyId),
      accounting_periods: db.prepare('SELECT * FROM accounting_periods WHERE company_id = ?').all(companyId),
      audit_log: db.prepare('SELECT * FROM audit_log WHERE company_id = ? ORDER BY created_at DESC').all(companyId),
    };
  }),
);

// External Supabase Integration Routes
app.get(
  '/api/supabase/status',
  handleRoute(async () => {
    return getSupabaseConnectionStatus();
  }),
);

app.get(
  '/api/supabase/migration-sql',
  handleRoute(() => {
    return readMigrationBundle();
  }),
);

app.post(
  '/api/supabase/sync-company/:companyId',
  handleRoute(async (req: AuthedRequest) => {
    const companyId = req.params.companyId;
    assertCompanyExists(db, companyId);
    const { actorName, actorRole } = getActor(req);
    assertRole(actorRole, ['Owner', 'Admin']);
    const ownerEmail = req.verifiedEmail || 'owner@company.local';
    const result = await syncCompanyToSupabase(db, companyId, ownerEmail);
    appendAuditLog(db, companyId, actorName, 'supabase.company_synced', 'company', companyId, result);
    return result;
  }),
);

// Vite Dev Middleware or Production Static Serving
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*path}', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`ClearBooks running on http://0.0.0.0:${port}`);
  });
}

startServer();
