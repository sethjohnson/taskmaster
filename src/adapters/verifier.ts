import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { getGmailApiPath } from '../server/config.ts';
import { generateId, NotFoundError, StoreError, ValidationError, type TaskStore } from '../db/store.ts';
import type { AlertRouter } from '../server/alerts.ts';
import { getVisibleAutoCheckItems, isTaskSoftFinished } from '../shared/autoCheck.ts';
import { getVisibleChecklist } from '../shared/decisions.ts';
import {
  TERMINAL_STATUSES,
  type ChecklistAutoCheck,
  type TaskView,
  type VerificationRule,
} from '../shared/types.ts';

interface RawRuleRow {
  id: string;
  task_id: string;
  kind: string;
  matcher_json: string;
  action: string;
  secret_hash: string | null;
  enabled: number;
  created_at: string;
}

function mapRuleRow(row: RawRuleRow): VerificationRule {
  return {
    id: row.id,
    task_id: row.task_id,
    kind: row.kind as VerificationRule['kind'],
    matcher: JSON.parse(row.matcher_json) as Record<string, unknown>,
    action: row.action as VerificationRule['action'],
    has_secret: Boolean(row.secret_hash),
    enabled: Boolean(row.enabled),
    created_at: row.created_at,
  };
}

export function listVerificationRules(store: TaskStore, taskRef?: string): VerificationRule[] {
  if (taskRef) {
    const taskId = store.resolveTaskId(taskRef);
    const rows = store.db
      .prepare('SELECT * FROM verification_rules WHERE task_id = ? ORDER BY created_at DESC')
      .all(taskId) as unknown as RawRuleRow[];
    return rows.map(mapRuleRow);
  }
  const rows = store.db
    .prepare('SELECT * FROM verification_rules ORDER BY created_at DESC')
    .all() as unknown as RawRuleRow[];
  return rows.map(mapRuleRow);
}

export function createVerificationRule(
  store: TaskStore,
  input: {
    task_ref: string;
    kind: 'webhook' | 'gmail' | 'github';
    matcher: Record<string, unknown>;
    action?: 'close' | 'review' | 'unblock';
    secret?: string;
  },
): VerificationRule {
  const taskId = store.resolveTaskId(input.task_ref);
  const id = generateId('vr');
  const nowIso = new Date().toISOString();
  store.db
    .prepare(
      'INSERT INTO verification_rules (id, task_id, kind, matcher_json, action, secret_hash, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
    )
    .run(
      id,
      taskId,
      input.kind,
      JSON.stringify(input.matcher ?? {}),
      input.action ?? 'review',
      input.secret ?? null,
      nowIso,
    );
  const row = store.db
    .prepare('SELECT * FROM verification_rules WHERE id = ?')
    .get(id) as unknown as RawRuleRow;
  return mapRuleRow(row);
}

export function deleteVerificationRule(store: TaskStore, ruleId: string): { deleted: true } {
  const res = store.db.prepare('DELETE FROM verification_rules WHERE id = ?').run(ruleId);
  if (res.changes === 0) throw new NotFoundError(`Verification rule ${ruleId} not found`);
  return { deleted: true };
}

