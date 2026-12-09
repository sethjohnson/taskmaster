import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fetchMonarchContextForTask, type MonarchReaderDeps } from './monarch.ts';
import { StoreError, type TaskStore } from '../db/store.ts';
import {
  getConfiguredWorkspaces,
  getOwnerActor,
  getWorkspaceRules,
  type WorkspaceMatchRule,
} from '../server/config.ts';
import type { TaskLink, TaskView } from '../shared/types.ts';
import {
  getActiveDecisionOption,
  isDecisionItem,
  resolveEffectiveTaskFields,
} from '../shared/decisions.ts';

export interface OpenAcpSessionItem {
  agentName: string;
  agentLabel: string;
  sessionId: string;
  title: string;
  cwd: string;
  project: string;
  updatedMs: number;
  existingThreadId: string | null;
}

export interface OpenAcpProfileItem {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  agent: string;
  pool: string;
  when: string;
  showInNewPicker: boolean;
  isDefault: boolean;
}

export interface EnrichedDiscordSession extends OpenAcpSessionItem {
  threadUrl: string | null;
  matchScore: number;
}

export interface WorkspaceOption {
  path: string;
  label: string;
}

export interface DiscordSessionDeps {
  callDaemon?: (payload: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>;
  guildId?: string | null;
  existsSync?: (p: string) => boolean;
  monarchReader?: MonarchReaderDeps;
}

const DEFAULT_SOCKET_PATH = path.join(
  os.homedir(),
  'openacp-workspace',
  '.openacp',
  'session-picker.sock',
);

const DEFAULT_SIGNALS_CONFIG_PATH = path.join(
  os.homedir(),
  '.config',
  'discord-signals',
  'config.json',
);

const DEFAULT_SETTINGS_PATH = path.join(
  os.homedir(),
  'openacp-workspace',
  '.openacp',
  'plugins',
  'data',
  '@openacp',
  'discord-adapter',
  'settings.json',
);

export function callSessionPickerSocket(
  payload: Record<string, unknown>,
  timeoutMs = 30000,
  socketPath = process.env.TASKMASTER_SESSION_PICKER_SOCK ?? DEFAULT_SOCKET_PATH,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let data = '';
    client.setTimeout(timeoutMs);
    client.on('connect', () => {
      client.write(JSON.stringify(payload) + '\n');
    });
    client.on('data', (chunk) => {
      data += chunk.toString('utf8');
    });
    client.on('end', () => {
      try {
        resolve(JSON.parse(data.trim()) as Record<string, unknown>);
      } catch {
        reject(new StoreError(`Invalid OpenACP daemon response`, 502, 'OPENACP_BAD_RESPONSE'));
      }
    });
    client.on('timeout', () => {
      client.destroy();
      reject(new StoreError('Timed out waiting for OpenACP Discord hub', 504, 'OPENACP_TIMEOUT'));
    });
    client.on('error', (err) => {
      reject(
        new StoreError(
          `OpenACP Discord hub unavailable (${err.message})`,
          503,
          'OPENACP_UNAVAILABLE',
        ),
      );
    });
  });
}

export function resolveDiscordGuildId(explicit?: string | null): string | null {
  if (explicit) return explicit;
  if (process.env.TASKMASTER_DISCORD_GUILD_ID) return process.env.TASKMASTER_DISCORD_GUILD_ID;

  for (const candidate of [DEFAULT_SIGNALS_CONFIG_PATH, DEFAULT_SETTINGS_PATH]) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
        guild_id?: string;
        guildId?: string;
      };
      const gid = parsed.guild_id || parsed.guildId;
      if (gid) return String(gid);
    } catch {
      // ignore unreadable config
    }
  }
  return null;
}

export function buildDiscordThreadUrl(guildId: string | null, threadId: string): string {
  if (!guildId) {
    return `https://discord.com/channels/@me/${threadId}`;
  }
  return `https://discord.com/channels/${guildId}/${threadId}`;
}

export function extractDiscordThreadId(url: string): string | null {
  const m = /discord\.com\/channels\/[^/]+\/(\d+)/i.exec(url);
  return m?.[1] ?? null;
}

