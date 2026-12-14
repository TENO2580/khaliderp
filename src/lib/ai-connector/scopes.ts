import { hasPermission } from '@/lib/constants';

export type AiScopeKey =
  | 'dashboard:read'
  | 'inventory:read'
  | 'sales:read'
  | 'customers:read'
  | 'production:read'
  | 'pricing:read'
  | 'pricing:costs'
  | 'purchase:read'
  | 'accounts:read'
  | 'employees:read'
  | 'reports:read'
  | 'actions:write';

export interface AiScopeDefinition {
  key: AiScopeKey;
  label: string;
  description: string;
  category: 'operations' | 'sensitive' | 'actions';
  defaultEnabled: boolean;
  rbacPermission: string;
  tools: string[];
}

export const AI_CONNECTOR_SCOPES: AiScopeDefinition[] = [
  {
    key: 'dashboard:read',
    label: 'Dashboard KPIs & Business Overview',
    description: 'Revenue summaries, order counts, collections, and headline stock balances.',
    category: 'operations',
    defaultEnabled: true,
    rbacPermission: 'dashboard:read',
    tools: ['get_business_overview'],
  },
  {
    key: 'inventory:read',
    label: 'Finished Candle Stock, Batches & Wax Inventory',
    description: 'Consolidated batch stock, remaining finished KG, and raw material wax inventory.',
    category: 'operations',
    defaultEnabled: true,
    rbacPermission: 'batch:read',
    tools: ['get_inventory_and_batches'],
  },
  {
    key: 'sales:read',
    label: 'Sales Orders, Invoices & Payment Status',
    description: 'Sales order list, items, weights, payment statuses, and outstanding balances.',
    category: 'operations',
    defaultEnabled: true,
    rbacPermission: 'sales:read',
    tools: ['search_sales_orders'],
  },
  {
    key: 'customers:read',
    label: 'Customer Directory, Field Routes & Stock Alerts',
    description: 'Customer list, routes, historical totals, and scheduled follow-ups.',
    category: 'operations',
    defaultEnabled: true,
    rbacPermission: 'customers:read',
    tools: ['search_customers'],
  },
  {
    key: 'production:read',
    label: 'Production Runs & Batch Allocations',
    description: 'Production logs, daily quantities produced, wax used, and FIFO batch splits.',
    category: 'operations',
    defaultEnabled: true,
    rbacPermission: 'production:read',
    tools: ['get_production_runs'],
  },
  {
    key: 'pricing:read',
    label: 'Product Catalog & Selling Prices',
    description: 'Dynamic candle products, weights, case quantities, MRP, and selling prices.',
    category: 'operations',
    defaultEnabled: true,
    rbacPermission: 'products:read',
    tools: ['get_product_pricing'],
  },
  {
    key: 'reports:read',
    label: 'Business Reports & ERP Activity Feed',
    description: 'Aggregated business reports, bulk import history, and recent audit activity.',
    category: 'operations',
    defaultEnabled: true,
    rbacPermission: 'reports:read',
    tools: ['get_reports_and_activity'],
  },
  {
    key: 'pricing:costs',
    label: '1 KG Global Costs & Profit Margins (Sensitive)',
    description: 'Unit manufacturing costs, wax/labour/utility rates, and exact profit margins.',
    category: 'sensitive',
    defaultEnabled: false,
    rbacPermission: 'settings:read',
    tools: ['get_product_pricing', 'get_business_overview', 'get_production_runs'],
  },
  {
    key: 'purchase:read',
    label: 'Wax Purchase Orders & Suppliers (Sensitive)',
    description: 'Supplier directory, raw material purchase orders, pricing, and payment state.',
    category: 'sensitive',
    defaultEnabled: false,
    rbacPermission: 'purchase:read',
    tools: ['get_purchases_and_suppliers'],
  },
  {
    key: 'accounts:read',
    label: 'Expenses, Overdue Ledger & Settlements (Sensitive)',
    description: 'Company expense entries and full overdue receivable/payable aging details.',
    category: 'sensitive',
    defaultEnabled: false,
    rbacPermission: 'expenses:read',
    tools: ['get_accounts_and_overdue'],
  },
  {
    key: 'employees:read',
    label: 'Employees, Attendance & Salaries (Sensitive)',
    description: 'Employee roster, departments, daily attendance, and salary figures.',
    category: 'sensitive',
    defaultEnabled: false,
    rbacPermission: 'employees:read',
    tools: ['get_employees_summary'],
  },
  {
    key: 'actions:write',
    label: 'Create Customer Follow-up Notes & Reminders',
    description: 'Allow connected AI to save follow-up notes on customers (never deletes or edits stock).',
    category: 'actions',
    defaultEnabled: false,
    rbacPermission: 'customers:update',
    tools: ['create_customer_followup'],
  },
];