export function verifyHmacSignature(secret: string, rawBody: string, headerVal: string | undefined): boolean {
  if (!headerVal) return false;
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const expected = `sha256=${expectedHex}`;
  const provided = headerVal.startsWith('sha256=') ? headerVal : `sha256=${headerVal}`;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function applyVerificationAction(
  store: TaskStore,
  rule: VerificationRule,
  proof: Record<string, unknown>,
  alerts?: AlertRouter,
): Promise<TaskView> {
  const actor = `verifier:${rule.kind}`;
  if (rule.action === 'close') {
    const { task } = store.completeTask(rule.task_id, { status: 'done', actor, proof });
    return task;
  }
  if (rule.action === 'unblock') {
    const current = store.getTask(rule.task_id);
    if (TERMINAL_STATUSES.has(current.status)) return current;
    return store.updateTask(rule.task_id, {
      status: 'ready',
      actor,
      reason: `Unblocked by ${rule.kind} verification`,
    });
  }
  const task = store.submitForReview(rule.task_id, {
    actor,
    proof,
    note: `Matched ${rule.kind} verification rule`,
  });
  if (alerts) {
    await alerts.onSubmittedForReview(task, `Verified by ${rule.kind}`);
  }
  return task;
}

export async function handleWebhookIngress(
  store: TaskStore,
  ruleId: string,
  options: {
    rawBody: string;
    signatureHeader?: string;
    eventIdHeader?: string;
    authenticatedCaller?: boolean;
    alerts?: AlertRouter;
  },
): Promise<{ duplicate: boolean; matched: boolean; task?: TaskView }> {
  const row = store.db
    .prepare('SELECT * FROM verification_rules WHERE id = ?')
    .get(ruleId) as unknown as RawRuleRow | undefined;
  if (!row) throw new NotFoundError(`Verification rule ${ruleId} not found`);
  if (!row.enabled) throw new ValidationError('Verification rule is disabled');

  if (row.secret_hash) {
    if (!verifyHmacSignature(row.secret_hash, options.rawBody, options.signatureHeader)) {
      throw new StoreError('Invalid webhook HMAC signature', 401, 'INVALID_SIGNATURE');
    }
  } else if (!options.authenticatedCaller) {
    throw new StoreError('Authentication or rule HMAC secret required', 401, 'UNAUTHORIZED');
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = options.rawBody.trim() ? (JSON.parse(options.rawBody) as Record<string, unknown>) : {};
  } catch {
    payload = { raw: options.rawBody };
  }

  const eventId =
    options.eventIdHeader?.trim() ||
    (typeof payload.event_id === 'string' && payload.event_id) ||
    `wh:${ruleId}:${crypto.createHash('sha256').update(options.rawBody).digest('hex')}`;

  const existing = store.db
    .prepare('SELECT event_id FROM inbound_events WHERE event_id = ?')
    .get(eventId) as { event_id: string } | undefined;
  if (existing) {
    return { duplicate: true, matched: false };
  }

  const rule = mapRuleRow(row);
  const matcher = rule.matcher;
  let matched = true;
  if (typeof matcher.match_text === 'string' && matcher.match_text.length > 0) {
    matched = options.rawBody.includes(matcher.match_text);
  }
  if (matched && typeof matcher.event_type === 'string' && matcher.event_type.length > 0) {
    matched = payload.event_type === matcher.event_type;
  }

  store.db
    .prepare(
      'INSERT INTO inbound_events (event_id, source, payload_json, status, received_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(eventId, `webhook:${ruleId}`, JSON.stringify(payload), matched ? 'matched' : 'ignored', new Date().toISOString());

  if (!matched) {
    return { duplicate: false, matched: false };
  }

  const task = await applyVerificationAction(
    store,
    rule,
    { webhook_rule_id: ruleId, event_id: eventId, payload },
    options.alerts,
  );
  return { duplicate: false, matched: true, task };
}

export interface GmailMessageSummary {
  id: string;
  subject?: string;
  from?: string;
  snippet?: string;
  date?: string;
}

export type GmailSearchFn = (query: string, maxResults: number) => Promise<GmailMessageSummary[]>;

export async function defaultGmailSearch(query: string, maxResults: number): Promise<GmailMessageSummary[]> {
  const apiPath = getGmailApiPath();
  if (!apiPath || !fs.existsSync(apiPath)) {
    throw new Error(
      apiPath
        ? `Gmail API module not found at ${apiPath}`
        : 'TASKMASTER_GMAIL_API_PATH is not configured',
    );
  }
  const mod = (await import(pathToFileURL(apiPath).href)) as {
    searchMessages: (opts: { query: string; max_results: number }) => Promise<{
      messages?: GmailMessageSummary[];
    }>;
  };
  const res = await mod.searchMessages({ query, max_results: maxResults });
  return res.messages ?? [];
}

/**
 * Evaluate enabled Gmail verification rules AND active-branch checklist auto_check items
 * strictly via deterministic regex/substring matching.
 * Never routes untrusted email text into an LLM prompt.
 */
export async function runGmailVerification(
  store: TaskStore,
  options?: { search?: GmailSearchFn; alerts?: AlertRouter; taskRef?: string; nowIso?: string },
): Promise<{ checked_rules: number; checked_steps: number; matched: number }> {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const targetTaskId = options?.taskRef ? store.resolveTaskId(options.taskRef) : null;
  const rows = (
    targetTaskId
      ? store.db
          .prepare("SELECT * FROM verification_rules WHERE kind = 'gmail' AND enabled = 1 AND task_id = ?")
          .all(targetTaskId)
      : store.db
          .prepare("SELECT * FROM verification_rules WHERE kind = 'gmail' AND enabled = 1")
          .all()
  ) as unknown as RawRuleRow[];
  const search = options?.search ?? defaultGmailSearch;

  let matchedCount = 0;
  for (const row of rows) {
    const task = store.getTask(row.task_id, nowIso);
    if (TERMINAL_STATUSES.has(task.status)) continue;

    const rule = mapRuleRow(row);
    const query = typeof rule.matcher.query === 'string' ? rule.matcher.query : '';
    if (!query) continue;

    const messages = await search(query, 5);
    const subjectRegex =
      typeof rule.matcher.subject_regex === 'string' && rule.matcher.subject_regex
        ? new RegExp(rule.matcher.subject_regex, 'i')
        : null;
    const bodyRegex =
      typeof rule.matcher.body_regex === 'string' && rule.matcher.body_regex
        ? new RegExp(rule.matcher.body_regex, 'i')
        : null;

    for (const msg of messages) {
      const subject = msg.subject ?? '';
      const snippet = msg.snippet ?? '';
      if (subjectRegex && !subjectRegex.test(subject)) continue;
      if (bodyRegex && !bodyRegex.test(`${subject}\n${snippet}`)) continue;

      const eventId = `gmail:${rule.id}:${msg.id}`;
      const seen = store.db
        .prepare('SELECT event_id FROM inbound_events WHERE event_id = ?')
        .get(eventId) as { event_id: string } | undefined;
      if (seen) continue;

      store.db
        .prepare(
          'INSERT INTO inbound_events (event_id, source, payload_json, status, received_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          eventId,
          `gmail:${rule.id}`,
          JSON.stringify({ id: msg.id, subject, from: msg.from ?? null }),
          'matched',
          nowIso,
        );

      const gmailProofUrl = `https://mail.google.com/mail/#search/${encodeURIComponent(`subject:"${subject.slice(0, 60)}"`)}`;
      if (!task.links.some((l) => l.url === gmailProofUrl)) {
        store.updateTask(
          task.id,
          {
            links: [{ label: 'Proof Email', url: gmailProofUrl, kind: 'gmail' }, ...task.links],
            actor: 'verifier:gmail',
          },
          nowIso,
        );
      }

      await applyVerificationAction(
        store,
        rule,
        { gmail_msg_id: msg.id, subject, from: msg.from ?? null, gmail_url: gmailProofUrl },
        options?.alerts,
      );
      matchedCount++;
      break;
    }
  }

  // Evaluate active-branch checklist auto_check items (Gmail triggers)
  const candidateTasks = targetTaskId
    ? [store.getTask(targetTaskId, nowIso)]
    : store.listTasks({ view: 'all', now: nowIso });

  let checkedSteps = 0;
  for (const task of candidateTasks) {
    if (TERMINAL_STATUSES.has(task.status)) continue;
    const autoSteps = getVisibleAutoCheckItems(task.checklist).filter(
      (item) => !item.checked && item.auto_check?.kind === 'gmail',
    );
    if (autoSteps.length === 0) continue;

    const wasSoftFinished = isTaskSoftFinished(task);
    for (const item of autoSteps) {
      const ac = item.auto_check!;
      checkedSteps++;

      const afterIso = ac.armed_at || item.created_at;
      const afterMs = afterIso ? new Date(afterIso).getTime() : 0;
      const afterEpochSec = afterMs > 0 ? Math.max(0, Math.floor(afterMs / 1000) - 60) : 0;
      const effectiveQuery =
        afterEpochSec > 0 && !/\bafter:/i.test(ac.query)
          ? `${ac.query} after:${afterEpochSec}`
          : ac.query;

      const messages = await search(effectiveQuery, 5);
      const subjectRegex = ac.subject_regex ? new RegExp(ac.subject_regex, 'i') : null;
      const bodyRegex = ac.body_regex ? new RegExp(ac.body_regex, 'i') : null;

      for (const msg of messages) {
        if (msg.date && afterMs > 0) {
          const msgMs = new Date(msg.date).getTime();
          if (Number.isFinite(msgMs) && msgMs < afterMs - 60_000) continue;
        }
        const subject = msg.subject ?? '';
        const snippet = msg.snippet ?? '';
        if (subjectRegex && !subjectRegex.test(subject)) continue;
        if (bodyRegex && !bodyRegex.test(`${subject}\n${snippet}`)) continue;

        const eventId = `autochk:${item.id}:${msg.id}`;
        const seen = store.db
          .prepare('SELECT event_id FROM inbound_events WHERE event_id = ?')
          .get(eventId) as { event_id: string } | undefined;
        if (seen) continue;

        store.db
          .prepare(
            'INSERT INTO inbound_events (event_id, source, payload_json, status, received_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(
            eventId,
            `autochk:${item.id}`,
            JSON.stringify({ id: msg.id, subject, from: msg.from ?? null }),
            'matched',
            nowIso,
          );

        const gmailProofUrl = `https://mail.google.com/mail/#search/${encodeURIComponent(`subject:"${subject.slice(0, 60)}"`)}`;
        const proof = {
          gmail_msg_id: msg.id,
          subject,
          from: msg.from ?? null,
          gmail_url: gmailProofUrl,
        };
        const updatedAuto: ChecklistAutoCheck = {
          ...ac,
          armed_at: null,
          expires_at: null,
          timed_out_at: null,
          matched_at: nowIso,
          matched_proof: proof,
        };

        store.updateChecklistItem(
          item.id,
          {
            checked: true,
            auto_check: updatedAuto,
            actor: 'verifier:gmail',
          },
          nowIso,
        );

        const refreshed = store.getTask(task.id, nowIso);
        if (!refreshed.links.some((l) => l.url === gmailProofUrl)) {
          store.updateTask(
            task.id,
            {
              links: [{ label: 'Proof Email', url: gmailProofUrl, kind: 'gmail' }, ...refreshed.links],
              actor: 'verifier:gmail',
            },
            nowIso,
          );
        }

        const latestTask = store.getTask(task.id, nowIso);
        const allVisibleDone = getVisibleChecklist(latestTask.checklist).every((c) => c.checked);
        const shouldDirectClose =
          (wasSoftFinished && ac.on_match !== 'review') || (ac.on_match === 'close' && allVisibleDone);

        if (shouldDirectClose) {
          const { task: closedTask } = store.completeTask(
            task.id,
            {
              status: 'done',
              actor: 'verifier:gmail',
              proof: { auto_check_matched: true, item_id: item.id, ...proof },
              note: `Auto-confirmed via Gmail: ${subject}`,
            },
            nowIso,
          );
          if (options?.alerts) {
            await options.alerts.onAutoCheckConfirmed(closedTask, subject);
          }
        } else if (allVisibleDone) {
          const reviewed = store.submitForReview(
            task.id,
            {
              actor: 'verifier:gmail',
              proof: { auto_check_matched: true, item_id: item.id, ...proof },
              note: `Matched confirmation email: ${subject}`,
            },
            nowIso,
          );
          if (options?.alerts) {
            await options.alerts.onSubmittedForReview(reviewed, `Matched confirmation email: ${subject}`);
          }
        }

        matchedCount++;
        break;
      }
    }
  }

  return { checked_rules: rows.length, checked_steps: checkedSteps, matched: matchedCount };
}
