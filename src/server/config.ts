import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OwnerType } from '../shared/types.ts';

export interface GitHubRepoRule {
  fixedArea: string | null;
  labelToComponent: boolean;
  defaultOwner: OwnerType;
}

export interface WorkspaceConfigEntry {
  path: string;
  label: string;
}

export interface WorkspaceMatchRule {
  matchAreas?: string[];
  matchComponents?: string[];
  matchTitleSubstrings?: string[];
  matchExternalRefSubstrings?: string[];
  path: string;
  profile?: string;
}

export interface AreaConfigEntry {
  key: string;
  label: string;
  kind: 'life' | 'work';
  sort?: number;
}

export interface GmailIntakeUserConfig {
  excludedAreas?: string[];
  vendorDomainAliases?: Record<string, string[]>;
  extraStopwords?: string[];
  extraSkipDomains?: string[];
  extraSkipSubjectPatterns?: string[];
  travelHints?: Array<{
    subjectRegex: string;
    untilDate: string;
    hint: string;
  }>;
}

export interface TaskmasterConfig {
  ownerActor?: string;
  ownerName?: string;
  selfEmails?: string[];
  gmailApiPath?: string;
  monarchMcpPath?: string;
  discordSignalBin?: string;
  publicUrl?: string;
  githubRepos?: string[];
  githubRepoRules?: Record<string, GitHubRepoRule>;
  areas?: AreaConfigEntry[];
  workspaces?: WorkspaceConfigEntry[];
  workspaceRules?: WorkspaceMatchRule[];
  gmailIntake?: GmailIntakeUserConfig;
}

let cachedConfig: TaskmasterConfig | null = null;
let cachedConfigPath: string | null = null;

function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function resetTaskmasterConfigCache(): void {
  cachedConfig = null;
  cachedConfigPath = null;
}

export function getConfigFilePath(): string | null {
  const envPath = process.env.TASKMASTER_CONFIG_FILE;
  if (envPath !== undefined) {
    const trimmed = envPath.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') return null;
    return expandHome(trimmed);
  }
  return path.join(os.homedir(), '.config', 'taskmaster', 'config.json');
}

export function loadTaskmasterConfig(): TaskmasterConfig {
  const configPath = getConfigFilePath();
  if (cachedConfig && cachedConfigPath === configPath) {
    return cachedConfig;
  }
  cachedConfigPath = configPath;
  if (!configPath || !fs.existsSync(configPath)) {
    cachedConfig = {};
    return cachedConfig;
  }
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as TaskmasterConfig;
    cachedConfig = parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.error(`Failed to parse Taskmaster config at ${configPath}:`, err);
    cachedConfig = {};
  }
  return cachedConfig;
}

export function getOwnerActor(): string {
  const envVal = process.env.TASKMASTER_OWNER_ACTOR?.trim();
  if (envVal) return envVal;
  const cfgVal = loadTaskmasterConfig().ownerActor?.trim();
  if (cfgVal) return cfgVal;
  return 'human';
}

export function getOwnerName(): string {
  const envVal = process.env.TASKMASTER_OWNER_NAME?.trim();
  if (envVal) return envVal;
  const cfgVal = loadTaskmasterConfig().ownerName?.trim();
  if (cfgVal) return cfgVal;
  return 'the user';
}

export function getSelfEmails(): string[] {
  const envVal = process.env.TASKMASTER_SELF_EMAILS;
  if (envVal !== undefined) {
    return envVal
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  }
  const cfgVal = loadTaskmasterConfig().selfEmails;
  if (Array.isArray(cfgVal)) {
    return cfgVal.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  }
  return [];
}

export function getGmailApiPath(): string {
  const envVal = process.env.TASKMASTER_GMAIL_API_PATH?.trim();
  if (envVal) return expandHome(envVal);
  const cfgVal = loadTaskmasterConfig().gmailApiPath?.trim();
  if (cfgVal) return expandHome(cfgVal);
  return '';
}

export function getMonarchMcpPath(): string {
  const envVal = process.env.TASKMASTER_MONARCH_MCP_PATH?.trim();
  if (envVal) return expandHome(envVal);
  const cfgVal = loadTaskmasterConfig().monarchMcpPath?.trim();
  if (cfgVal) return expandHome(cfgVal);
  return '';
}

export function getDiscordSignalBin(): string | undefined {
  const envVal = process.env.TASKMASTER_DISCORD_SIGNAL_BIN?.trim();
  if (envVal) return expandHome(envVal);
  const cfgVal = loadTaskmasterConfig().discordSignalBin?.trim();
  if (cfgVal) return expandHome(cfgVal);
  return undefined;
}

export function getPublicUrl(): string | undefined {
  const envVal = process.env.TASKMASTER_PUBLIC_URL?.trim();
  if (envVal) return envVal;
  const cfgVal = loadTaskmasterConfig().publicUrl?.trim();
  if (cfgVal) return cfgVal;
  return undefined;
}

export function getGithubRepos(): string[] {
  const envVal = process.env.TASKMASTER_GITHUB_REPOS;
  if (envVal !== undefined) {
    return envVal
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const cfgVal = loadTaskmasterConfig().githubRepos;
  if (Array.isArray(cfgVal)) {
    return cfgVal.map((s) => String(s).trim()).filter(Boolean);
  }
  return [];
}

export function getGithubRepoRules(): Record<string, GitHubRepoRule> {
  const envVal = process.env.TASKMASTER_GITHUB_REPO_RULES?.trim();
  if (envVal) {
    try {
      const parsed = JSON.parse(envVal) as Record<string, GitHubRepoRule>;
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // ignore invalid JSON
    }
  }
  const cfgVal = loadTaskmasterConfig().githubRepoRules;
  if (cfgVal && typeof cfgVal === 'object') {
    return cfgVal;
  }
  return {};
}

export function getConfiguredAreas(): AreaConfigEntry[] {
  const cfgVal = loadTaskmasterConfig().areas;
  return Array.isArray(cfgVal) ? cfgVal : [];
}

export function getConfiguredWorkspaces(): WorkspaceConfigEntry[] {
  const envVal = process.env.TASKMASTER_WORKSPACES?.trim();
  if (envVal) {
    return envVal
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [rawPath, rawLabel] = entry.split('=');
        const expanded = expandHome((rawPath ?? '').trim());
        return {
          path: expanded,
          label: (rawLabel ?? path.basename(expanded)).trim() || expanded,
        };
      });
  }
  const cfgVal = loadTaskmasterConfig().workspaces;
  if (Array.isArray(cfgVal) && cfgVal.length > 0) {
    return cfgVal.map((w) => ({
      path: expandHome(w.path),
      label: w.label,
    }));
  }
  return [
    { path: process.cwd(), label: path.basename(process.cwd()) || 'workspace' },
    { path: os.homedir(), label: '~ (home)' },
  ];
}

export function getWorkspaceRules(): WorkspaceMatchRule[] {
  const cfgVal = loadTaskmasterConfig().workspaceRules;
  if (!Array.isArray(cfgVal)) return [];
  return cfgVal.map((r) => ({
    ...r,
    path: expandHome(r.path),
  }));
}

export function getGmailIntakeConfig(): GmailIntakeUserConfig {
  return loadTaskmasterConfig().gmailIntake ?? {};
}