export const DEFAULT_ALLOWED_SCOPES: AiScopeKey[] = AI_CONNECTOR_SCOPES
  .filter((s) => s.defaultEnabled)
  .map((s) => s.key);

export const VALID_SCOPE_KEYS = new Set<string>(AI_CONNECTOR_SCOPES.map((s) => s.key));

export function normalizeScopeList(input: unknown): AiScopeKey[] {
  if (!Array.isArray(input)) return [...DEFAULT_ALLOWED_SCOPES];
  const seen = new Set<AiScopeKey>();
  for (const item of input) {
    if (typeof item === 'string' && VALID_SCOPE_KEYS.has(item)) {
      seen.add(item as AiScopeKey);
    }
  }
  return Array.from(seen);
}

export function getScopeMeta(key: string): AiScopeDefinition | undefined {
  return AI_CONNECTOR_SCOPES.find((s) => s.key === key);
}

export function resolveEffectiveScopes(params: {
  policyEnabled: boolean;
  policyScopes: string[];
  tokenScopes?: unknown;
  userRole: string;
}): Set<AiScopeKey> {
  if (!params.policyEnabled) {
    return new Set();
  }

  const policySet = new Set(params.policyScopes.filter((s) => VALID_SCOPE_KEYS.has(s)));
  const tokenHasExplicitList = Array.isArray(params.tokenScopes);
  const tokenSet = tokenHasExplicitList
    ? new Set((params.tokenScopes as unknown[]).filter((s): s is string => typeof s === 'string' && VALID_SCOPE_KEYS.has(s)))
    : null;

  const effective = new Set<AiScopeKey>();
  for (const def of AI_CONNECTOR_SCOPES) {
    if (!policySet.has(def.key)) continue;
    if (tokenSet && !tokenSet.has(def.key)) continue;
    if (!hasPermission(params.userRole, def.rbacPermission)) continue;
    effective.add(def.key);
  }
  return effective;
}

export function detectConnectorClientInfo(clientName?: string | null, redirectUri?: string | null): {
  platform: 'CHATGPT' | 'CLAUDE' | 'GEMINI' | 'CUSTOM';
  clientOrigin: string;
} {
  let host = '';
  if (redirectUri) {
    try {
      const parsed = new URL(redirectUri);
      host = parsed.hostname;
    } catch {
      host = '';
    }
  }

  const combined = `${clientName || ''} ${host}`.toLowerCase();
  if (combined.includes('chatgpt') || combined.includes('openai')) {
    return {
      platform: 'CHATGPT',
      clientOrigin: host || 'chatgpt.com',
    };
  }
  if (combined.includes('claude') || combined.includes('anthropic')) {
    return {
      platform: 'CLAUDE',
      clientOrigin: host || 'claude.ai',
    };
  }
  if (combined.includes('gemini') || combined.includes('google') || combined.includes('vertex')) {
    return {
      platform: 'GEMINI',
      clientOrigin: host || 'gemini.google.com',
    };
  }
  return {
    platform: 'CUSTOM',
    clientOrigin: host || clientName || 'External AI Client',
  };
}