export function listAvailableWorkspaces(
  existsSync: (p: string) => boolean = (p) => fs.existsSync(p),
): WorkspaceOption[] {
  const seen = new Set<string>();
  const out: WorkspaceOption[] = [];
  for (const w of getConfiguredWorkspaces()) {
    if (seen.has(w.path)) continue;
    try {
      if (existsSync(w.path)) {
        seen.add(w.path);
        out.push(w);
      }
    } catch {
      // ignore
    }
  }
  if (!seen.has(os.homedir())) {
    out.push({ path: os.homedir(), label: '~ (home)' });
  }
  return out;
}

export function suggestWorkspaceForTask(
  task: Pick<TaskView, 'area' | 'component' | 'external_ref' | 'title'>,
  existsSync: (p: string) => boolean = (p) => fs.existsSync(p),
  rules: WorkspaceMatchRule[] = getWorkspaceRules(),
): string {
  const home = os.homedir();
  const area = (task.area ?? '').toLowerCase();
  const comp = (task.component ?? '').toLowerCase();
  const ext = (task.external_ref ?? '').toLowerCase();
  const title = task.title.toLowerCase();

  let candidate = home;
  for (const rule of rules) {
    const matched =
      (rule.matchAreas?.some((a) => a.toLowerCase() === area) ?? false) ||
      (rule.matchComponents?.some((c) => c.toLowerCase() === comp) ?? false) ||
      (rule.matchExternalRefSubstrings?.some((s) => ext.includes(s.toLowerCase())) ?? false) ||
      (rule.matchTitleSubstrings?.some((s) => title.includes(s.toLowerCase())) ?? false);
    if (matched) {
      candidate = rule.path;
      break;
    }
  }

  try {
    if (existsSync(candidate)) return candidate;
  } catch {
    // fall back below
  }
  return home;
}

export function suggestProfileForTask(
  task: Pick<TaskView, 'area' | 'component' | 'source_kind'>,
  rules: WorkspaceMatchRule[] = getWorkspaceRules(),
): string {
  const area = (task.area ?? '').toLowerCase();
  const comp = (task.component ?? '').toLowerCase();
  for (const rule of rules) {
    if (!rule.profile) continue;
    const matched =
      (rule.matchAreas?.some((a) => a.toLowerCase() === area) ?? false) ||
      (rule.matchComponents?.some((c) => c.toLowerCase() === comp) ?? false);
    if (matched) return rule.profile;
  }
  if (area === 'move' || area === 'admin' || area === 'errands' || area === 'travel' || comp === 'move') {
    return 'logistics';
  }
  return 'code';
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'into',
  'your',
  'todo',
  'task',
  'after',
  'before',
]);

export function scoreSessionForTask(session: OpenAcpSessionItem, task: TaskView | null): number {
  let score = session.existingThreadId ? 15 : 0;
  if (!task) return score;

  const titleLower = session.title.toLowerCase();
  const projLower = session.project.toLowerCase();

  if (titleLower.includes(`#${task.num}`)) score += 80;
  if (task.external_ref && titleLower.includes(task.external_ref.toLowerCase())) score += 80;

  const area = (task.area ?? '').toLowerCase();
  const comp = (task.component ?? '').toLowerCase();
  if (area && (projLower === area || titleLower.includes(area))) score += 20;
  if (comp && (projLower === comp || titleLower.includes(comp))) score += 20;

  const keywords = task.title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  for (const kw of keywords) {
    if (titleLower.includes(kw)) score += 18;
  }

  return score;
}

