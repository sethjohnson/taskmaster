import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { getMonarchMcpPath } from '../server/config.ts';
import type { TaskView } from '../shared/types.ts';

const MONARCH_FETCH_TIMEOUT_MS = 5000;
const ALLOWED_READ_TOOLS = new Set(['GetAccounts', 'GetInvestments']);

export interface MonarchAccountItem {
  id?: string;
  name?: string;
  type?: string;
  subtype?: string;
  balance?: number;
  formatted_balance?: string;
  institution?: string;
  is_hidden?: boolean;
  include_in_net_worth?: boolean;
}

export interface MonarchHoldingAccountRef {
  account_id?: string;
  account_name?: string;
  quantity?: number;
  value?: number;
}

export interface MonarchInvestmentItem {
  ticker?: string;
  name?: string;
  quantity?: number;
  value?: number;
  formatted_value?: string;
  security_type?: string;
  account_holdings?: MonarchHoldingAccountRef[];
}

export interface MonarchReaderDeps {
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
}

export interface MonarchSnapshotResult {
  summary: string;
  accountCount: number;
  includedInvestments: boolean;
  asOfDate: string;
}

const FINANCIAL_KEYWORDS_RE =
  /\b(?:401k|401\(k\)|hsa|ira|roth|emergency\s+cash|emergency\s+fund|credit\s+card|portfolio|rebalanc\w*|invest\w*|financial|cash\s+reserve|cash\s+needs|savings|checking|budget\w*|mortgage|loan|gsu|rsu|brokerage|net\s+worth|tax\w*|cfp|advisor|monarch|debt|pay\s*off|pay\s+down|estate\s+plan\w*|beneficiar\w*|allocation|vanguard|fidelity|schwab|ally|chase|healthequity|wells\s+fargo)\b/i;

const INVESTMENT_KEYWORDS_RE =
  /\b(?:401k|401\(k\)|hsa|ira|roth|portfolio|rebalanc\w*|invest\w*|gsu|rsu|brokerage|allocation|etf|mutual\s+fund|index\s+fund|stock|bond|risk\s+tolerance|financial\s+standing|cfp|retirement|beneficiar\w*|estate\s+plan\w*|vanguard|fidelity|schwab|healthequity)\b/i;

export function isFinancialContextRelevant(text: string): boolean {
  return FINANCIAL_KEYWORDS_RE.test(text);
}

export function isInvestmentContextRelevant(text: string): boolean {
  return INVESTMENT_KEYWORDS_RE.test(text);
}

export async function loadDefaultMonarchDeps(): Promise<MonarchReaderDeps> {
  const monarchPath = getMonarchMcpPath();
  if (!monarchPath || !fs.existsSync(monarchPath)) {
    throw new Error(
      monarchPath
        ? `Monarch MCP module not found at ${monarchPath}`
        : 'TASKMASTER_MONARCH_MCP_PATH is not configured',
    );
  }
  const mod = (await import(pathToFileURL(monarchPath).href)) as {
    callMonarchMcpTool?: (name: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  if (typeof mod.callMonarchMcpTool !== 'function') {
    throw new Error(`Monarch MCP module does not export callMonarchMcpTool`);
  }
  const fn = mod.callMonarchMcpTool;
  return {
    callTool: async (name, args) => {
      if (!ALLOWED_READ_TOOLS.has(name)) {
        throw new Error(`Blocked non-read Monarch tool: ${name}`);
      }
      return fn(name, args);
    },
  };
}

function parseMcpToolJson<T>(raw: unknown): T | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { content?: Array<{ text?: string }> };
  if (Array.isArray(rec.content)) {
    const text = rec.content
      .map((c) => (typeof c?.text === 'string' ? c.text : ''))
      .join('\n')
      .trim();
    if (!text) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      return null;
    }
  }
  return raw as T;
}

function fmtUsd(amount: number): string {
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return amount < 0 ? `-$${formatted}` : `$${formatted}`;
}

