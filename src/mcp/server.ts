#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { TaskView } from '../shared/types.ts';

const BASE_URL = (process.env.TASKMASTER_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN_FILE =
  process.env.TASKMASTER_TOKEN_FILE ??
  path.join(os.homedir(), '.local', 'share', 'taskmaster', 'local.token');

function getToken(): string {
  if (process.env.TASKMASTER_TOKEN) return process.env.TASKMASTER_TOKEN;
  if (fs.existsSync(TOKEN_FILE)) return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  throw new Error(`No TASKMASTER_TOKEN set and token file missing at ${TOKEN_FILE}`);
}

async function tmApi<T>(method: string, route: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE_URL}${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${getToken()}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new Error(`Taskmaster API ${res.status}: ${String(data.error ?? text)}`);
  }
  return data as T;
}

const TOOLS = [
  {
    name: 'tm_list_ready',
    description:
      'List tasks from Taskmaster filtered by view (ready, today, inbox, waiting, review) and optional area, owner_type, or source_kind.',
    inputSchema: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: ['ready', 'today', 'inbox', 'waiting', 'review', 'all'],
        },
        area: { type: 'string' },
        owner_type: { type: 'string', enum: ['human', 'agent', 'shared'] },
        source_kind: { type: 'string', enum: ['local', 'github'] },
      },
    },
  },
  {
    name: 'tm_get_task',
    description:
      'Get full details, checklist items, dependencies, lease state, links, and event history for a Taskmaster task by #num or id.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Task number (e.g. "4") or ID (e.g. "tm_...")' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'tm_capture',
    description:
      'Create or quick-capture a task into Taskmaster (supports either NLP text or structured title/area/tripartite dates/checklist/done_when).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        text: { type: 'string', description: 'Quick NLP text like "Fix backup script #servers @today"' },
        area: { type: 'string' },
        owner_type: { type: 'string', enum: ['human', 'agent', 'shared'] },
        status: { type: 'string', enum: ['triage', 'ready', 'deferred'] },
        defer_at: { type: 'string' },
        planned_for: { type: 'string' },
        deadline_at: { type: 'string' },
        done_when: { type: 'string' },
        checklist: {
          type: 'array',
          description:
            'Flat step strings OR structured checklist items (including kind:"decision" with options[], conditional steps using when_decision_key + when_option, per-step links: [{ label, url, kind? }], and auto_check: { kind:"gmail", query, subject_regex?, body_regex?, timeout_hours?, followup_label?, followup_links? }).',
          items: {},
        },
        url: { type: 'string' },
        session_id: { type: 'string', description: 'Optional Antigravity/OpenACP session ID to auto-link its Discord thread (defaults to current session).' },
        discord_thread_id: { type: 'string', description: 'Optional Discord thread ID to attach.' },
        no_discord: { type: 'boolean', description: 'Set true to skip auto-linking the active Discord thread.' },
      },
    },
  },
  {
    name: 'tm_update_task',
    description:
      'Atomically update a Taskmaster task including title, notes, done_when, status, dates, links, and/or full checklist tree (supports decision items with options[] and conditional branch steps via when_decision_key + when_option).',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Task number (e.g. "188") or ID (e.g. "tm_...")' },
        title: { type: 'string' },
        notes: { type: 'string' },
        area: { type: 'string' },
        status: {
          type: 'string',
          enum: [
            'triage',
            'ready',
            'deferred',
            'claimed',
            'waiting_on_human',
            'waiting_on_agent',
            'in_review',
            'done',
            'wont_do',
          ],
        },
        owner_type: { type: 'string', enum: ['human', 'agent', 'shared'] },
        defer_at: { type: ['string', 'null'] },
        planned_for: { type: ['string', 'null'] },
        deadline_at: { type: ['string', 'null'] },
        done_when: { type: ['string', 'null'] },
        links: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              url: { type: 'string' },
              kind: { type: 'string' },
            },
            required: ['label', 'url'],
          },
        },
        checklist: {
          type: 'array',
          description:
            'Replaces the task checklist atomically. Accepts strings or objects ({ id?, key?, kind?, label, checked?, options?, selected_option?, when_decision_id?, when_decision_key?, when_option?, links?: [{ label, url, kind? }], auto_check?: { kind:"gmail", query, subject_regex?, body_regex?, timeout_hours?, followup_label?, followup_links? } }).',
          items: {},
        },
        reason: { type: 'string' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'tm_claim',
    description:
      'Atomically acquire a TTL lease on a task so competing agents cannot double-claim it.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        agent_id: { type: 'string' },
        session_id: { type: 'string' },
        workspace: { type: 'string' },
        branch: { type: 'string' },
        ttl_seconds: { type: 'number' },
      },
      required: ['ref', 'agent_id'],
    },
  },
  {
    name: 'tm_heartbeat',
    description: 'Renew an active claim lease TTL and optionally record a progress note.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        agent_id: { type: 'string' },
        ttl_seconds: { type: 'number' },
        note: { type: 'string' },
      },
      required: ['ref', 'agent_id'],
    },
  },
  {
    name: 'tm_handoff',
    description:
      'Transition a task to waiting_on_human (sends Discord/ntfy alert to the owner) or waiting_on_agent with an explicit reason.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        to: { type: 'string', enum: ['human', 'agent'] },
        reason: { type: 'string' },
        assignee: { type: 'string' },
      },
      required: ['ref', 'to', 'reason'],
    },
  },
  {
    name: 'tm_submit_review',
    description:
      'Submit a task to in_review with verifiable proof (commit_sha, test_exit_code, file_path, etc.) and alert the owner.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        proof: { type: 'object' },
        note: { type: 'string' },
      },
      required: ['ref', 'proof'],
    },
  },
  {
    name: 'tm_complete',
    description:
      'Close a task as done or wont_do. Tasks with done_when require verifiable proof when closed by an agent.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string' },
        status: { type: 'string', enum: ['done', 'wont_do'] },
        cascade_children: { type: 'string', enum: ['close', 'detach'] },
        actor: { type: 'string' },
        proof: { type: 'object' },
        note: { type: 'string' },
      },
      required: ['ref'],
    },
  },
  {
    name: 'tm_unpack_step',
    description:
      'Promote a checklist step into a linked child task (folded under parent by default), optionally drafting concrete sub-steps via Ollama.',
    inputSchema: {
      type: 'object',
      properties: {
        item_id: { type: 'string', description: 'Checklist item ID (chk_...)' },
        mode: { type: 'string', enum: ['empty', 'ollama'] },
        detail_level: { type: 'string', enum: ['light', 'standard', 'detailed'] },
        plan_today: { type: 'boolean' },
      },
      required: ['item_id'],
    },
  },
  {
    name: 'tm_fold_subtask',
    description:
      'Collapse an unpacked child task back into its parent checklist step, optionally appending its notes and remaining steps to parent notes.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'Child task ID or number' },
        preserve_notes: { type: 'boolean' },
      },
      required: ['ref'],
    },
  },
];

