#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskView } from '../shared/types.ts';

const DEFAULT_DATA_DIR = path.join(os.homedir(), '.local', 'share', 'taskmaster');
const BASE_URL = (process.env.TASKMASTER_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN_FILE = process.env.TASKMASTER_TOKEN_FILE ?? path.join(DEFAULT_DATA_DIR, 'local.token');

function resolveToken(): string {
  if (process.env.TASKMASTER_TOKEN) return process.env.TASKMASTER_TOKEN;
  if (fs.existsSync(TOKEN_FILE)) return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  throw new Error(`No TASKMASTER_TOKEN set and token file not found at ${TOKEN_FILE}`);
}

async function api<T>(method: string, route: string, body?: unknown): Promise<T> {
  const token = resolveToken();
  const res = await fetch(`${BASE_URL}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new Error(`${res.status} ${String(data.error ?? text)}`);
  }
  return data as T;
}

function parseFlags(argv: string[]): { flags: Record<string, string | string[] | boolean>; pos: string[] } {
  const flags: Record<string, string | string[] | boolean> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        const existing = flags[key];
        if (Array.isArray(existing)) {
          existing.push(next);
        } else if (typeof existing === 'string') {
          flags[key] = [existing, next];
        } else {
          flags[key] = next;
        }
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

function asString(v: string | string[] | boolean | undefined): string | undefined {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v[0];
  return undefined;
}

function asStringList(v: string | string[] | boolean | undefined): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v;
  return [];
}

function formatTaskLine(t: TaskView): string {
  const dates: string[] = [];
  if (t.defer_at) dates.push(`defer:${t.defer_at.slice(0, 10)}`);
  if (t.planned_for) dates.push(`plan:${t.planned_for}${t.day_slot === 'evening' ? '/eve' : ''}`);
  if (t.deadline_at) dates.push(`${t.is_overdue ? 'OVERDUE' : 'due'}:${t.deadline_at.slice(0, 10)}`);
  const chk =
    t.checklist.length > 0
      ? ` [${t.checklist.filter((c) => c.checked).length}/${t.checklist.length}]`
      : '';
  const assignee = t.assignee ? ` @${t.assignee}` : '';
  const areaTag = t.area ? (t.component ? `${t.area}/${t.component}` : t.area) : 'inbox';
  const dateStr = dates.length > 0 ? ` (${dates.join(' ')})` : '';
  return `#${t.num} [${t.status}] (${areaTag}) ${t.title}${chk}${assignee}${dateStr}`;
}

function printHelp(): void {
  console.log(`tm — Taskmaster CLI

Commands:
  tm add "<title>" [--area X] [--status triage|ready] [--defer ISO] [--plan YYYY-MM-DD] [--slot day|evening] [--deadline YYYY-MM-DD] [--rrule daily|weekly|every:2w] [--done-when "..."] [--check "step"] [--owner human|agent|shared]
  tm capture "<quick text>"
  tm list [--view inbox|today|ready|waiting|review|all|closed] [--area X] [--owner human|agent] [--json]
  tm ready [--area X] [--json]
  tm today [--json]
  tm inbox [--json]
  tm waiting [--json]
  tm show <id-or-num> [--json]
  tm edit <id-or-num> [--title "..."] [--area X] [--status S] [--defer ISO] [--plan DATE] [--deadline DATE]
  tm check <id-or-num> "<label>" | --toggle <chk_id>
  tm claim <id-or-num> --agent <name> [--ttl 1800] [--workspace path] [--branch name]
  tm heartbeat <id-or-num> --agent <name> [--ttl 1800] [--note "..."]
  tm handoff <id-or-num> --to human|agent --reason "..." [--assignee name]
  tm review <id-or-num> --proof '{"commit":"..."}' [--note "..."]
  tm done <id-or-num> [--proof '{"check":"ok"}'] [--actor name]
  tm wont-do <id-or-num> [--note "..."]
  tm sync [--since 0 | github]
  tm import <markdown-file> [--key slug] [--area X] [--include-done]
  tm verify gmail
  tm token create <label> [--actor name]`);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  const { flags, pos } = parseFlags(rest);
  const jsonOut = Boolean(flags.json);

  if (cmd === 'add') {
    const title = pos.join(' ');
    const noDiscord = Boolean(flags['no-discord']);
    const data = await api<{ task: TaskView }>('POST', '/api/tasks', {
      title,
      area: asString(flags.area) ?? 'inbox',
      status: asString(flags.status),
      owner_type: asString(flags.owner),
      assignee: asString(flags.assignee),
      defer_at: asString(flags.defer),
      planned_for: asString(flags.plan),
      day_slot: asString(flags.slot),
      deadline_at: asString(flags.deadline),
      rrule: asString(flags.rrule),
      done_when: asString(flags['done-when']),
      checklist: asStringList(flags.check),
      session_id: noDiscord ? undefined : (asString(flags.session) ?? process.env.ANTIGRAVITY_CONVERSATION_ID),
      discord_thread_id: asString(flags.thread),
      no_discord: noDiscord,
    });
    console.log(jsonOut ? JSON.stringify(data.task, null, 2) : `Created ${formatTaskLine(data.task)}`);
    return;
  }

  if (cmd === 'capture') {
    const text = pos.join(' ');
    const noDiscord = Boolean(flags['no-discord']);
    const data = await api<{ task: TaskView }>('POST', '/api/capture', {
      text,
      url: asString(flags.url),
      session_id: noDiscord ? undefined : (asString(flags.session) ?? process.env.ANTIGRAVITY_CONVERSATION_ID),
      discord_thread_id: asString(flags.thread),
      no_discord: noDiscord,
    });
    console.log(jsonOut ? JSON.stringify(data.task, null, 2) : `Captured ${formatTaskLine(data.task)}`);
    return;
  }

  if (cmd === 'list' || cmd === 'ready' || cmd === 'today' || cmd === 'inbox' || cmd === 'waiting') {
    const view = cmd === 'list' ? asString(flags.view) ?? 'all' : cmd;
    const qs = new URLSearchParams({ view });
    if (asString(flags.area)) qs.set('area', asString(flags.area)!);
    if (asString(flags.owner)) qs.set('owner_type', asString(flags.owner)!);
    if (asString(flags.status)) qs.set('status', asString(flags.status)!);
    const data = await api<{ tasks: TaskView[] }>('GET', `/api/tasks?${qs.toString()}`);
    if (jsonOut) {
      console.log(JSON.stringify(data.tasks, null, 2));
    } else if (data.tasks.length === 0) {
      console.log(`(no tasks in ${view})`);
    } else {
      for (const t of data.tasks) console.log(formatTaskLine(t));
    }
    return;
  }

  if (cmd === 'show') {
    const ref = pos[0];
    const data = await api<{ task: TaskView; events: unknown[] }>('GET', `/api/tasks/${encodeURIComponent(ref)}`);
    if (jsonOut) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log(formatTaskLine(data.task));
      if (data.task.done_when) console.log(`  done_when: ${data.task.done_when}`);
      for (const item of data.task.checklist) {
        console.log(`  [${item.checked ? 'x' : ' '}] ${item.label} (${item.id})`);
      }
    }
    return;
  }

  if (cmd === 'edit') {
    const ref = pos[0];
    const data = await api<{ task: TaskView }>('PATCH', `/api/tasks/${encodeURIComponent(ref)}`, {
      title: asString(flags.title),
      area: asString(flags.area),
      status: asString(flags.status),
      defer_at: asString(flags.defer),
      planned_for: asString(flags.plan),
      day_slot: asString(flags.slot),
      deadline_at: asString(flags.deadline),
      assignee: asString(flags.assignee),
    });
    console.log(jsonOut ? JSON.stringify(data.task, null, 2) : `Updated ${formatTaskLine(data.task)}`);
    return;
  }

  if (cmd === 'check') {
    const toggleId = asString(flags.toggle);
    if (toggleId) {
      const checked = !Boolean(flags.uncheck);
      const data = await api<{ item: { id: string; label: string; checked: boolean } }>(
        'PATCH',
        `/api/checklists/${encodeURIComponent(toggleId)}`,
        { checked },
      );
      console.log(jsonOut ? JSON.stringify(data.item, null, 2) : `[${data.item.checked ? 'x' : ' '}] ${data.item.label}`);
      return;
    }
    const ref = pos[0];
    const label = pos.slice(1).join(' ');
    const data = await api<{ item: { id: string; label: string } }>(
      'POST',
      `/api/tasks/${encodeURIComponent(ref)}/checklists`,
      { label },
    );
    console.log(jsonOut ? JSON.stringify(data.item, null, 2) : `Added checklist item ${data.item.id}: ${data.item.label}`);
    return;
  }

  if (cmd === 'claim') {
    const ref = pos[0];
    const data = await api<{ task: TaskView }>('POST', `/api/tasks/${encodeURIComponent(ref)}/claim`, {
      agent_id: asString(flags.agent) ?? 'agent',
      session_id: asString(flags.session),
      workspace: asString(flags.workspace),
      branch: asString(flags.branch),
      ttl_seconds: asString(flags.ttl) ? Number.parseInt(asString(flags.ttl)!, 10) : undefined,
    });
    console.log(jsonOut ? JSON.stringify(data.task, null, 2) : `Claimed ${formatTaskLine(data.task)}`);
    return;
  }

  if (cmd === 'heartbeat') {
    const ref = pos[0];
    const data = await api<{ task: TaskView }>('POST', `/api/tasks/${encodeURIComponent(ref)}/heartbeat`, {
      agent_id: asString(flags.agent) ?? 'agent',
      ttl_seconds: asString(flags.ttl) ? Number.parseInt(asString(flags.ttl)!, 10) : undefined,
      note: asString(flags.note),
    });
    console.log(jsonOut ? JSON.stringify(data.task, null, 2) : `Heartbeat ok for #${data.task.num}`);
    return;
  }

  if (cmd === 'handoff') {
    const ref = pos[0];
    const data = await api<{ task: TaskView }>('POST', `/api/tasks/${encodeURIComponent(ref)}/handoff`, {
      to: (asString(flags.to) as 'human' | 'agent') ?? 'human',
      assignee: asString(flags.assignee),
      reason: asString(flags.reason) ?? pos.slice(1).join(' '),
    });
    console.log(jsonOut ? JSON.stringify(data.task, null, 2) : `Handed off ${formatTaskLine(data.task)}`);
    return;
  }

  if (cmd === 'review') {
    const ref = pos[0];
    const proofRaw = asString(flags.proof);
    const proof = proofRaw ? (JSON.parse(proofRaw) as Record<string, unknown>) : {};
    const data = await api<{ task: TaskView }>('POST', `/api/tasks/${encodeURIComponent(ref)}/review`, {
      proof,
      note: asString(flags.note),
    });
    console.log(jsonOut ? JSON.stringify(data.task, null, 2) : `Submitted for review: ${formatTaskLine(data.task)}`);
    return;
  }

  if (cmd === 'done' || cmd === 'wont-do') {
    const ref = pos[0];
    const proofRaw = asString(flags.proof);
    const proof = proofRaw ? (JSON.parse(proofRaw) as Record<string, unknown>) : undefined;
    const data = await api<{ task: TaskView; next_occurrence: TaskView | null }>(
      'POST',
      `/api/tasks/${encodeURIComponent(ref)}/complete`,
      {
        status: cmd === 'done' ? 'done' : 'wont_do',
        actor: asString(flags.actor),
        proof,
        note: asString(flags.note),
      },
    );
    if (jsonOut) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log(`Closed ${formatTaskLine(data.task)}`);
      if (data.next_occurrence) {
        console.log(`Next occurrence: ${formatTaskLine(data.next_occurrence)}`);
      }
    }
    return;
  }

  if (cmd === 'sync') {
    if (pos[0] === 'github') {
      const repos = asStringList(flags.repo);
      const data = await api<unknown>('POST', '/api/sync/github', repos.length > 0 ? { repos } : {});
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    const since = asString(flags.since) ?? '0';
    const data = await api<unknown>('GET', `/api/sync?since_seq=${encodeURIComponent(since)}`);
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'import') {
    const filePath = pos[0];
    if (!filePath) throw new Error('Usage: tm import <markdown-file>');
    const absPath = path.resolve(filePath);
    const markdown = fs.readFileSync(absPath, 'utf8');
    const data = await api<unknown>('POST', '/api/import/markdown', {
      markdown,
      project_key: asString(flags.key),
      area: asString(flags.area),
      include_done: Boolean(flags['include-done']),
      source_file: absPath,
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'verify' && pos[0] === 'gmail') {
    const data = await api<unknown>('POST', '/api/verify/gmail', {});
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === 'token' && pos[0] === 'create') {
    const label = pos[1] ?? 'api-client';
    const data = await api<{ id: string; token: string }>('POST', '/api/tokens', {
      label,
      actor: asString(flags.actor),
    });
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  printHelp();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