function cleanAccountLabel(acc: MonarchAccountItem): string {
  const rawName = (acc.name ?? 'Account')
    .replace(/\s*\(\.\.\.\d+\)\s*/g, '')
    .replace(/\s*-\s*\*+\d+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const inst = (acc.institution ?? '').trim();
  if (inst && !rawName.toLowerCase().includes(inst.toLowerCase())) {
    return `${inst} — ${rawName}`;
  }
  return rawName || inst || 'Account';
}

function classifyAccount(acc: MonarchAccountItem): 'cash' | 'credit' | 'investment' | 'loan' | 'asset' {
  const type = `${acc.type ?? ''} ${acc.subtype ?? ''} ${acc.name ?? ''}`.toLowerCase();
  if (/\bcredit\s*card\b/.test(type)) return 'credit';
  if (/\b(?:checking|savings|money\s*market|cash\s*management|high\s*yield)\b/.test(type)) {
    if (!/\b(?:401|hsa|ira|brokerage|retirement)\b/.test(type)) return 'cash';
  }
  if (/\b(?:401\(?k\)?|hsa|ira|roth|brokerage|investment|retirement|529|stock|equity|gsu|rsu|vested)\b/.test(type)) {
    return 'investment';
  }
  if (/\b(?:mortgage|loan|line\s+of\s+credit|auto\s+loan|student\s+loan)\b/.test(type)) {
    return 'loan';
  }
  if (/\b(?:real\s*estate|property|home|vehicle|car)\b/.test(type)) {
    return 'asset';
  }
  if ((acc.balance ?? 0) < 0) return 'credit';
  return 'cash';
}

export function formatMonarchFinancialSnapshot(params: {
  accounts: MonarchAccountItem[];
  investments?: MonarchInvestmentItem[];
  asOfDate: string;
  mode?: 'full' | 'compact';
}): string {
  const mode = params.mode ?? 'full';
  const maxChars = mode === 'compact' ? 1400 : 4500;
  const groups: Record<'cash' | 'credit' | 'investment' | 'loan' | 'asset', MonarchAccountItem[]> = {
    cash: [],
    credit: [],
    investment: [],
    loan: [],
    asset: [],
  };

  for (const acc of params.accounts) {
    if (acc.is_hidden) continue;
    const bal = typeof acc.balance === 'number' && Number.isFinite(acc.balance) ? acc.balance : 0;
    const bucket = classifyAccount(acc);
    groups[bucket].push({ ...acc, balance: bal });
  }

  for (const key of Object.keys(groups) as Array<keyof typeof groups>) {
    groups[key].sort((a, b) => Math.abs(b.balance ?? 0) - Math.abs(a.balance ?? 0));
  }

  const totalCash = groups.cash.reduce((s, a) => s + (a.balance ?? 0), 0);
  const totalCreditOwed = groups.credit.reduce((s, a) => s + Math.abs(a.balance ?? 0), 0);
  const netCashAfterCards = totalCash - totalCreditOwed;
  const totalInvestments = groups.investment.reduce((s, a) => s + (a.balance ?? 0), 0);

  const lines: string[] = [
    `Monarch live balances as of ${params.asOfDate}:`,
    `- Total Liquid Cash: ${fmtUsd(totalCash)} | Credit Card Balances Owed: ${fmtUsd(totalCreditOwed)} | Net Cash After Paying Cards: ${fmtUsd(netCashAfterCards)}`,
  ];

  if (groups.cash.length > 0) {
    lines.push('Cash & Checking/Savings:');
    for (const a of groups.cash.slice(0, mode === 'compact' ? 6 : 12)) {
      if (Math.abs(a.balance ?? 0) < 0.01 && mode === 'compact') continue;
      lines.push(`  - ${cleanAccountLabel(a)} (${a.type ?? 'Cash'}): ${fmtUsd(a.balance ?? 0)}`);
    }
  }

  const nonzeroCards = groups.credit.filter((a) => Math.abs(a.balance ?? 0) >= 0.01);
  if (nonzeroCards.length > 0) {
    lines.push('Credit Cards (non-zero balances):');
    for (const a of nonzeroCards.slice(0, mode === 'compact' ? 6 : 12)) {
      lines.push(`  - ${cleanAccountLabel(a)}: ${fmtUsd(Math.abs(a.balance ?? 0))} owed`);
    }
  } else if (groups.credit.length > 0) {
    lines.push('Credit Cards: all $0.00 balance');
  }

  if (groups.investment.length > 0) {
    lines.push(`Retirement & Investment Accounts (Total: ${fmtUsd(totalInvestments)}):`);
    for (const a of groups.investment.slice(0, mode === 'compact' ? 6 : 14)) {
      if (Math.abs(a.balance ?? 0) < 0.01 && mode === 'compact') continue;
      lines.push(`  - ${cleanAccountLabel(a)} (${a.type ?? 'Investment'}): ${fmtUsd(a.balance ?? 0)}`);
    }
  }

  if (mode === 'full' && groups.loan.length > 0) {
    lines.push('Loans & Mortgages:');
    for (const a of groups.loan.slice(0, 6)) {
      lines.push(`  - ${cleanAccountLabel(a)}: ${fmtUsd(Math.abs(a.balance ?? 0))}`);
    }
  }

  if (mode === 'full' && params.investments && params.investments.length > 0) {
    const byAccount = new Map<string, Array<{ label: string; value: number }>>();
    for (const inv of params.investments) {
      const ticker = (inv.ticker ?? '').trim();
      const secType = (inv.security_type ?? '').trim();
      const baseLabel = ticker
        ? secType
          ? `${ticker} (${secType})`
          : ticker
        : (inv.name ?? secType ?? 'Holding').trim();

      if (Array.isArray(inv.account_holdings) && inv.account_holdings.length > 0) {
        for (const h of inv.account_holdings) {
          const val = typeof h.value === 'number' && Number.isFinite(h.value) ? h.value : 0;
          if (val < 1) continue;
          const accName = cleanAccountLabel({ name: h.account_name ?? 'Investment Account' });
          const list = byAccount.get(accName) ?? [];
          list.push({ label: baseLabel, value: val });
          byAccount.set(accName, list);
        }
      } else if (typeof inv.value === 'number' && inv.value >= 1) {
        const list = byAccount.get('Unassigned Holdings') ?? [];
        list.push({ label: baseLabel, value: inv.value });
        byAccount.set('Unassigned Holdings', list);
      }
    }

    if (byAccount.size > 0) {
      lines.push('Investment Holdings by Account:');
      for (const [accName, holdings] of byAccount.entries()) {
        holdings.sort((a, b) => b.value - a.value);
        const accTotal = holdings.reduce((s, h) => s + h.value, 0);
        const topParts = holdings.slice(0, 8).map((h) => {
          const pct = accTotal > 0 ? ` (${((h.value / accTotal) * 100).toFixed(1)}%)` : '';
          return `${h.label}: ${fmtUsd(h.value)}${pct}`;
        });
        lines.push(`  - ${accName}: ${topParts.join('; ')}`);
      }
    }
  }

  return lines.join('\n').slice(0, maxChars);
}

export async function fetchMonarchContextForTask(params: {
  task: Pick<TaskView, 'title' | 'notes' | 'area' | 'checklist'>;
  stepLabel?: string;
  parentTask?: Pick<TaskView, 'title' | 'notes' | 'area'> | null;
  mode?: 'full' | 'compact';
  deps?: MonarchReaderDeps;
  timeoutMs?: number;
  nowIso?: string;
}): Promise<MonarchSnapshotResult | null> {
  const combinedText = [
    params.stepLabel ?? '',
    params.task.title,
    params.task.notes,
    params.parentTask?.title ?? '',
    params.parentTask?.notes ?? '',
  ].join('\n');

  if (!isFinancialContextRelevant(combinedText)) {
    return null;
  }

  const includeInvestments =
    params.mode !== 'compact' && isInvestmentContextRelevant(combinedText);
  const timeoutMs = params.timeoutMs ?? MONARCH_FETCH_TIMEOUT_MS;
  const asOfDate = (params.nowIso ?? new Date().toISOString()).slice(0, 10);

  try {
    const deps = params.deps ?? (await loadDefaultMonarchDeps());
    const work = (async (): Promise<MonarchSnapshotResult | null> => {
      const accRaw = await deps.callTool('GetAccounts', { intent: 'financial_planning' });
      const accParsed = parseMcpToolJson<{ accounts?: MonarchAccountItem[] }>(accRaw);
      const accounts = Array.isArray(accParsed?.accounts) ? accParsed.accounts : [];
      if (accounts.length === 0) return null;

      let investments: MonarchInvestmentItem[] = [];
      if (includeInvestments) {
        try {
          const invRaw = await deps.callTool('GetInvestments', { intent: 'investment_tracking' });
          const invParsed = parseMcpToolJson<{ investments?: MonarchInvestmentItem[] }>(invRaw);
          if (Array.isArray(invParsed?.investments)) {
            investments = invParsed.investments;
          }
        } catch {
          // Proceed with accounts even if investments call fails
        }
      }

      const summary = formatMonarchFinancialSnapshot({
        accounts,
        investments: investments.length > 0 ? investments : undefined,
        asOfDate,
        mode: params.mode ?? 'full',
      });
      return {
        summary,
        accountCount: accounts.length,
        includedInvestments: investments.length > 0,
        asOfDate,
      };
    })();

    return await Promise.race([
      work,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
  } catch {
    return null;
  }
}