export function buildTaskBrief(
  task: TaskView,
  extraPrompt?: string,
  parentTask?: TaskView | null,
  monarchSummary?: string | null,
): string {
  const effective = resolveEffectiveTaskFields(task);
  const lines: string[] = [];
  const headerRef = task.external_ref ? `${task.external_ref} (#${task.num})` : `Task #${task.num}`;
  lines.push(`**${headerRef}: ${effective.title}**`);

  const meta: string[] = [];
  if (parentTask) meta.push(`Sub-task of #${parentTask.num}: ${parentTask.title}`);
  if (task.area) meta.push(`Area: ${task.area}${task.component ? `/${task.component}` : ''}`);
  if (task.deadline_at) meta.push(`Due: ${task.deadline_at.slice(0, 10)}`);
  if (task.planned_for) meta.push(`Planned: ${task.planned_for.slice(0, 10)}`);
  if (meta.length > 0) lines.push(meta.join(' · '));

  if (task.notes.trim()) {
    lines.push('');
    lines.push(task.notes.trim().slice(0, 900));
  }

  if (parentTask) {
    const parentContext: string[] = [];
    if (parentTask.notes.trim()) {
      parentContext.push(parentTask.notes.trim().slice(0, 600));
    }
    const parentNonDiscordLinks = parentTask.links.filter(
      (l) => l.kind !== 'discord' && !l.url.includes('discord.com/channels/'),
    );
    if (parentNonDiscordLinks.length > 0) {
      parentContext.push(
        `Parent links: ${parentNonDiscordLinks.map((l) => `[${l.label || l.url}](${l.url})`).join(' · ')}`,
      );
    }
    if (parentContext.length > 0) {
      lines.push('');
      lines.push(`**Parent Context (#${parentTask.num} ${parentTask.title}):**`);
      lines.push(...parentContext);
    }
  }

  if (monarchSummary && monarchSummary.trim()) {
    lines.push('');
    lines.push('**Live Monarch Financial Context (read-only):**');
    lines.push(monarchSummary.trim());
  }

  if (effective.done_when) {
    lines.push('');
    lines.push(`**Done when:** ${effective.done_when}`);
  }

  if (task.checklist.length > 0) {
    lines.push('');
    lines.push('**Checklist:**');
    const byId = new Map(task.checklist.map((c) => [c.id, c]));
    for (const item of task.checklist.slice(0, 16)) {
      const linkSuffix =
        item.links && item.links.length > 0
          ? ` — ${item.links.map((l) => `[${l.label || l.url}](${l.url})`).join(' · ')}`
          : '';
      if (isDecisionItem(item)) {
        const active = getActiveDecisionOption(item);
        const opts = (item.options ?? [])
          .map((o) => (o.key === item.selected_option ? `[${o.label}]` : o.label))
          .join(' / ');
        lines.push(
          `- [${active ? 'x' : '?'}] **Decision:** ${item.label} (${opts})${active ? ` → ${active.label}` : ''}${linkSuffix}`,
        );
      } else if (item.when_decision_id) {
        const parent = byId.get(item.when_decision_id);
        const optLabel =
          item.when_option === '*'
            ? 'any branch'
            : parent?.options?.find((o) => o.key === item.when_option)?.label ?? item.when_option ?? '';
        const isActive =
          parent &&
          (item.when_option === '*'
            ? Boolean(parent.selected_option)
            : parent.selected_option === item.when_option);
        lines.push(
          `  - [${item.checked ? 'x' : ' '}] (${optLabel}${isActive ? '' : ', inactive'}) ${item.label}${linkSuffix}`,
        );
      } else {
        lines.push(`- [${item.checked ? 'x' : ' '}] ${item.label}${linkSuffix}`);
      }
    }
  }

  const nonDiscordLinks = task.links.filter(
    (l) => l.kind !== 'discord' && !l.url.includes('discord.com/channels/'),
  );
  if (nonDiscordLinks.length > 0) {
    lines.push('');
    lines.push('**Links:**');
    for (const l of nonDiscordLinks.slice(0, 6)) {
      lines.push(`- [${l.label || l.url}](${l.url})`);
    }
  }

  if (extraPrompt?.trim()) {
    lines.push('');
    lines.push('**Focus / Request:**');
    lines.push(extraPrompt.trim());
  }

  return lines.join('\n');
}

function upsertDiscordLink(links: TaskLink[], newLink: TaskLink): TaskLink[] {
  const filtered = links.filter((l) => l.url !== newLink.url);
  return [newLink, ...filtered];
}