const server = new Server(
  { name: 'taskmaster', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: rawArgs } = request.params;
  const args = (rawArgs ?? {}) as Record<string, unknown>;

  try {
    let result: unknown;
    if (name === 'tm_list_ready') {
      const qs = new URLSearchParams({ view: String(args.view ?? 'ready') });
      if (args.area) qs.set('area', String(args.area));
      if (args.owner_type) qs.set('owner_type', String(args.owner_type));
      if (args.source_kind) qs.set('source_kind', String(args.source_kind));
      result = await tmApi<{ tasks: TaskView[] }>('GET', `/api/tasks?${qs.toString()}`);
    } else if (name === 'tm_get_task') {
      const ref = encodeURIComponent(String(args.ref));
      result = await tmApi('GET', `/api/tasks/${ref}`);
    } else if (name === 'tm_capture') {
      const autoSessionId =
        args.no_discord === true
          ? undefined
          : (args.session_id ?? process.env.ANTIGRAVITY_CONVERSATION_ID);
      if (args.text && !args.title) {
        result = await tmApi('POST', '/api/capture', {
          text: args.text,
          url: args.url,
          area: args.area,
          session_id: autoSessionId,
          discord_thread_id: args.discord_thread_id,
          no_discord: args.no_discord,
        });
      } else {
        result = await tmApi('POST', '/api/tasks', {
          title: args.title ?? args.text,
          area: args.area ?? 'inbox',
          owner_type: args.owner_type,
          status: args.status,
          defer_at: args.defer_at,
          planned_for: args.planned_for,
          deadline_at: args.deadline_at,
          done_when: args.done_when,
          checklist: args.checklist,
          links: args.url ? [{ label: 'Source', url: String(args.url), kind: 'url' }] : undefined,
          session_id: autoSessionId,
          discord_thread_id: args.discord_thread_id,
          no_discord: args.no_discord,
        });
      }
    } else if (name === 'tm_update_task') {
      const ref = encodeURIComponent(String(args.ref));
      const payload: Record<string, unknown> = {};
      for (const field of [
        'title',
        'notes',
        'area',
        'status',
        'owner_type',
        'defer_at',
        'planned_for',
        'deadline_at',
        'done_when',
        'links',
        'checklist',
        'reason',
      ]) {
        if (args[field] !== undefined) payload[field] = args[field];
      }
      result = await tmApi('PATCH', `/api/tasks/${ref}`, payload);
    } else if (name === 'tm_claim') {
      const ref = encodeURIComponent(String(args.ref));
      result = await tmApi('POST', `/api/tasks/${ref}/claim`, {
        agent_id: args.agent_id,
        session_id: args.session_id ?? process.env.ANTIGRAVITY_CONVERSATION_ID,
        workspace: args.workspace,
        branch: args.branch,
        ttl_seconds: args.ttl_seconds,
      });
    } else if (name === 'tm_heartbeat') {
      const ref = encodeURIComponent(String(args.ref));
      result = await tmApi('POST', `/api/tasks/${ref}/heartbeat`, {
        agent_id: args.agent_id,
        ttl_seconds: args.ttl_seconds,
        note: args.note,
      });
    } else if (name === 'tm_handoff') {
      const ref = encodeURIComponent(String(args.ref));
      result = await tmApi('POST', `/api/tasks/${ref}/handoff`, {
        to: args.to,
        reason: args.reason,
        assignee: args.assignee,
      });
    } else if (name === 'tm_submit_review') {
      const ref = encodeURIComponent(String(args.ref));
      result = await tmApi('POST', `/api/tasks/${ref}/review`, {
        proof: args.proof ?? {},
        note: args.note,
      });
    } else if (name === 'tm_complete') {
      const ref = encodeURIComponent(String(args.ref));
      result = await tmApi('POST', `/api/tasks/${ref}/complete`, {
        status: args.status ?? 'done',
        cascade_children: args.cascade_children,
        actor: args.actor ?? 'agent:mcp',
        proof: args.proof,
        note: args.note,
      });
    } else if (name === 'tm_unpack_step') {
      const itemId = encodeURIComponent(String(args.item_id));
      result = await tmApi('POST', `/api/checklists/${itemId}/unpack`, {
        mode: args.mode ?? 'empty',
        detail_level: args.detail_level ?? 'standard',
        plan_today: Boolean(args.plan_today),
        actor: 'agent:mcp',
      });
    } else if (name === 'tm_fold_subtask') {
      const ref = encodeURIComponent(String(args.ref));
      result = await tmApi('POST', `/api/tasks/${ref}/fold-back`, {
        preserve_notes: args.preserve_notes !== false,
        actor: 'agent:mcp',
      });
    } else {
      throw new Error(`Unknown tool: ${name}`);
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
