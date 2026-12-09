#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  runGmailIntake,
  type GmailIntakeRunSummary,
  type TaskmasterClientDeps,
} from '../adapters/gmail_intake.ts';
import type { CalendarEventRecord, CreateTaskInput, TaskView, UpdateTaskInput } from '../shared/types.ts';

const DEFAULT_DATA_DIR = path.join(os.homedir(), '.local', 'share', 'taskmaster');
const BASE_URL = (process.env.TASKMASTER_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const TOKEN_FILE = process.env.TASKMASTER_TOKEN_FILE ?? path.join(DEFAULT_DATA_DIR, 'local.token');

function resolveToken(): string {
  if (process.env.TASKMASTER_TOKEN) return process.env.TASKMASTER_TOKEN;
  if (fs.existsSync(TOKEN_FILE)) return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  throw new Error(`No TASKMASTER_TOKEN set and token file not found at ${TOKEN_FILE}`);
}

export function createHttpTaskmasterClient(baseUrl = BASE_URL): TaskmasterClientDeps {
  const token = resolveToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };

  return {
    listAllTasks: async () => {
      const res = await fetch(`${baseUrl}/api/tasks?view=all`, { headers });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { tasks?: TaskView[]; error?: string }) : {};
      if (!res.ok) throw new Error(`GET /api/tasks failed (${res.status}): ${data.error ?? text}`);
      return data.tasks ?? [];
    },
    createTask: async (input: CreateTaskInput & { no_discord?: boolean }) => {
      const res = await fetch(`${baseUrl}/api/tasks`, {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { task?: TaskView; error?: string }) : {};
      if (!res.ok || !data.task) {
        throw new Error(`POST /api/tasks failed (${res.status}): ${data.error ?? text}`);
      }
      return data.task;
    },
    updateTask: async (taskRef: string, patch: UpdateTaskInput) => {
      const res = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskRef)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(patch),
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { task?: TaskView; error?: string }) : {};
      if (!res.ok || !data.task) {
        throw new Error(`PATCH /api/tasks/${taskRef} failed (${res.status}): ${data.error ?? text}`);
      }
      return data.task;
    },
    submitTaskForReview: async (taskRef, input) => {
      const res = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(taskRef)}/review`, {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { task?: TaskView; error?: string }) : {};
      if (!res.ok || !data.task) {
        throw new Error(`POST /api/tasks/${taskRef}/review failed (${res.status}): ${data.error ?? text}`);
      }
      return data.task;
    },
    listCalendarEvents: async (opts) => {
      const params = new URLSearchParams();
      if (opts?.from) params.set('from', opts.from);
      if (opts?.to) params.set('to', opts.to);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await fetch(`${baseUrl}/api/calendar/events${qs}`, { headers });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { events?: CalendarEventRecord[]; error?: string }) : {};
      if (!res.ok) throw new Error(`GET /api/calendar/events failed (${res.status}): ${data.error ?? text}`);
      return data.events ?? [];
    },
    syncCalendar: async () => {
      const res = await fetch(`${baseUrl}/api/calendar/sync`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { synced?: number; removed?: number; error?: string }) : {};
      if (!res.ok) throw new Error(`POST /api/calendar/sync failed (${res.status}): ${data.error ?? text}`);
      return { synced: data.synced ?? 0, removed: data.removed ?? 0 };
    },
    attachToCalendarEvent: async (eventId, input) => {
      const res = await fetch(`${baseUrl}/api/calendar/events/${encodeURIComponent(eventId)}/attach`, {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { event?: CalendarEventRecord; error?: string }) : {};
      if (!res.ok || !data.event) {
        throw new Error(`POST /api/calendar/events/${eventId}/attach failed (${res.status}): ${data.error ?? text}`);
      }
      return data.event;
    },
  };
}

export async function runGmailIntakeCli(argv = process.argv.slice(2)): Promise<GmailIntakeRunSummary> {
  let mode: 'poll' | 'backfill' | 'seed' = 'poll';
  let lookbackDays: number | undefined;
  let maxMessages: number | undefined;
  let dryRun = false;
  let verbose = false;
  let notify = true;
  let jsonOut = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--verbose' || a === '-v') verbose = true;
    else if (a === '--no-notify') notify = false;
    else if (a === '--json') jsonOut = true;
    else if (a === '--seed') mode = 'seed';
    else if (a === '--backfill') {
      mode = 'backfill';
      const next = argv[i + 1];
      if (next && /^\d+d?$/i.test(next)) {
        lookbackDays = Number.parseInt(next, 10);
        i++;
      }
    } else if (a === '--days' && argv[i + 1]) {
      lookbackDays = Number.parseInt(argv[++i], 10);
    } else if (a === '--max' && argv[i + 1]) {
      maxMessages = Number.parseInt(argv[++i], 10);
    }
  }

  const summary = await runGmailIntake({
    mode,
    lookbackDays,
    maxMessages,
    dryRun,
    notify,
    taskmaster: createHttpTaskmasterClient(),
  });

  if (jsonOut) {
    console.log(JSON.stringify(verbose ? summary : { ...summary, evaluations: undefined }, null, 2));
    return summary;
  }

  console.log(
    `[gmail-intake] mode=${summary.mode} dryRun=${summary.dryRun} days=${summary.lookbackDays} msgs=${summary.fetchedMessages} threads=${summary.uniqueThreads} seen=${summary.alreadySeenThreads} detSkip=${summary.deterministicSkips} dupSkip=${summary.duplicateSkips} resSkip=${summary.resolvedSkips} llmEval=${summary.llmEvaluated} llmSkip=${summary.llmSkips} captured=${summary.capturedCount} calAttach=${summary.attachedToEventCount} tentativeDone=${summary.tentativeCompletedCount} urgent=${summary.urgentCount}`,
  );

  for (const att of summary.attachedToEvents) {
    console.log(
      `  @ [calendar] ${att.startAt.slice(0, 16)} ${att.eventSummary}${att.note ? ` (${att.note})` : ''}`,
    );
  }

  for (const tc of summary.tentativeCompleted) {
    console.log(`  ~ [tentative_done] #${tc.num} (${tc.area ?? 'inbox'}) ${tc.title} :: ${tc.note}`);
  }

  for (const c of summary.captured) {
    const numStr = c.num ? `#${c.num} ` : '';
    const dates = [
      c.planned_for ? `plan:${c.planned_for}` : null,
      c.defer_at ? `defer:${c.defer_at}` : null,
      c.deadline_at ? `due:${c.deadline_at}` : null,
    ]
      .filter(Boolean)
      .join(' ');
    console.log(
      `  + [${c.urgency}] ${numStr}(${c.area}) ${c.title}${dates ? ` (${dates})` : ''}`,
    );
  }

  if (verbose) {
    console.log('\n--- LLM Skipped Candidates ---');
    for (const ev of summary.evaluations.filter((e) => e.outcome === 'skipped_llm')) {
      console.log(
        `  - [${ev.reason}] ${(ev.date ?? '').slice(0, 10)} | ${ev.from} | ${ev.subject}`,
      );
    }
  }

  return summary;
}

const isDirectExecution = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return import.meta.url === `file://${entry}`;
  }
})();

if (isDirectExecution) {
  runGmailIntakeCli().catch((err) => {
    console.error('gmail-intake error:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