export async function listDiscordSessions(
  store: TaskStore,
  options: { taskRef?: string; search?: string } = {},
  deps: DiscordSessionDeps = {},
): Promise<{
  ok: true;
  guildId: string | null;
  sessions: EnrichedDiscordSession[];
  profiles: OpenAcpProfileItem[];
  defaultProfile: string;
  workspaces: WorkspaceOption[];
  suggestedWorkspace: string;
  suggestedProfile: string;
}> {
  const callDaemon = deps.callDaemon ?? ((p, t) => callSessionPickerSocket(p, t));
  const existsSync = deps.existsSync ?? fs.existsSync;
  const guildId = resolveDiscordGuildId(deps.guildId);
  const task = options.taskRef ? store.getTask(options.taskRef) : null;

  const [listRes, profRes] = await Promise.all([
    callDaemon({ action: 'list', source: 'all', search: options.search ?? '', limit: 40 }, 15000),
    callDaemon({ action: 'profiles' }, 15000).catch(() => ({
      ok: true,
      defaultProfile: 'code',
      profiles: [],
    })),
  ]);

  if (!listRes.ok) {
    throw new StoreError(String(listRes.error ?? 'Failed listing OpenACP sessions'), 502, 'OPENACP_ERROR');
  }

  const rawSessions = Array.isArray(listRes.sessions)
    ? (listRes.sessions as OpenAcpSessionItem[])
    : [];

  const sessions: EnrichedDiscordSession[] = rawSessions
    .map((s) => ({
      ...s,
      threadUrl: s.existingThreadId ? buildDiscordThreadUrl(guildId, s.existingThreadId) : null,
      matchScore: scoreSessionForTask(s, task),
    }))
    .sort((a, b) => b.matchScore - a.matchScore || b.updatedMs - a.updatedMs);

  const rawProfiles = Array.isArray((profRes as Record<string, unknown>).profiles)
    ? ((profRes as Record<string, unknown>).profiles as OpenAcpProfileItem[])
    : [];
  const pickerProfiles = rawProfiles.filter((p) => p.showInNewPicker !== false);

  return {
    ok: true,
    guildId,
    sessions,
    profiles: pickerProfiles,
    defaultProfile: String((profRes as Record<string, unknown>).defaultProfile ?? 'code'),
    workspaces: listAvailableWorkspaces(existsSync),
    suggestedWorkspace: task ? suggestWorkspaceForTask(task, existsSync) : os.homedir(),
    suggestedProfile: task ? suggestProfileForTask(task) : 'code',
  };
}

export async function linkDiscordSessionToTask(
  store: TaskStore,
  taskRef: string,
  input: {
    session_id?: string;
    thread_id?: string;
    thread_url?: string;
    label?: string;
    actor?: string;
  },
  deps: DiscordSessionDeps = {},
): Promise<{ task: TaskView; threadId: string | null; threadUrl: string }> {
  const callDaemon = deps.callDaemon ?? ((p, t) => callSessionPickerSocket(p, t));
  const guildId = resolveDiscordGuildId(deps.guildId);
  const task = store.getTask(taskRef);

  let threadId: string | null = input.thread_id?.trim() || null;
  let threadUrl: string | null = input.thread_url?.trim() || null;

  if (!threadUrl && threadId) {
    threadUrl = buildDiscordThreadUrl(guildId, threadId);
  }

  if (!threadUrl && input.session_id?.trim()) {
    const res = await callDaemon({ action: 'resume', query: input.session_id.trim() }, 45000);
    if (!res.ok) {
      throw new StoreError(
        String(res.error ?? 'Failed opening session in Discord'),
        502,
        'OPENACP_ERROR',
      );
    }
    threadId = res.threadId ? String(res.threadId) : null;
    threadUrl = res.threadUrl
      ? String(res.threadUrl)
      : threadId
        ? buildDiscordThreadUrl(guildId, threadId)
        : null;
  }

  if (!threadUrl) {
    throw new StoreError('Provide session_id, thread_id, or thread_url', 400, 'VALIDATION_ERROR');
  }

  if (!threadId) {
    threadId = extractDiscordThreadId(threadUrl);
  }

  const label = input.label?.trim() || 'Open in Discord';
  const updatedLinks = upsertDiscordLink(task.links, {
    label,
    url: threadUrl,
    kind: 'discord',
  });

  const actor = input.actor ?? getOwnerActor();
  const updatedTask = store.updateTask(task.id, {
    links: updatedLinks,
    actor,
    reason: `Linked Discord thread ${threadId ?? threadUrl}`,
  });

  store.appendTaskLog(task.id, {
    actor,
    event: 'discord_linked',
    thread_id: threadId,
    thread_url: threadUrl,
    session_id: input.session_id ?? null,
  });

  return { task: updatedTask, threadId, threadUrl };
}

