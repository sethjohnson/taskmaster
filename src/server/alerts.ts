import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { TaskStore } from '../db/store.ts';
import { toLocalDateKey } from '../shared/dates.ts';
import { TERMINAL_STATUSES, type TaskView } from '../shared/types.ts';

const execFileAsync = promisify(execFile);

export interface AlertPayload {
  kind:
    | 'waiting_on_human'
    | 'in_review'
    | 'lease_expired'
    | 'deadline_due'
    | 'auto_check_timed_out'
    | 'auto_check_confirmed';
  task: TaskView;
  title: string;
  message: string;
  priority: 'default' | 'high' | 'urgent';
  tags: string[];
  pingDiscord: boolean;
}

export interface AlertConfig {
  discordSignalBin?: string;
  discordThread?: string;
  ntfyUrl?: string;
  ntfyToken?: string;
  ntfyClickUrl?: string;
  taskmasterPublicUrl?: string;
  sendDiscord?: (thread: string, message: string, ping: boolean) => Promise<void>;
  sendNtfy?: (payload: AlertPayload) => Promise<void>;
}

export class AlertRouter {
  private config: AlertConfig;
  private delivered: AlertPayload[] = [];

  constructor(config: AlertConfig = {}) {
    this.config = config;
  }

  get history(): readonly AlertPayload[] {
    return this.delivered;
  }

  async notify(payload: AlertPayload): Promise<void> {
    this.delivered.push(payload);
    const tasks: Array<Promise<void>> = [];

    const rawClick = this.config.ntfyClickUrl ?? this.config.taskmasterPublicUrl;
    const clickUrl = rawClick
      ? rawClick.endsWith('/')
        ? rawClick
        : `${rawClick}/`
      : undefined;

    if (this.config.sendDiscord) {
      tasks.push(
        this.config.sendDiscord(
          this.config.discordThread ?? 'Taskmaster Alerts',
          `${payload.title}: ${payload.message}`,
          payload.pingDiscord,
        ),
      );
    } else if (this.config.discordSignalBin && fs.existsSync(this.config.discordSignalBin)) {
      const args = [this.config.discordThread ?? 'Taskmaster Alerts', `${payload.title}: ${payload.message}`];
      if (payload.pingDiscord) args.push('--ping');
      tasks.push(
        execFileAsync(this.config.discordSignalBin, args).then(() => undefined),
      );
    }

    if (this.config.sendNtfy) {
      tasks.push(this.config.sendNtfy(payload));
    } else if (this.config.ntfyUrl) {
      const headers: Record<string, string> = {
        Title: payload.title,
        Priority: payload.priority,
        Tags: payload.tags.join(','),
      };
      if (clickUrl) headers.Click = clickUrl;
      if (this.config.ntfyToken) headers.Authorization = `Bearer ${this.config.ntfyToken}`;
      tasks.push(
        fetch(this.config.ntfyUrl, {
          method: 'POST',
          headers,
          body: payload.message,
        }).then((res) => {
          if (!res.ok) throw new Error(`ntfy returned ${res.status}`);
        }),
      );
    }

    const results = await Promise.allSettled(tasks);
    for (const r of results) {
      if (r.status === 'rejected') {
        console.error('Alert delivery failed:', r.reason);
      }
    }
  }

  async onWaitingOnHuman(task: TaskView, reason: string): Promise<void> {
    await this.notify({
      kind: 'waiting_on_human',
      task,
      title: `Task #${task.num} waiting on you`,
      message: `${task.title} — ${reason}`,
      priority: 'high',
      tags: ['warning', 'hand'],
      pingDiscord: true,
    });
  }

  async onSubmittedForReview(task: TaskView, note?: string): Promise<void> {
    await this.notify({
      kind: 'in_review',
      task,
      title: `Task #${task.num} ready for review`,
      message: note ? `${task.title} (${note})` : task.title,
      priority: 'default',
      tags: ['clipboard'],
      pingDiscord: false,
    });
  }

  async onLeaseExpired(task: TaskView): Promise<void> {
    await this.notify({
      kind: 'lease_expired',
      task,
      title: `Task #${task.num} lease expired`,
      message: `${task.title} returned to ready`,
      priority: 'default',
      tags: ['hourglass'],
      pingDiscord: false,
    });
  }

  async onAutoCheckTimedOut(task: TaskView, stepLabel: string, timeoutHours: number): Promise<void> {
    await this.notify({
      kind: 'auto_check_timed_out',
      task,
      title: `Task #${task.num} reawakened (${timeoutHours}h timeout)`,
      message: `${task.title} — no confirmation arrived for "${stepLabel}". Added investigation step.`,
      priority: 'high',
      tags: ['warning', 'alarm_clock'],
      pingDiscord: true,
    });
  }

  async onAutoCheckConfirmed(task: TaskView, subject: string): Promise<void> {
    await this.notify({
      kind: 'auto_check_confirmed',
      task,
      title: `Task #${task.num} auto-confirmed done`,
      message: `${task.title} — matched Gmail "${subject}"`,
      priority: 'default',
      tags: ['white_check_mark', 'email'],
      pingDiscord: false,
    });
  }

  /** Emit at most one deadline alert per task per local calendar day. */
  async checkDueDeadlines(store: TaskStore, nowIso = new Date().toISOString()): Promise<number> {
    const todayKey = toLocalDateKey(nowIso);
    const openTasks = store.listTasks({ view: 'all', now: nowIso }).filter(
      (t) => !TERMINAL_STATUSES.has(t.status) && t.deadline_at,
    );

    let sentCount = 0;
    for (const task of openTasks) {
      const dueKey = task.deadline_at!.slice(0, 10);
      if (dueKey > todayKey) continue;

      const dedupKey = `deadline_alert:${task.id}:${todayKey}`;
      const existing = store.db
        .prepare('SELECT event_id FROM inbound_events WHERE event_id = ?')
        .get(dedupKey) as { event_id: string } | undefined;
      if (existing) continue;

      store.db
        .prepare(
          "INSERT INTO inbound_events (event_id, source, payload_json, status, received_at) VALUES (?, 'deadline_checker', ?, 'sent', ?)",
        )
        .run(dedupKey, JSON.stringify({ task_id: task.id, due_key: dueKey }), nowIso);

      await this.notify({
        kind: 'deadline_due',
        task,
        title: task.is_overdue ? `OVERDUE Task #${task.num}` : `Due today: Task #${task.num}`,
        message: `${task.title} (deadline ${dueKey})`,
        priority: task.is_overdue ? 'urgent' : 'high',
        tags: [task.is_overdue ? 'rotating_light' : 'calendar'],
        pingDiscord: true,
      });
      sentCount++;
    }
    return sentCount;
  }
}