export async function startDiscordSessionForTask(
  store: TaskStore,
  taskRef: string,
  input: {
    title?: string;
    workspace?: string;
    profile?: string;
    prompt?: string;
    send_brief?: boolean;
    actor?: string;
  } = {},
  deps: DiscordSessionDeps = {},
): Promise<{
  task: TaskView;
  sessionId: string;
  threadId: string;
  threadUrl: string;
}> {
  const callDaemon = deps.callDaemon ?? ((p, t) => callSessionPickerSocket(p, t));
  const existsSync = deps.existsSync ?? fs.existsSync;
  const guildId = resolveDiscordGuildId(deps.guildId);
  const task = store.getTask(taskRef);

  const workspace = input.workspace?.trim() || suggestWorkspaceForTask(task, existsSync);
  const profile = input.profile?.trim() || suggestProfileForTask(task);
  const title = (input.title?.trim() || `#${task.num} ${task.title}`).slice(0, 92);
  const sendBrief = input.send_brief !== false;
  let parentTask: TaskView | null = null;
  if (task.parent_id) {
    try {
      parentTask = store.getTask(task.parent_id);
    } catch {
      parentTask = null;
    }
  }
  const monarchSnap = sendBrief
    ? await fetchMonarchContextForTask({
        task,
        parentTask,
        mode: 'compact',
        deps: deps.monarchReader,
      })
    : null;
  const brief = sendBrief
    ? buildTaskBrief(task, input.prompt, parentTask, monarchSnap?.summary ?? null)
    : (input.prompt?.trim() ?? '');

  const res = await callDaemon(
    {
      action: 'spawn',
      workspace,
      profile,
      title,
      brief,
    },
    60000,
  );

  if (!res.ok || !res.threadId) {
    throw new StoreError(
      String(res.error ?? 'Failed creating Discord thread'),
      502,
      'OPENACP_ERROR',
    );
  }

  const threadId = String(res.threadId);
  const threadUrl = res.threadUrl ? String(res.threadUrl) : buildDiscordThreadUrl(guildId, threadId);
  const sessionId = String(res.sessionId ?? '');

  const updatedLinks = upsertDiscordLink(task.links, {
    label: 'Open in Discord',
    url: threadUrl,
    kind: 'discord',
  });

  const actor = input.actor ?? getOwnerActor();
  const updatedTask = store.updateTask(task.id, {
    links: updatedLinks,
    actor,
    reason: `Started Discord conversation ${threadId}`,
  });

  store.appendTaskLog(task.id, {
    actor,
    event: 'discord_started',
    thread_id: threadId,
    thread_url: threadUrl,
    session_id: sessionId,
    profile,
    workspace,
  });

  return {
    task: updatedTask,
    sessionId,
    threadId,
    threadUrl,
  };
}

export function unlinkDiscordLinkFromTask(
  store: TaskStore,
  taskRef: string,
  url: string,
  actor = getOwnerActor(),
): TaskView {
  const task = store.getTask(taskRef);
  const updatedLinks = task.links.filter((l) => l.url !== url);
  return store.updateTask(task.id, {
    links: updatedLinks,
    actor,
    reason: 'Unlinked Discord thread',
  });
}

export async function resolveDiscordLinkForContext(
  context: {
    sessionId?: string | null;
    discordThreadId?: string | null;
    discordThreadUrl?: string | null;
  },
  deps: DiscordSessionDeps = {},
): Promise<TaskLink | null> {
  if (context.discordThreadUrl?.trim()) {
    return {
      label: 'Open in Discord',
      url: context.discordThreadUrl.trim(),
      kind: 'discord',
    };
  }

  const guildId = resolveDiscordGuildId(deps.guildId);
  if (context.discordThreadId?.trim()) {
    return {
      label: 'Open in Discord',
      url: buildDiscordThreadUrl(guildId, context.discordThreadId.trim()),
      kind: 'discord',
    };
  }

  const sid = context.sessionId?.trim();
  if (!sid) return null;

  try {
    const callDaemon = deps.callDaemon ?? ((p, t) => callSessionPickerSocket(p, t));
    const listRes = await callDaemon(
      { action: 'list', source: 'all', search: sid, limit: 10 },
      2000,
    );
    if (!listRes.ok || !Array.isArray(listRes.sessions)) return null;
    const match = (listRes.sessions as OpenAcpSessionItem[]).find(
      (s) => s.sessionId === sid || s.sessionId.startsWith(sid),
    );
    if (!match?.existingThreadId) return null;
    return {
      label: 'Open in Discord',
      url: buildDiscordThreadUrl(guildId, match.existingThreadId),
      kind: 'discord',
    };
  } catch {
    return null;
  }
}
