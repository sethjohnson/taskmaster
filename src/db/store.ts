import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { getOwnerActor } from '../server/config.ts';
import {
  computeNextOccurrenceDates,
  isChildTaskFolded,
  isTaskAvailable,
  isTaskForToday,
  isTaskOverdue,
  toLocalDateKey,
} from '../shared/dates.ts';
import {
  TERMINAL_STATUSES,
  type AgentLease,
  type AirportMealWindow,
  type AirportSpotPace,
  type AirportSpotRecord,
  type AreaKind,
  type AreaRecord,
  type CalendarEventDiscrepancy,
  type CalendarEventRecord,
  type ChecklistAutoCheck,
  type ChecklistItem,
  type ChecklistItemInput,
  type ChecklistItemKind,
  type ClaimTaskInput,
  type CompleteTaskInput,
  type CreateAirportSpotInput,
  type CreateFlightInput,
  type CreateTaskInput,
  type DecisionOption,
  type ExtPushQueueItem,
  type FlightDepartureOrigin,
  type FlightFastTrackProfile,
  type FlightPace,
  type FlightRecord,
  type FlightRouteType,
  type FlightTransportMode,
  type FlightWaveSummary,
  type FoldBackInput,
  type HandoffInput,
  type ListFilter,
  type SyncDelta,
  type SyncResponse,
  type TaskEvent,
  type TaskLink,
  type TaskRecord,
  type TaskStatus,
  type TaskView,
  type UnpackPlanDraft,
  type UnpackStepInput,
  type UpdateAirportSpotInput,
  type UpdateFlightInput,
  type UpdateTaskInput,
  type UpsertCalendarEventInput,
} from '../shared/types.ts';
import { normalizeDecisionOptions } from '../shared/decisions.ts';
import {
  DEFAULT_AUTO_CHECK_TIMEOUT_HOURS,
  getVisibleAutoCheckItems,
  isTaskSoftFinished,
  normalizeAutoCheck,
  resetAutoCheckForRecurrence,
} from '../shared/autoCheck.ts';
import { enrichStepLinks } from '../shared/stepLinks.ts';

export class StoreError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class NotFoundError extends StoreError {
  constructor(message: string) {
    super(message, 404, 'NOT_FOUND');
  }
}

export class ConflictError extends StoreError {
  details?: Record<string, unknown>;
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 409, 'CONFLICT');
    this.details = details;
  }
}

export class ValidationError extends StoreError {
  constructor(message: string) {
    super(message, 400, 'VALIDATION_ERROR');
  }
}

interface RawTaskRow {
  id: string;
  num: number;
  source_kind: string;
  external_ref: string | null;
  ext_updated_at: string | null;
  ext_snapshot_json: string | null;
  parent_id: string | null;
  title: string;
  notes: string;
  area: string;
  component: string | null;
  tags_json: string;
  is_list: number;
  status: string;
  owner_type: string;
  assignee: string | null;
  size: string | null;
  priority: number;
  defer_at: string | null;
  planned_for: string | null;
  day_slot: string | null;
  deadline_at: string | null;
  rrule: string | null;
  recurrence_mode: string | null;
  done_when: string | null;
  links_json: string;
  rev: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

function normalizeAreaValue(area: string | null | undefined): string {
  if (!area) return '';
  const clean = area.trim().toLowerCase();
  if (!clean || clean === 'inbox') return '';
  if (clean === 'shopping') return 'errands';
  return clean;
}

interface RawChecklistRow {
  id: string;
  task_id: string;
  label: string;
  checked: number;
  position: number;
  kind: string | null;
  options_json: string | null;
  selected_option: string | null;
  when_decision_id: string | null;
  when_option: string | null;
  links_json: string | null;
  auto_check_json: string | null;
  child_task_id: string | null;
  created_at: string;
  updated_at: string;
}

const VALID_LINK_KINDS = new Set<NonNullable<TaskLink['kind']>>([
  'url',
  'file',
  'discord',
  'gmail',
  'github',
  'commit',
  'mailto',
]);

function normalizeChecklistLinks(raw: unknown): TaskLink[] {
  if (!Array.isArray(raw)) return [];
  const out: TaskLink[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : url;
    const rawKind = typeof rec.kind === 'string' ? rec.kind.trim().toLowerCase() : '';
    const kind = VALID_LINK_KINDS.has(rawKind as NonNullable<TaskLink['kind']>)
      ? (rawKind as NonNullable<TaskLink['kind']>)
      : /^mailto:/i.test(url)
        ? 'mailto'
        : url.includes('mail.google.com')
          ? 'gmail'
          : undefined;
    out.push(kind ? { label, url, kind } : { label, url });
  }
  return out;
}

interface RawLeaseRow {
  task_id: string;
  agent_id: string;
  session_id: string | null;
  workspace: string | null;
  branch: string | null;
  acquired_at: string;
  heartbeat_at: string;
  expires_at: string;
}

export function generateId(prefix = 'tm'): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(5).toString('hex');
  return `${prefix}_${ts}${rand}`;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function mapTaskRow(row: RawTaskRow): TaskRecord {
  const areaNorm = normalizeAreaValue(row.area);
  return {
    id: row.id,
    num: Number(row.num),
    source_kind: row.source_kind as TaskRecord['source_kind'],
    external_ref: row.external_ref ?? null,
    ext_updated_at: row.ext_updated_at ?? null,
    ext_snapshot_json: row.ext_snapshot_json ?? null,
    parent_id: row.parent_id ?? null,
    title: row.title,
    notes: row.notes,
    area: areaNorm || null,
    component: row.component ?? null,
    tags: JSON.parse(row.tags_json) as string[],
    is_list: Boolean(row.is_list),
    status: row.status as TaskStatus,
    owner_type: row.owner_type as TaskRecord['owner_type'],
    assignee: row.assignee ?? null,
    size: (row.size as TaskRecord['size']) ?? null,
    priority: Number(row.priority),
    defer_at: row.defer_at ?? null,
    planned_for: row.planned_for ?? null,
    day_slot: (row.day_slot as TaskRecord['day_slot']) ?? null,
    deadline_at: row.deadline_at ?? null,
    rrule: row.rrule ?? null,
    recurrence_mode: (row.recurrence_mode as TaskRecord['recurrence_mode']) ?? null,
    done_when: row.done_when ?? null,
    links: JSON.parse(row.links_json) as TaskLink[],
    rev: Number(row.rev),
    created_at: row.created_at,
    updated_at: row.updated_at,
    closed_at: row.closed_at ?? null,
  };
}

function mapChecklistRow(row: RawChecklistRow): ChecklistItem {
  const kind: ChecklistItemKind = row.kind === 'decision' ? 'decision' : 'step';
  let options: DecisionOption[] | null = null;
  if (row.options_json) {
    try {
      options = normalizeDecisionOptions(JSON.parse(row.options_json));
    } catch {
      options = null;
    }
  }
  const item: ChecklistItem = {
    id: row.id,
    task_id: row.task_id,
    label: row.label,
    checked: Boolean(row.checked),
    position: Number(row.position),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (kind === 'decision') {
    item.kind = 'decision';
    item.options = options;
    item.selected_option = row.selected_option ?? null;
  } else {
    item.kind = 'step';
  }
  if (row.when_decision_id) {
    item.when_decision_id = row.when_decision_id;
    item.when_option = row.when_option ?? null;
  }
  if (row.links_json) {
    try {
      const parsedLinks = normalizeChecklistLinks(JSON.parse(row.links_json));
      if (parsedLinks.length > 0) {
        item.links = parsedLinks;
      }
    } catch {
      // ignore malformed links_json
    }
  }
  if (row.auto_check_json) {
    try {
      const parsedAuto = normalizeAutoCheck(JSON.parse(row.auto_check_json));
      if (parsedAuto) {
        item.auto_check = parsedAuto;
      }
    } catch {
      // ignore malformed auto_check_json
    }
  }
  if (row.child_task_id) {
    item.child_task_id = row.child_task_id;
  }
  return item;
}

function mapLeaseRow(row: RawLeaseRow): AgentLease {
  return {
    task_id: row.task_id,
    agent_id: row.agent_id,
    session_id: row.session_id ?? null,
    workspace: row.workspace ?? null,
    branch: row.branch ?? null,
    acquired_at: row.acquired_at,
    heartbeat_at: row.heartbeat_at,
    expires_at: row.expires_at,
  };
}

export class TaskStore {
  db: DatabaseSync;
  logsDir: string;
  onDeltas?: (deltas: SyncDelta[]) => void;

  constructor(db: DatabaseSync, options?: { logsDir?: string; onDeltas?: (deltas: SyncDelta[]) => void }) {
    this.db = db;
    this.logsDir = options?.logsDir ?? '/tmp/taskmaster-logs';
    this.onDeltas = options?.onDeltas;
  }

  private withTransaction<T>(fn: (pendingDeltas: SyncDelta[]) => T): T {
    const pendingDeltas: SyncDelta[] = [];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(pendingDeltas);
      this.db.exec('COMMIT');
      if (pendingDeltas.length > 0 && this.onDeltas) {
        this.onDeltas(pendingDeltas);
      }
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private allocateTaskNum(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'next_task_num'").get() as
      | { value: string }
      | undefined;
    const next = row ? Number.parseInt(row.value, 10) : 1;
    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('next_task_num', ?)")
      .run(String(next + 1));
    return next;
  }

  private recordDelta(
    pendingDeltas: SyncDelta[],
    entityType: SyncDelta['entity_type'],
    entityId: string,
    op: SyncDelta['op'],
    payload: Record<string, unknown>,
    nowIso: string,
  ): void {
    const res = this.db
      .prepare(
        'INSERT INTO sync_log (entity_type, entity_id, op, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(entityType, entityId, op, JSON.stringify(payload), nowIso);
    pendingDeltas.push({
      seq: Number(res.lastInsertRowid),
      entity_type: entityType,
      entity_id: entityId,
      op,
      payload,
      created_at: nowIso,
    });
  }

  private recordEvent(
    taskId: string,
    actor: string,
    eventType: string,
    payload: Record<string, unknown>,
    nowIso: string,
  ): void {
    this.db
      .prepare(
        'INSERT INTO task_events (task_id, actor, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(taskId, actor, eventType, JSON.stringify(payload), nowIso);
  }

  private checkIdempotency<T>(clientMutationId?: string): T | null {
    if (!clientMutationId) return null;
    const row = this.db
      .prepare('SELECT response_json FROM applied_mutations WHERE client_mutation_id = ?')
      .get(clientMutationId) as { response_json: string } | undefined;
    return row ? (JSON.parse(row.response_json) as T) : null;
  }

  private saveIdempotency(clientMutationId: string | undefined, response: unknown, nowIso: string): void {
    if (!clientMutationId) return;
    this.db
      .prepare(
        'INSERT OR REPLACE INTO applied_mutations (client_mutation_id, response_json, created_at) VALUES (?, ?, ?)',
      )
      .run(clientMutationId, JSON.stringify(response), nowIso);
  }

  resolveTaskId(ref: string): string {
    const trimmed = ref.trim();
    const numericMatch = /^#?(\d+)$/.exec(trimmed);
    if (numericMatch) {
      const num = Number.parseInt(numericMatch[1], 10);
      const row = this.db.prepare('SELECT id FROM tasks WHERE num = ?').get(num) as
        | { id: string }
        | undefined;
      if (!row) throw new NotFoundError(`Task #${num} not found`);
      return row.id;
    }
    const row = this.db.prepare('SELECT id FROM tasks WHERE id = ?').get(trimmed) as
      | { id: string }
      | undefined;
    if (!row) throw new NotFoundError(`Task ${trimmed} not found`);
    return row.id;
  }

  private hydrateTask(row: RawTaskRow, nowIso: string): TaskView {
    const base = mapTaskRow(row);
    const checklistRows = this.db
      .prepare('SELECT * FROM checklist_items WHERE task_id = ? ORDER BY position ASC, created_at ASC')
      .all(base.id) as unknown as RawChecklistRow[];
    const blockedByRows = this.db
      .prepare('SELECT blocked_by_id FROM dependencies WHERE task_id = ?')
      .all(base.id) as unknown as Array<{ blocked_by_id: string }>;
    const blockingRows = this.db
      .prepare('SELECT task_id FROM dependencies WHERE blocked_by_id = ?')
      .all(base.id) as unknown as Array<{ task_id: string }>;
    const leaseRow = this.db
      .prepare('SELECT * FROM agent_leases WHERE task_id = ?')
      .get(base.id) as RawLeaseRow | undefined;

    let reviewNote: string | null = null;
    let reviewPreviousStatus: TaskStatus | null = null;
    if (base.status === 'in_review') {
      const evRow = this.db
        .prepare(
          "SELECT payload_json FROM task_events WHERE task_id = ? AND event_type = 'submitted_for_review' ORDER BY id DESC LIMIT 1",
        )
        .get(base.id) as { payload_json: string } | undefined;
      if (evRow) {
        try {
          const parsed = JSON.parse(evRow.payload_json) as {
            note?: string | null;
            proof?: { previous_status?: TaskStatus };
          };
          reviewNote = typeof parsed.note === 'string' ? parsed.note : null;
          reviewPreviousStatus = parsed.proof?.previous_status ?? null;
        } catch {
          // ignore malformed event payload
        }
      }
    }

    return {
      ...base,
      checklist: checklistRows.map(mapChecklistRow),
      blocked_by: blockedByRows.map((r) => r.blocked_by_id),
      blocking: blockingRows.map((r) => r.task_id),
      lease: leaseRow ? mapLeaseRow(leaseRow) : null,
      is_overdue: isTaskOverdue(base, nowIso),
      is_available: isTaskAvailable(base.defer_at, nowIso),
      review_note: reviewNote,
      review_previous_status: reviewPreviousStatus,
    };
  }

  getTask(ref: string, nowIso = new Date().toISOString()): TaskView {
    const id = this.resolveTaskId(ref);
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as
      | RawTaskRow
      | undefined;
    if (!row) throw new NotFoundError(`Task ${ref} not found`);
    return this.hydrateTask(row, nowIso);
  }

  getTaskEvents(ref: string): TaskEvent[] {
    const id = this.resolveTaskId(ref);
    const rows = this.db
      .prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY id ASC')
      .all(id) as unknown as Array<{
      id: number;
      task_id: string;
      actor: string;
      event_type: string;
      payload_json: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      task_id: r.task_id,
      actor: r.actor,
      event_type: r.event_type,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      created_at: r.created_at,
    }));
  }

  private enqueueExtPushInternal(
    taskId: string,
    sourceKind: string,
    actor: string,
    op: ExtPushQueueItem['op'],
    payload: Record<string, unknown>,
    nowIso: string,
  ): void {
    if (sourceKind !== 'github' || actor === 'sync:github') return;
    this.db
      .prepare(
        'INSERT INTO ext_push_queue (task_id, op, payload_json, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, 0, ?, ?)',
      )
      .run(taskId, op, JSON.stringify(payload), nowIso, nowIso);
  }

  listAreas(includeArchived = false): AreaRecord[] {
    const sql = includeArchived
      ? 'SELECT * FROM areas ORDER BY sort ASC, key ASC'
      : 'SELECT * FROM areas WHERE archived = 0 ORDER BY sort ASC, key ASC';
    const rows = this.db.prepare(sql).all() as unknown as Array<{
      key: string;
      label: string;
      kind: string;
      color: string | null;
      sort: number;
      archived: number;
    }>;
    return rows.map((r) => ({
      key: r.key,
      label: r.label,
      kind: r.kind as AreaKind,
      color: r.color ?? null,
      sort: Number(r.sort),
      archived: Boolean(r.archived),
    }));
  }

  hasArea(key: string): boolean {
    const clean = normalizeAreaValue(key);
    if (!clean) return false;
    const row = this.db
      .prepare('SELECT key FROM areas WHERE key = ? AND archived = 0')
      .get(clean) as { key: string } | undefined;
    return Boolean(row);
  }

  upsertArea(input: {
    key: string;
    label: string;
    kind: AreaKind;
    color?: string | null;
    sort?: number;
    archived?: boolean;
  }): AreaRecord {
    const key = normalizeAreaValue(input.key);
    if (!key) throw new ValidationError('Area key is required');
    if (!input.label?.trim()) throw new ValidationError('Area label is required');
    this.db
      .prepare(
        `INSERT INTO areas (key, label, kind, color, sort, archived)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           label = excluded.label,
           kind = excluded.kind,
           color = excluded.color,
           sort = excluded.sort,
           archived = excluded.archived`,
      )
      .run(
        key,
        input.label.trim(),
        input.kind,
        input.color ?? null,
        input.sort ?? 50,
        input.archived ? 1 : 0,
      );
    return this.listAreas(true).find((a) => a.key === key)!;
  }

  listPendingExtPushTaskIds(): Set<string> {
    const rows = this.db
      .prepare('SELECT DISTINCT task_id FROM ext_push_queue')
      .all() as unknown as Array<{ task_id: string }>;
    return new Set(rows.map((r) => r.task_id));
  }

  getDueExtPushes(nowIso = new Date().toISOString()): ExtPushQueueItem[] {
    const rows = this.db
      .prepare('SELECT * FROM ext_push_queue WHERE next_attempt_at <= ? ORDER BY id ASC LIMIT 50')
      .all(nowIso) as unknown as Array<{
      id: number;
      task_id: string;
      op: string;
      payload_json: string;
      attempts: number;
      next_attempt_at: string;
      last_error: string | null;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: Number(r.id),
      task_id: r.task_id,
      op: r.op as ExtPushQueueItem['op'],
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
      attempts: Number(r.attempts),
      next_attempt_at: r.next_attempt_at,
      last_error: r.last_error ?? null,
      created_at: r.created_at,
    }));
  }

  markExtPushDone(queueId: number): void {
    this.db.prepare('DELETE FROM ext_push_queue WHERE id = ?').run(queueId);
  }

  markExtPushFailed(queueId: number, errorMsg: string, retryAtIso: string): void {
    this.db
      .prepare(
        'UPDATE ext_push_queue SET attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ?',
      )
      .run(errorMsg.slice(0, 400), retryAtIso, queueId);
  }

  getExtPushStatus(): { pending: number; failed: number; last_error: string | null } {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS pending, SUM(CASE WHEN attempts > 0 THEN 1 ELSE 0 END) AS failed FROM ext_push_queue',
      )
      .get() as { pending: number; failed: number | null };
    const errRow = this.db
      .prepare('SELECT last_error FROM ext_push_queue WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get() as { last_error: string } | undefined;
    return {
      pending: Number(row.pending ?? 0),
      failed: Number(row.failed ?? 0),
      last_error: errRow?.last_error ?? null,
    };
  }

  createTask(input: CreateTaskInput, nowIso = new Date().toISOString()): TaskView {
    if (!input.title || !input.title.trim()) {
      throw new ValidationError('Task title is required');
    }

    return this.withTransaction((pendingDeltas) => {
      const existing = this.checkIdempotency<TaskView>(input.client_mutation_id);
      if (existing) return existing;

      const id = input.id?.trim() || generateId('tm');
      const num = this.allocateTaskNum();
      const actor = input.actor ?? getOwnerActor();

      // Auto-select deferred if defer_at is in the future and no explicit status given
      let initialStatus: TaskStatus = input.status ?? 'triage';
      if (!input.status && input.defer_at && !isTaskAvailable(input.defer_at, nowIso)) {
        initialStatus = 'deferred';
      }

      const parentId = input.parent_id ? this.resolveTaskId(input.parent_id) : null;
      const normArea = normalizeAreaValue(input.area);
      const isList = Boolean(input.is_list || normArea === 'errands');
      const closedAt = TERMINAL_STATUSES.has(initialStatus) ? nowIso : null;

      this.db
        .prepare(
          `INSERT INTO tasks (
            id, num, source_kind, external_ref, ext_updated_at, ext_snapshot_json,
            parent_id, title, notes, area, component, tags_json, is_list,
            status, owner_type, assignee, size, priority,
            defer_at, planned_for, day_slot, deadline_at, rrule, recurrence_mode,
            done_when, links_json, rev, created_at, updated_at, closed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          id,
          num,
          input.source_kind ?? 'local',
          input.external_ref ?? null,
          input.ext_updated_at ?? null,
          input.ext_snapshot_json ?? null,
          parentId,
          input.title.trim(),
          input.notes ?? '',
          normArea,
          input.component ?? null,
          JSON.stringify(input.tags ?? []),
          isList ? 1 : 0,
          initialStatus,
          input.owner_type ?? 'human',
          input.assignee ?? null,
          input.size ?? null,
          input.priority ?? 0,
          input.defer_at ?? null,
          input.planned_for ?? null,
          input.day_slot ?? null,
          input.deadline_at ?? null,
          input.rrule ?? null,
          input.recurrence_mode ?? (input.rrule ? 'after_completion' : null),
          input.done_when ?? null,
          JSON.stringify(input.links ?? []),
          nowIso,
          nowIso,
          closedAt,
        );

      if (input.checklist && input.checklist.length > 0) {
        this.replaceChecklistInternal(id, input.checklist, nowIso);
      }

      if (input.blocked_by && input.blocked_by.length > 0) {
        for (const blockerRef of input.blocked_by) {
          const blockerId = this.resolveTaskId(blockerRef);
          this.insertDependencyInternal(id, blockerId, nowIso, pendingDeltas);
        }
      }

      this.recordEvent(id, actor, 'task_created', { status: initialStatus, area: normArea || null }, nowIso);
      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(input.client_mutation_id, view, nowIso);
      return view;
    });
  }

  updateTask(ref: string, patch: UpdateTaskInput, nowIso = new Date().toISOString()): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const existing = this.checkIdempotency<TaskView>(patch.client_mutation_id);
      if (existing) return existing;

      const id = this.resolveTaskId(ref);
      const currentRow = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as
        | RawTaskRow
        | undefined;
      if (!currentRow) throw new NotFoundError(`Task ${ref} not found`);

      const current = mapTaskRow(currentRow);
      const nextStatus = patch.status ?? current.status;
      const closedAt = TERMINAL_STATUSES.has(nextStatus)
        ? current.closed_at ?? nowIso
        : null;

      const nextParentId =
        patch.parent_id === undefined
          ? current.parent_id
          : patch.parent_id === null
            ? null
            : this.resolveTaskId(patch.parent_id);

      if (nextParentId === id) {
        throw new ValidationError('Task cannot be its own parent');
      }

      const nextArea =
        patch.area !== undefined ? normalizeAreaValue(patch.area) : normalizeAreaValue(current.area);
      const nextIsList =
        patch.is_list !== undefined ? patch.is_list : current.is_list || nextArea === 'errands';

      this.db
        .prepare(
          `UPDATE tasks SET
            title = ?, notes = ?, area = ?, component = ?, tags_json = ?, is_list = ?, status = ?,
            owner_type = ?, assignee = ?, size = ?, priority = ?, parent_id = ?,
            defer_at = ?, planned_for = ?, day_slot = ?, deadline_at = ?,
            rrule = ?, recurrence_mode = ?, done_when = ?, links_json = ?,
            ext_updated_at = ?, ext_snapshot_json = ?,
            rev = rev + 1, updated_at = ?, closed_at = ?
          WHERE id = ?`,
        )
        .run(
          patch.title !== undefined ? patch.title.trim() : current.title,
          patch.notes ?? current.notes,
          nextArea,
          patch.component !== undefined ? patch.component : current.component,
          JSON.stringify(patch.tags ?? current.tags),
          nextIsList ? 1 : 0,
          nextStatus,
          patch.owner_type ?? current.owner_type,
          patch.assignee !== undefined ? patch.assignee : current.assignee,
          patch.size !== undefined ? patch.size : current.size,
          patch.priority ?? current.priority,
          nextParentId,
          patch.defer_at !== undefined ? patch.defer_at : current.defer_at,
          patch.planned_for !== undefined ? patch.planned_for : current.planned_for,
          patch.day_slot !== undefined ? patch.day_slot : current.day_slot,
          patch.deadline_at !== undefined ? patch.deadline_at : current.deadline_at,
          patch.rrule !== undefined ? patch.rrule : current.rrule,
          patch.recurrence_mode !== undefined ? patch.recurrence_mode : current.recurrence_mode,
          patch.done_when !== undefined ? patch.done_when : current.done_when,
          JSON.stringify(patch.links ?? current.links),
          patch.ext_updated_at !== undefined ? patch.ext_updated_at : current.ext_updated_at,
          patch.ext_snapshot_json !== undefined
            ? patch.ext_snapshot_json
            : current.ext_snapshot_json,
          nowIso,
          closedAt,
          id,
        );

      if (patch.checklist !== undefined) {
        this.replaceChecklistInternal(id, patch.checklist, nowIso);
      }

      const actor = patch.actor ?? getOwnerActor();
      if (current.status !== nextStatus) {
        if (TERMINAL_STATUSES.has(current.status) && !TERMINAL_STATUSES.has(nextStatus)) {
          this.enqueueExtPushInternal(id, current.source_kind, actor, 'reopen', { status: nextStatus }, nowIso);
        } else if (TERMINAL_STATUSES.has(nextStatus)) {
          this.enqueueExtPushInternal(
            id,
            current.source_kind,
            actor,
            'close',
            { reason: nextStatus === 'wont_do' ? 'not_planned' : 'completed' },
            nowIso,
          );
        } else {
          this.enqueueExtPushInternal(id, current.source_kind, actor, 'sync_labels', { status: nextStatus }, nowIso);
        }
      }

      const changedFields: string[] = [];
      if (patch.title !== undefined && patch.title.trim() !== current.title) changedFields.push('title');
      if (patch.notes !== undefined && patch.notes !== current.notes) changedFields.push('notes');
      if (patch.done_when !== undefined && patch.done_when !== current.done_when) changedFields.push('done_when');
      if (patch.links !== undefined) changedFields.push('links');
      if (patch.checklist !== undefined) changedFields.push('checklist');
      if (patch.status !== undefined && nextStatus !== current.status) changedFields.push('status');
      if (patch.planned_for !== undefined && patch.planned_for !== current.planned_for) changedFields.push('planned_for');
      if (patch.defer_at !== undefined && patch.defer_at !== current.defer_at) changedFields.push('defer_at');
      if (patch.deadline_at !== undefined && patch.deadline_at !== current.deadline_at) changedFields.push('deadline_at');
      if (patch.area !== undefined && nextArea !== normalizeAreaValue(current.area)) changedFields.push('area');

      this.recordEvent(
        id,
        actor,
        'task_updated',
        {
          from_status: current.status,
          to_status: nextStatus,
          changed_fields: changedFields.length > 0 ? changedFields : undefined,
          reason: patch.reason ?? null,
        },
        nowIso,
      );

      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      if (current.status !== nextStatus || (patch.title !== undefined && patch.title.trim() !== current.title)) {
        this.syncLinkedParentChecklistInternal(
          id,
          nextStatus,
          patch.title !== undefined ? patch.title.trim() : undefined,
          pendingDeltas,
          nowIso,
        );
      }
      this.saveIdempotency(patch.client_mutation_id, view, nowIso);
      return view;
    });
  }

  deleteTask(ref: string, nowIso = new Date().toISOString()): { deleted: true; id: string } {
    return this.withTransaction((pendingDeltas) => {
      const id = this.resolveTaskId(ref);
      const linkedRow = this.db
        .prepare('SELECT id, task_id FROM checklist_items WHERE child_task_id = ?')
        .get(id) as { id: string; task_id: string } | undefined;
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
      this.recordDelta(pendingDeltas, 'task', id, 'delete', { id }, nowIso);
      if (linkedRow) {
        this.db
          .prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?')
          .run(nowIso, linkedRow.task_id);
        const parentTask = this.getTask(linkedRow.task_id, nowIso);
        this.recordDelta(
          pendingDeltas,
          'task',
          linkedRow.task_id,
          'upsert',
          parentTask as unknown as Record<string, unknown>,
          nowIso,
        );
      }
      return { deleted: true, id };
    });
  }

  listTasks(filter: ListFilter = {}): TaskView[] {
    const nowIso = filter.now ?? new Date().toISOString();
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filter.area) {
      clauses.push('area = ?');
      params.push(normalizeAreaValue(filter.area));
    }
    if (filter.component) {
      clauses.push('component = ?');
      params.push(filter.component);
    }
    if (filter.status) {
      clauses.push('status = ?');
      params.push(filter.status);
    }
    if (filter.owner_type) {
      clauses.push('owner_type = ?');
      params.push(filter.owner_type);
    }
    if (filter.source_kind) {
      clauses.push('source_kind = ?');
      params.push(filter.source_kind);
    }
    if (filter.assignee) {
      clauses.push('assignee = ?');
      params.push(filter.assignee);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM tasks ${whereSql} ORDER BY priority DESC, num ASC`)
      .all(...params) as unknown as RawTaskRow[];

    const hydrated = rows.map((row) => this.hydrateTask(row, nowIso));

    const view = filter.view ?? 'all';
    if (view === 'all') return hydrated;
    if (view === 'inbox') return hydrated.filter((t) => t.status === 'triage');
    if (view === 'errands') {
      return hydrated.filter(
        (t) => !TERMINAL_STATUSES.has(t.status) && (t.is_list || t.area === 'errands'),
      );
    }
    if (view === 'closed') return hydrated.filter((t) => TERMINAL_STATUSES.has(t.status));
    if (view === 'waiting') {
      return hydrated.filter(
        (t) =>
          t.status === 'waiting_on_human' ||
          t.status === 'waiting_on_agent' ||
          t.status === 'in_review' ||
          isTaskSoftFinished(t),
      );
    }
    if (view === 'review') return hydrated.filter((t) => t.status === 'in_review');

    // Open blocker check for ready/today views
    const openTaskIds = new Set(
      hydrated.filter((t) => !TERMINAL_STATUSES.has(t.status)).map((t) => t.id),
    );
    const hasOpenBlocker = (t: TaskView): boolean =>
      t.blocked_by.some((blockerId) => {
        if (openTaskIds.has(blockerId)) return true;
        const row = this.db.prepare('SELECT status FROM tasks WHERE id = ?').get(blockerId) as
          | { status: TaskStatus }
          | undefined;
        return row ? !TERMINAL_STATUSES.has(row.status) : false;
      });

    if (view === 'ready') {
      return hydrated.filter(
        (t) =>
          (t.status === 'ready' || t.status === 'deferred') &&
          t.is_available &&
          !hasOpenBlocker(t) &&
          !isChildTaskFolded(t, openTaskIds),
      );
    }

    if (view === 'today') {
      return hydrated.filter((t) => isTaskForToday(t, nowIso) && !hasOpenBlocker(t));
    }

    return hydrated;
  }

  private replaceChecklistInternal(
    taskId: string,
    items: Array<string | ChecklistItemInput>,
    nowIso: string,
  ): void {
    const existingRows = this.db
      .prepare('SELECT * FROM checklist_items WHERE task_id = ?')
      .all(taskId) as unknown as RawChecklistRow[];
    const existingById = new Map(existingRows.map((r) => [r.id, r]));
    const taskLinksRow = this.db
      .prepare('SELECT links_json FROM tasks WHERE id = ?')
      .get(taskId) as { links_json?: string } | undefined;
    let taskLinks: TaskLink[] = [];
    if (taskLinksRow?.links_json) {
      try {
        taskLinks = JSON.parse(taskLinksRow.links_json) as TaskLink[];
      } catch {
        taskLinks = [];
      }
    }

    interface PreparedItem {
      id: string;
      key: string | null;
      label: string;
      checked: number;
      position: number;
      kind: ChecklistItemKind;
      options: DecisionOption[] | null;
      selected_option: string | null;
      when_decision_id: string | null;
      when_decision_key: string | null;
      when_option: string | null;
      links: TaskLink[];
      auto_check: ChecklistAutoCheck | null;
      child_task_id: string | null;
      created_at: string;
    }

    const prepared: PreparedItem[] = [];
    const usedIds = new Set<string>();
    const keyToId = new Map<string, string>();

    items.forEach((raw, idx) => {
      const input: ChecklistItemInput =
        typeof raw === 'string' ? { label: raw } : raw;
      const label = (input.label ?? '').trim();
      if (!label) return;

      let itemId =
        input.id && input.id.trim() && !usedIds.has(input.id.trim())
          ? input.id.trim()
          : generateId('chk');
      while (usedIds.has(itemId)) {
        itemId = generateId('chk');
      }
      usedIds.add(itemId);

      const prior = existingById.get(itemId);
      const key = input.key?.trim() || null;
      if (key) keyToId.set(key, itemId);

      const kind: ChecklistItemKind = input.kind === 'decision' ? 'decision' : 'step';
      let options: DecisionOption[] | null = null;
      let selectedOption: string | null = null;
      let checked = input.checked !== undefined ? (input.checked ? 1 : 0) : prior ? prior.checked : 0;

      if (kind === 'decision') {
        options = normalizeDecisionOptions(input.options);
        if (!options || options.length === 0) {
          throw new ValidationError(`Decision checklist item "${label}" must define at least one option`);
        }
        const candidateSelected =
          input.selected_option !== undefined
            ? input.selected_option
            : prior?.selected_option ?? null;
        if (candidateSelected) {
          if (!options.some((o) => o.key === candidateSelected)) {
            throw new ValidationError(
              `Unknown selected_option "${candidateSelected}" on decision "${label}"`,
            );
          }
          selectedOption = candidateSelected;
          checked = 1;
        } else {
          selectedOption = null;
          checked = 0;
        }
      }

      let links: TaskLink[] = [];
      if (input.links !== undefined) {
        links = normalizeChecklistLinks(input.links);
      } else if (prior?.links_json) {
        try {
          links = normalizeChecklistLinks(JSON.parse(prior.links_json));
        } catch {
          links = [];
        }
      }
      if (kind === 'step' && input.links === undefined && links.length === 0) {
        links = normalizeChecklistLinks(enrichStepLinks(label, undefined, taskLinks));
      }

      let autoCheck: ChecklistAutoCheck | null = null;
      if (input.auto_check !== undefined) {
        autoCheck = input.auto_check ? normalizeAutoCheck(input.auto_check) : null;
      } else if (prior?.auto_check_json) {
        try {
          autoCheck = normalizeAutoCheck(JSON.parse(prior.auto_check_json));
        } catch {
          autoCheck = null;
        }
      }

      prepared.push({
        id: itemId,
        key,
        label,
        checked,
        position: input.position ?? idx,
        kind,
        options,
        selected_option: selectedOption,
        when_decision_id: input.when_decision_id?.trim() || null,
        when_decision_key: input.when_decision_key?.trim() || null,
        when_option: input.when_option?.trim() || null,
        links,
        auto_check: autoCheck,
        child_task_id:
          input.child_task_id !== undefined
            ? input.child_task_id?.trim() || null
            : prior?.child_task_id ?? null,
        created_at: prior?.created_at ?? nowIso,
      });
    });

    const preparedById = new Map(prepared.map((p) => [p.id, p]));
    for (const item of prepared) {
      if (item.when_decision_key) {
        const resolvedId = keyToId.get(item.when_decision_key);
        if (!resolvedId) {
          throw new ValidationError(
            `Checklist item "${item.label}" references unknown when_decision_key "${item.when_decision_key}"`,
          );
        }
        item.when_decision_id = resolvedId;
      }
      if (item.when_decision_id) {
        const parent = preparedById.get(item.when_decision_id);
        if (!parent || parent.kind !== 'decision') {
          throw new ValidationError(
            `Checklist item "${item.label}" references invalid parent decision "${item.when_decision_id}"`,
          );
        }
        if (item.when_decision_id === item.id) {
          throw new ValidationError(`Checklist item "${item.label}" cannot depend on itself`);
        }
        if (!item.when_option) {
          throw new ValidationError(
            `Conditional checklist item "${item.label}" must specify when_option`,
          );
        }
        if (
          item.when_option !== '*' &&
          !parent.options?.some((o) => o.key === item.when_option)
        ) {
          throw new ValidationError(
            `Checklist item "${item.label}" references unknown option "${item.when_option}" on decision "${parent.label}"`,
          );
        }
      } else {
        item.when_option = null;
      }
    }

    // Topological sort so parent decision rows are inserted before dependent child rows
    const ordered: PreparedItem[] = [];
    const inserted = new Set<string>();
    const remaining = new Map(prepared.map((p) => [p.id, p]));
    while (remaining.size > 0) {
      let progressed = false;
      for (const [itemId, item] of remaining) {
        if (!item.when_decision_id || inserted.has(item.when_decision_id)) {
          ordered.push(item);
          inserted.add(itemId);
          remaining.delete(itemId);
          progressed = true;
        }
      }
      if (!progressed) {
        throw new ValidationError('Circular dependency detected among conditional checklist items');
      }
    }

    this.db.prepare('DELETE FROM checklist_items WHERE task_id = ?').run(taskId);
    const insertStmt = this.db.prepare(
      `INSERT INTO checklist_items (
        id, task_id, label, checked, position,
        kind, options_json, selected_option, when_decision_id, when_option, links_json, auto_check_json, child_task_id,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of ordered) {
      insertStmt.run(
        item.id,
        taskId,
        item.label,
        item.checked,
        item.position,
        item.kind,
        item.options ? JSON.stringify(item.options) : null,
        item.selected_option,
        item.when_decision_id,
        item.when_option,
        JSON.stringify(item.links),
        item.auto_check ? JSON.stringify(item.auto_check) : null,
        item.child_task_id,
        item.created_at,
        nowIso,
      );
    }
  }

  addChecklistItem(
    taskRef: string,
    label: string,
    options?: {
      position?: number;
      kind?: ChecklistItemKind;
      options?: DecisionOption[] | null;
      selected_option?: string | null;
      when_decision_id?: string | null;
      when_option?: string | null;
      links?: TaskLink[];
      auto_check?: ChecklistAutoCheck | null;
      client_mutation_id?: string;
    },
    nowIso = new Date().toISOString(),
  ): ChecklistItem {
    if (!label.trim()) throw new ValidationError('Checklist label cannot be empty');
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<ChecklistItem>(options?.client_mutation_id);
      if (cached) return cached;

      const taskId = this.resolveTaskId(taskRef);
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM checklist_items WHERE task_id = ?')
        .get(taskId) as { max_pos: number };
      const pos = options?.position ?? Number(maxRow.max_pos) + 1;
      const itemId = generateId('chk');

      const kind: ChecklistItemKind = options?.kind === 'decision' ? 'decision' : 'step';
      let normOptions: DecisionOption[] | null = null;
      let selectedOption: string | null = null;
      let checked = 0;

      if (kind === 'decision') {
        normOptions = normalizeDecisionOptions(options?.options);
        if (!normOptions || normOptions.length === 0) {
          throw new ValidationError('Decision checklist item must define at least one option');
        }
        if (options?.selected_option) {
          if (!normOptions.some((o) => o.key === options.selected_option)) {
            throw new ValidationError(`Unknown selected_option "${options.selected_option}"`);
          }
          selectedOption = options.selected_option;
          checked = 1;
        }
      }

      const whenDecisionId = options?.when_decision_id?.trim() || null;
      let whenOption: string | null = null;
      if (whenDecisionId) {
        const parent = this.db
          .prepare('SELECT * FROM checklist_items WHERE id = ? AND task_id = ?')
          .get(whenDecisionId, taskId) as unknown as RawChecklistRow | undefined;
        if (!parent || parent.kind !== 'decision') {
          throw new ValidationError(`Parent decision ${whenDecisionId} not found on task`);
        }
        whenOption = options?.when_option?.trim() || null;
        if (!whenOption) {
          throw new ValidationError('Conditional checklist item must specify when_option');
        }
        const parentOpts = parent.options_json
          ? normalizeDecisionOptions(JSON.parse(parent.options_json))
          : null;
        if (whenOption !== '*' && !parentOpts?.some((o) => o.key === whenOption)) {
          throw new ValidationError(`Unknown when_option "${whenOption}" on parent decision`);
        }
      }

      let links = normalizeChecklistLinks(options?.links);
      if (kind === 'step' && options?.links === undefined && links.length === 0) {
        const tlRow = this.db
          .prepare('SELECT links_json FROM tasks WHERE id = ?')
          .get(taskId) as { links_json?: string } | undefined;
        let taskLinks: TaskLink[] = [];
        if (tlRow?.links_json) {
          try {
            taskLinks = JSON.parse(tlRow.links_json) as TaskLink[];
          } catch {
            taskLinks = [];
          }
        }
        links = normalizeChecklistLinks(enrichStepLinks(label.trim(), undefined, taskLinks));
      }
      const autoCheck = options?.auto_check ? normalizeAutoCheck(options.auto_check) : null;

      this.db
        .prepare(
          `INSERT INTO checklist_items (
            id, task_id, label, checked, position,
            kind, options_json, selected_option, when_decision_id, when_option, links_json, auto_check_json,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          itemId,
          taskId,
          label.trim(),
          checked,
          pos,
          kind,
          normOptions ? JSON.stringify(normOptions) : null,
          selectedOption,
          whenDecisionId,
          whenOption,
          JSON.stringify(links),
          autoCheck ? JSON.stringify(autoCheck) : null,
          nowIso,
          nowIso,
        );
      this.db.prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?').run(nowIso, taskId);

      const item = mapChecklistRow(
        this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as unknown as RawChecklistRow,
      );
      const task = this.getTask(taskId, nowIso);
      this.recordDelta(pendingDeltas, 'checklist', itemId, 'upsert', item as unknown as Record<string, unknown>, nowIso);
      this.recordDelta(pendingDeltas, 'task', taskId, 'upsert', task as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(options?.client_mutation_id, item, nowIso);
      return item;
    });
  }

  updateChecklistItem(
    itemId: string,
    patch: {
      label?: string;
      checked?: boolean;
      position?: number;
      kind?: ChecklistItemKind;
      options?: DecisionOption[] | null;
      selected_option?: string | null;
      when_decision_id?: string | null;
      when_option?: string | null;
      links?: TaskLink[];
      auto_check?: ChecklistAutoCheck | null;
      actor?: string;
      client_mutation_id?: string;
    },
    nowIso = new Date().toISOString(),
  ): ChecklistItem {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<ChecklistItem>(patch.client_mutation_id);
      if (cached) return cached;

      const row = this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as unknown as
        | RawChecklistRow
        | undefined;
      if (!row) throw new NotFoundError(`Checklist item ${itemId} not found`);

      const nextLabel = patch.label !== undefined ? patch.label.trim() : row.label;
      if (!nextLabel) throw new ValidationError('Checklist label cannot be empty');

      const nextKind: ChecklistItemKind =
        patch.kind !== undefined
          ? patch.kind === 'decision'
            ? 'decision'
            : 'step'
          : row.kind === 'decision'
            ? 'decision'
            : 'step';

      const currentOptions = row.options_json
        ? normalizeDecisionOptions(JSON.parse(row.options_json))
        : null;
      let nextOptions =
        patch.options !== undefined ? normalizeDecisionOptions(patch.options) : currentOptions;
      let nextSelectedOption = row.selected_option ?? null;
      let nextChecked = patch.checked !== undefined ? (patch.checked ? 1 : 0) : row.checked;

      if (nextKind === 'decision') {
        if (!nextOptions || nextOptions.length === 0) {
          throw new ValidationError('Decision checklist item must define at least one option');
        }
        if (patch.selected_option !== undefined) {
          if (patch.selected_option === null || patch.selected_option === '') {
            nextSelectedOption = null;
            nextChecked = 0;
          } else {
            if (!nextOptions.some((o) => o.key === patch.selected_option)) {
              throw new ValidationError(`Unknown selected_option "${patch.selected_option}"`);
            }
            nextSelectedOption = patch.selected_option;
            nextChecked = 1;
          }
        } else if (patch.checked === false) {
          nextSelectedOption = null;
          nextChecked = 0;
        } else if (nextSelectedOption && !nextOptions.some((o) => o.key === nextSelectedOption)) {
          nextSelectedOption = null;
          nextChecked = 0;
        }
      } else {
        nextOptions = null;
        nextSelectedOption = null;
      }

      const nextWhenDecisionId =
        patch.when_decision_id !== undefined
          ? patch.when_decision_id?.trim() || null
          : row.when_decision_id ?? null;
      let nextWhenOption =
        patch.when_option !== undefined ? patch.when_option?.trim() || null : row.when_option ?? null;
      if (!nextWhenDecisionId) {
        nextWhenOption = null;
      } else if (!nextWhenOption) {
        throw new ValidationError('Conditional checklist item must specify when_option');
      }

      const nextLinksJson =
        patch.links !== undefined
          ? JSON.stringify(normalizeChecklistLinks(patch.links))
          : row.links_json ?? '[]';

      let nextAutoCheck: ChecklistAutoCheck | null = null;
      if (patch.auto_check !== undefined) {
        nextAutoCheck = patch.auto_check ? normalizeAutoCheck(patch.auto_check) : null;
      } else if (row.auto_check_json) {
        try {
          nextAutoCheck = normalizeAutoCheck(JSON.parse(row.auto_check_json));
        } catch {
          nextAutoCheck = null;
        }
        // If human manually checks an armed auto-check step, disarm it
        if (nextAutoCheck && patch.checked === true) {
          nextAutoCheck = {
            ...nextAutoCheck,
            armed_at: null,
            expires_at: null,
          };
        }
      }

      this.db
        .prepare(
          `UPDATE checklist_items SET
            label = ?, checked = ?, position = ?,
            kind = ?, options_json = ?, selected_option = ?,
            when_decision_id = ?, when_option = ?, links_json = ?, auto_check_json = ?, updated_at = ?
          WHERE id = ?`,
        )
        .run(
          nextLabel,
          nextChecked,
          patch.position ?? row.position,
          nextKind,
          nextOptions ? JSON.stringify(nextOptions) : null,
          nextSelectedOption,
          nextWhenDecisionId,
          nextWhenOption,
          nextLinksJson,
          nextAutoCheck ? JSON.stringify(nextAutoCheck) : null,
          nowIso,
          itemId,
        );
      this.db
        .prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?')
        .run(nowIso, row.task_id);

      if (nextKind === 'decision' && (row.selected_option ?? null) !== nextSelectedOption) {
        this.recordEvent(
          row.task_id,
          patch.actor ?? getOwnerActor(),
          'decision_changed',
          {
            item_id: itemId,
            label: nextLabel,
            from: row.selected_option ?? null,
            to: nextSelectedOption,
          },
          nowIso,
        );
      }

      const item = mapChecklistRow(
        this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as unknown as RawChecklistRow,
      );
      const task = this.getTask(row.task_id, nowIso);
      this.recordDelta(pendingDeltas, 'checklist', itemId, 'upsert', item as unknown as Record<string, unknown>, nowIso);
      this.recordDelta(pendingDeltas, 'task', row.task_id, 'upsert', task as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(patch.client_mutation_id, item, nowIso);
      return item;
    });
  }

  deleteChecklistItem(itemId: string, nowIso = new Date().toISOString()): { deleted: true; id: string } {
    return this.withTransaction((pendingDeltas) => {
      const row = this.db.prepare('SELECT task_id FROM checklist_items WHERE id = ?').get(itemId) as
        | { task_id: string }
        | undefined;
      if (!row) throw new NotFoundError(`Checklist item ${itemId} not found`);

      this.db.prepare('DELETE FROM checklist_items WHERE id = ?').run(itemId);
      this.db
        .prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?')
        .run(nowIso, row.task_id);
      const task = this.getTask(row.task_id, nowIso);
      this.recordDelta(pendingDeltas, 'checklist', itemId, 'delete', { id: itemId, task_id: row.task_id }, nowIso);
      this.recordDelta(pendingDeltas, 'task', row.task_id, 'upsert', task as unknown as Record<string, unknown>, nowIso);
      return { deleted: true, id: itemId };
    });
  }

  getChecklistItem(itemId: string): ChecklistItem {
    const row = this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as unknown as
      | RawChecklistRow
      | undefined;
    if (!row) throw new NotFoundError(`Checklist item ${itemId} not found`);
    return mapChecklistRow(row);
  }

  private syncLinkedParentChecklistInternal(
    childId: string,
    childStatus: TaskStatus,
    childTitle: string | undefined,
    pendingDeltas: SyncDelta[],
    nowIso: string,
  ): void {
    const row = this.db
      .prepare('SELECT * FROM checklist_items WHERE child_task_id = ?')
      .get(childId) as unknown as RawChecklistRow | undefined;
    if (!row) return;
    const wantChecked = TERMINAL_STATUSES.has(childStatus) ? 1 : 0;
    const wantLabel = childTitle && childTitle.trim() ? childTitle.trim() : row.label;
    if (row.checked === wantChecked && row.label === wantLabel) return;

    this.db
      .prepare('UPDATE checklist_items SET checked = ?, label = ?, updated_at = ? WHERE id = ?')
      .run(wantChecked, wantLabel, nowIso, row.id);
    this.db
      .prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?')
      .run(nowIso, row.task_id);

    const updatedItem = mapChecklistRow(
      this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(row.id) as unknown as RawChecklistRow,
    );
    const parentView = this.getTask(row.task_id, nowIso);
    this.recordDelta(
      pendingDeltas,
      'checklist',
      row.id,
      'upsert',
      updatedItem as unknown as Record<string, unknown>,
      nowIso,
    );
    this.recordDelta(
      pendingDeltas,
      'task',
      row.task_id,
      'upsert',
      parentView as unknown as Record<string, unknown>,
      nowIso,
    );
  }

  unpackChecklistItem(
    itemId: string,
    input: UnpackStepInput = {},
    draft?: UnpackPlanDraft | null,
    nowIso = new Date().toISOString(),
  ): { parent: TaskView; child: TaskView } {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<{ parent: TaskView; child: TaskView }>(
        input.client_mutation_id,
      );
      if (cached) return cached;

      const row = this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as unknown as
        | RawChecklistRow
        | undefined;
      if (!row) throw new NotFoundError(`Checklist item ${itemId} not found`);

      if (row.kind === 'decision') {
        throw new ValidationError('Decision checklist items cannot be unpacked into sub-tasks');
      }
      if (row.child_task_id) {
        throw new ConflictError(`Checklist item ${itemId} is already unpacked into a sub-task`, {
          child_task_id: row.child_task_id,
        });
      }

      const parentRow = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(row.task_id) as unknown as
        | RawTaskRow
        | undefined;
      if (!parentRow) throw new NotFoundError(`Parent task ${row.task_id} not found`);
      const parent = mapTaskRow(parentRow);
      if (parent.parent_id) {
        throw new ValidationError('Nested unpacking beyond 1 level is not supported');
      }

      const stepItem = mapChecklistRow(row);
      const actor = input.actor ?? getOwnerActor();
      const childId = generateId('tm');
      const childNum = this.allocateTaskNum();
      const isAlreadyChecked = Boolean(row.checked);
      const childStatus: TaskStatus = isAlreadyChecked ? 'done' : 'ready';
      const plannedFor = !isAlreadyChecked && input.plan_today ? toLocalDateKey(nowIso) : null;

      // Inherit step links + draft-selected parent links + parent Gmail source link
      const mergedLinks: TaskLink[] = [];
      const seenUrls = new Set<string>();
      const pushLink = (link: TaskLink) => {
        const url = link.url.trim();
        if (!url || seenUrls.has(url)) return;
        seenUrls.add(url);
        mergedLinks.push(link);
      };
      for (const l of stepItem.links ?? []) pushLink(l);
      for (const l of draft?.links ?? []) pushLink(l);
      for (const l of parent.links) {
        if (l.kind === 'gmail' || l.url.includes('mail.google.com')) {
          pushLink(l);
        }
      }

      const childNotes = draft?.guidance?.trim() ?? '';
      const childDoneWhen = draft?.done_when?.trim() || null;

      this.db
        .prepare(
          `INSERT INTO tasks (
            id, num, source_kind, external_ref, parent_id, title, notes, area, component,
            tags_json, is_list, status, owner_type, assignee, size, priority,
            defer_at, planned_for, day_slot, deadline_at, rrule, recurrence_mode,
            done_when, links_json, rev, created_at, updated_at, closed_at
          ) VALUES (?, ?, 'local', NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, ?, NULL, ?, NULL, NULL, NULL, NULL, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          childId,
          childNum,
          parent.id,
          row.label.trim(),
          childNotes,
          normalizeAreaValue(parent.area),
          parent.component,
          JSON.stringify(parent.tags),
          childStatus,
          parent.owner_type,
          parent.assignee,
          parent.priority,
          plannedFor,
          childDoneWhen,
          JSON.stringify(mergedLinks),
          nowIso,
          nowIso,
          isAlreadyChecked ? nowIso : null,
        );

      if (draft?.checklist && draft.checklist.length > 0) {
        this.replaceChecklistInternal(childId, draft.checklist, nowIso);
      }

      this.db
        .prepare('UPDATE checklist_items SET child_task_id = ?, updated_at = ? WHERE id = ?')
        .run(childId, nowIso, itemId);
      this.db
        .prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?')
        .run(nowIso, parent.id);

      this.recordEvent(
        parent.id,
        actor,
        'step_unpacked',
        {
          item_id: itemId,
          child_task_id: childId,
          child_num: childNum,
          mode: draft ? 'ollama' : input.mode ?? 'empty',
          detail_level: draft?.detail_level ?? null,
        },
        nowIso,
      );
      this.recordEvent(
        childId,
        actor,
        'unpacked_from_step',
        {
          parent_task_id: parent.id,
          parent_num: parent.num,
          item_id: itemId,
          detail_level: draft?.detail_level ?? null,
          model: draft?.model ?? null,
          used_gmail_context: Boolean(draft?.used_gmail_context),
          used_monarch_context: Boolean(draft?.used_monarch_context),
        },
        nowIso,
      );

      const updatedItem = mapChecklistRow(
        this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as unknown as RawChecklistRow,
      );
      const childView = this.getTask(childId, nowIso);
      const parentView = this.getTask(parent.id, nowIso);

      this.recordDelta(pendingDeltas, 'checklist', itemId, 'upsert', updatedItem as unknown as Record<string, unknown>, nowIso);
      this.recordDelta(pendingDeltas, 'task', childId, 'upsert', childView as unknown as Record<string, unknown>, nowIso);
      this.recordDelta(pendingDeltas, 'task', parent.id, 'upsert', parentView as unknown as Record<string, unknown>, nowIso);

      const result = { parent: parentView, child: childView };
      this.saveIdempotency(input.client_mutation_id, result, nowIso);
      return result;
    });
  }

  applyPlanDraftToTask(
    taskRef: string,
    draft: UnpackPlanDraft,
    options?: { replace_checklist?: boolean; actor?: string },
    nowIso = new Date().toISOString(),
  ): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const id = this.resolveTaskId(taskRef);
      const current = this.getTask(id, nowIso);
      const actor = options?.actor ?? getOwnerActor();

      const mergedLinks: TaskLink[] = [...current.links];
      const seenUrls = new Set(mergedLinks.map((l) => l.url.trim()));
      for (const l of draft.links) {
        const url = l.url.trim();
        if (!url || seenUrls.has(url)) continue;
        seenUrls.add(url);
        mergedLinks.push(l);
      }

      const nextNotes = draft.guidance.trim() || current.notes;
      const nextDoneWhen = draft.done_when?.trim() || current.done_when;

      this.db
        .prepare(
          'UPDATE tasks SET notes = ?, done_when = ?, links_json = ?, rev = rev + 1, updated_at = ? WHERE id = ?',
        )
        .run(nextNotes, nextDoneWhen, JSON.stringify(mergedLinks), nowIso, id);

      if (draft.checklist.length > 0 && (options?.replace_checklist !== false || current.checklist.length === 0)) {
        this.replaceChecklistInternal(id, draft.checklist, nowIso);
      }

      this.recordEvent(
        id,
        actor,
        'plan_draft_applied',
        {
          detail_level: draft.detail_level,
          model: draft.model ?? null,
          used_gmail_context: Boolean(draft.used_gmail_context),
          used_monarch_context: Boolean(draft.used_monarch_context),
          step_count: draft.checklist.length,
        },
        nowIso,
      );

      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      return view;
    });
  }

  foldBackChildTask(
    childRef: string,
    input: FoldBackInput = {},
    nowIso = new Date().toISOString(),
  ): { parent: TaskView; deleted_child_id: string } {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<{ parent: TaskView; deleted_child_id: string }>(
        input.client_mutation_id,
      );
      if (cached) return cached;

      const childId = this.resolveTaskId(childRef);
      const child = this.getTask(childId, nowIso);
      const linkedRow = this.db
        .prepare('SELECT * FROM checklist_items WHERE child_task_id = ?')
        .get(childId) as unknown as RawChecklistRow | undefined;
      if (!linkedRow) {
        throw new ValidationError(`Task #${child.num} is not linked to a parent checklist step`);
      }

      const parent = this.getTask(linkedRow.task_id, nowIso);
      const actor = input.actor ?? getOwnerActor();
      const stepItem = mapChecklistRow(linkedRow);

      // Merge non-parent-duplicate links back onto the step
      const parentLinkUrls = new Set(parent.links.map((l) => l.url.trim()));
      const stepLinks: TaskLink[] = [...(stepItem.links ?? [])];
      const stepLinkUrls = new Set(stepLinks.map((l) => l.url.trim()));
      for (const l of child.links) {
        const url = l.url.trim();
        if (!url || stepLinkUrls.has(url) || parentLinkUrls.has(url)) continue;
        stepLinkUrls.add(url);
        stepLinks.push(l);
      }

      let nextParentNotes = parent.notes;
      if (input.preserve_notes !== false) {
        const parts: string[] = [];
        if (child.notes.trim()) parts.push(child.notes.trim());
        if (child.done_when?.trim()) parts.push(`Done when: ${child.done_when.trim()}`);
        const unchecked = child.checklist.filter((c) => !c.checked);
        if (unchecked.length > 0) {
          parts.push(unchecked.map((c) => `- [ ] ${c.label}`).join('\n'));
        }
        if (parts.length > 0) {
          const block = `### Folded from #${child.num}: ${child.title}\n${parts.join('\n')}`;
          nextParentNotes = nextParentNotes.trim()
            ? `${nextParentNotes.trim()}\n\n${block}`
            : block;
        }
      }

      const nextChecked = TERMINAL_STATUSES.has(child.status) ? 1 : 0;
      this.db
        .prepare(
          'UPDATE checklist_items SET child_task_id = NULL, label = ?, checked = ?, links_json = ?, updated_at = ? WHERE id = ?',
        )
        .run(child.title, nextChecked, JSON.stringify(stepLinks), nowIso, linkedRow.id);

      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(childId);

      this.db
        .prepare('UPDATE tasks SET notes = ?, rev = rev + 1, updated_at = ? WHERE id = ?')
        .run(nextParentNotes, nowIso, parent.id);

      this.recordEvent(
        parent.id,
        actor,
        'subtask_folded_back',
        {
          item_id: linkedRow.id,
          folded_task_id: childId,
          folded_task_num: child.num,
          preserved_notes: input.preserve_notes !== false,
        },
        nowIso,
      );

      const updatedItem = mapChecklistRow(
        this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(linkedRow.id) as unknown as RawChecklistRow,
      );
      const updatedParent = this.getTask(parent.id, nowIso);
      this.recordDelta(pendingDeltas, 'task', childId, 'delete', { id: childId }, nowIso);
      this.recordDelta(
        pendingDeltas,
        'checklist',
        linkedRow.id,
        'upsert',
        updatedItem as unknown as Record<string, unknown>,
        nowIso,
      );
      this.recordDelta(
        pendingDeltas,
        'task',
        parent.id,
        'upsert',
        updatedParent as unknown as Record<string, unknown>,
        nowIso,
      );

      const result = { parent: updatedParent, deleted_child_id: childId };
      this.saveIdempotency(input.client_mutation_id, result, nowIso);
      return result;
    });
  }

  private insertDependencyInternal(
    taskId: string,
    blockerId: string,
    nowIso: string,
    pendingDeltas: SyncDelta[],
  ): void {
    if (taskId === blockerId) {
      throw new ValidationError('A task cannot block itself');
    }
    // BFS check from blockerId along blocked_by edges to verify taskId is not already an ancestor
    const queue = [blockerId];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr === taskId) {
        throw new ValidationError('Adding this dependency would create a cycle');
      }
      if (visited.has(curr)) continue;
      visited.add(curr);
      const nextRows = this.db
        .prepare('SELECT blocked_by_id FROM dependencies WHERE task_id = ?')
        .all(curr) as unknown as Array<{ blocked_by_id: string }>;
      for (const n of nextRows) {
        queue.push(n.blocked_by_id);
      }
    }

    this.db
      .prepare('INSERT OR IGNORE INTO dependencies (task_id, blocked_by_id, created_at) VALUES (?, ?, ?)')
      .run(taskId, blockerId, nowIso);
    this.recordDelta(
      pendingDeltas,
      'dependency',
      `${taskId}:${blockerId}`,
      'upsert',
      { task_id: taskId, blocked_by_id: blockerId },
      nowIso,
    );
  }

  addDependency(taskRef: string, blockerRef: string, nowIso = new Date().toISOString()): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const taskId = this.resolveTaskId(taskRef);
      const blockerId = this.resolveTaskId(blockerRef);
      this.insertDependencyInternal(taskId, blockerId, nowIso, pendingDeltas);
      this.db.prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?').run(nowIso, taskId);
      const view = this.getTask(taskId, nowIso);
      this.recordDelta(pendingDeltas, 'task', taskId, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      return view;
    });
  }

  removeDependency(taskRef: string, blockerRef: string, nowIso = new Date().toISOString()): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const taskId = this.resolveTaskId(taskRef);
      const blockerId = this.resolveTaskId(blockerRef);
      this.db
        .prepare('DELETE FROM dependencies WHERE task_id = ? AND blocked_by_id = ?')
        .run(taskId, blockerId);
      this.db.prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?').run(nowIso, taskId);
      const view = this.getTask(taskId, nowIso);
      this.recordDelta(
        pendingDeltas,
        'dependency',
        `${taskId}:${blockerId}`,
        'delete',
        { task_id: taskId, blocked_by_id: blockerId },
        nowIso,
      );
      this.recordDelta(pendingDeltas, 'task', taskId, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      return view;
    });
  }

  claimTask(ref: string, input: ClaimTaskInput, nowIso = new Date().toISOString()): TaskView {
    if (!input.agent_id?.trim()) {
      throw new ValidationError('agent_id is required to claim a task');
    }
    const ttlSeconds = Math.max(30, Math.min(input.ttl_seconds ?? 1800, 86400));

    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<TaskView>(input.client_mutation_id);
      if (cached) return cached;

      const id = this.resolveTaskId(ref);
      const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as
        | RawTaskRow
        | undefined;
      if (!row) throw new NotFoundError(`Task ${ref} not found`);
      if (TERMINAL_STATUSES.has(row.status as TaskStatus)) {
        throw new ConflictError(`Task #${row.num} is already ${row.status}`);
      }

      const existingLease = this.db
        .prepare('SELECT * FROM agent_leases WHERE task_id = ?')
        .get(id) as RawLeaseRow | undefined;
      const nowMs = new Date(nowIso).getTime();

      if (existingLease) {
        const leaseExpired = new Date(existingLease.expires_at).getTime() <= nowMs;
        const sameOwner =
          existingLease.agent_id === input.agent_id &&
          (existingLease.session_id ?? null) === (input.session_id ?? null);

        if (!leaseExpired && !sameOwner) {
          throw new ConflictError(
            `Task #${row.num} is already claimed by ${existingLease.agent_id} until ${existingLease.expires_at}`,
            { lease: mapLeaseRow(existingLease) },
          );
        }
        if (leaseExpired) {
          this.recordEvent(
            id,
            'system',
            'lease_expired',
            { previous_agent: existingLease.agent_id, expired_at: existingLease.expires_at },
            nowIso,
          );
        }
      }

      const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
      this.db
        .prepare(
          `INSERT OR REPLACE INTO agent_leases
            (task_id, agent_id, session_id, workspace, branch, acquired_at, heartbeat_at, expires_at)
          VALUES (?, ?, ?, ?, ?, COALESCE((SELECT acquired_at FROM agent_leases WHERE task_id = ? AND agent_id = ?), ?), ?, ?)`,
        )
        .run(
          id,
          input.agent_id,
          input.session_id ?? null,
          input.workspace ?? null,
          input.branch ?? null,
          id,
          input.agent_id,
          nowIso,
          nowIso,
          expiresAt,
        );

      this.db
        .prepare(
          "UPDATE tasks SET status = 'claimed', assignee = ?, rev = rev + 1, updated_at = ? WHERE id = ?",
        )
        .run(input.agent_id, nowIso, id);

      this.recordEvent(
        id,
        input.agent_id,
        'lease_claimed',
        { session_id: input.session_id ?? null, ttl_seconds: ttlSeconds, expires_at: expiresAt },
        nowIso,
      );

      const view = this.getTask(id, nowIso);
      if (view.lease) {
        this.recordDelta(pendingDeltas, 'lease', id, 'upsert', view.lease as unknown as Record<string, unknown>, nowIso);
      }
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(input.client_mutation_id, view, nowIso);
      return view;
    });
  }

  heartbeatLease(
    ref: string,
    agentId: string,
    ttlSeconds = 1800,
    note?: string,
    nowIso = new Date().toISOString(),
  ): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const id = this.resolveTaskId(ref);
      const lease = this.db.prepare('SELECT * FROM agent_leases WHERE task_id = ?').get(id) as
        | RawLeaseRow
        | undefined;
      if (!lease) throw new ConflictError('No active lease on task');
      if (lease.agent_id !== agentId) {
        throw new ConflictError(`Lease held by ${lease.agent_id}, not ${agentId}`);
      }
      if (new Date(lease.expires_at).getTime() <= new Date(nowIso).getTime()) {
        throw new ConflictError('Lease has already expired');
      }

      const nextExpires = new Date(
        new Date(nowIso).getTime() + Math.max(30, ttlSeconds) * 1000,
      ).toISOString();
      this.db
        .prepare('UPDATE agent_leases SET heartbeat_at = ?, expires_at = ? WHERE task_id = ?')
        .run(nowIso, nextExpires, id);

      if (note) {
        this.recordEvent(id, agentId, 'lease_heartbeat', { note, expires_at: nextExpires }, nowIso);
      }

      const view = this.getTask(id, nowIso);
      if (view.lease) {
        this.recordDelta(pendingDeltas, 'lease', id, 'upsert', view.lease as unknown as Record<string, unknown>, nowIso);
      }
      return view;
    });
  }

  releaseLease(ref: string, actor = 'system', reason = 'released', nowIso = new Date().toISOString()): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const id = this.resolveTaskId(ref);
      const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as
        | RawTaskRow
        | undefined;
      if (!row) throw new NotFoundError(`Task ${ref} not found`);

      this.db.prepare('DELETE FROM agent_leases WHERE task_id = ?').run(id);
      if (row.status === 'claimed') {
        this.db
          .prepare("UPDATE tasks SET status = 'ready', assignee = NULL, rev = rev + 1, updated_at = ? WHERE id = ?")
          .run(nowIso, id);
      }
      this.recordEvent(id, actor, 'lease_released', { reason }, nowIso);
      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'lease', id, 'delete', { task_id: id }, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      return view;
    });
  }

  sweepExpiredLeases(nowIso = new Date().toISOString()): TaskView[] {
    return this.withTransaction((pendingDeltas) => {
      const expired = this.db
        .prepare('SELECT * FROM agent_leases WHERE expires_at <= ?')
        .all(nowIso) as unknown as RawLeaseRow[];

      const releasedTasks: TaskView[] = [];
      for (const lease of expired) {
        this.db.prepare('DELETE FROM agent_leases WHERE task_id = ?').run(lease.task_id);
        const taskRow = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(lease.task_id) as unknown as
          | RawTaskRow
          | undefined;
        if (taskRow && taskRow.status === 'claimed') {
          this.db
            .prepare(
              "UPDATE tasks SET status = 'ready', assignee = NULL, rev = rev + 1, updated_at = ? WHERE id = ?",
            )
            .run(nowIso, lease.task_id);
        }
        this.recordEvent(
          lease.task_id,
          'system',
          'lease_expired',
          { agent_id: lease.agent_id, expired_at: lease.expires_at },
          nowIso,
        );
        const view = this.getTask(lease.task_id, nowIso);
        this.recordDelta(pendingDeltas, 'lease', lease.task_id, 'delete', { task_id: lease.task_id }, nowIso);
        this.recordDelta(
          pendingDeltas,
          'task',
          lease.task_id,
          'upsert',
          view as unknown as Record<string, unknown>,
          nowIso,
        );
        releasedTasks.push(view);
      }
      return releasedTasks;
    });
  }

  handoffTask(ref: string, input: HandoffInput, nowIso = new Date().toISOString()): TaskView {
    if (!input.reason?.trim()) {
      throw new ValidationError('Handoff reason is required');
    }
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<TaskView>(input.client_mutation_id);
      if (cached) return cached;

      const id = this.resolveTaskId(ref);
      const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as
        | RawTaskRow
        | undefined;
      if (!row) throw new NotFoundError(`Task ${ref} not found`);

      const nextStatus: TaskStatus =
        input.to === 'human' ? 'waiting_on_human' : 'waiting_on_agent';
      const nextAssignee =
        input.assignee !== undefined
          ? input.assignee
          : input.to === 'human'
            ? getOwnerActor()
            : row.assignee;

      if (input.release_lease !== false) {
        this.db.prepare('DELETE FROM agent_leases WHERE task_id = ?').run(id);
        this.recordDelta(pendingDeltas, 'lease', id, 'delete', { task_id: id }, nowIso);
      }

      this.db
        .prepare(
          'UPDATE tasks SET status = ?, assignee = ?, rev = rev + 1, updated_at = ? WHERE id = ?',
        )
        .run(nextStatus, nextAssignee, nowIso, id);

      this.recordEvent(
        id,
        input.actor ?? getOwnerActor(),
        'task_handoff',
        { to: input.to, assignee: nextAssignee, reason: input.reason.trim() },
        nowIso,
      );

      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(input.client_mutation_id, view, nowIso);
      return view;
    });
  }

  submitForReview(
    ref: string,
    input: { actor: string; proof: Record<string, unknown>; note?: string; client_mutation_id?: string },
    nowIso = new Date().toISOString(),
  ): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<TaskView>(input.client_mutation_id);
      if (cached) return cached;

      const id = this.resolveTaskId(ref);
      const prevRow = this.db.prepare('SELECT status FROM tasks WHERE id = ?').get(id) as
        | { status: TaskStatus }
        | undefined;
      const previousStatus: TaskStatus =
        (typeof input.proof?.previous_status === 'string'
          ? (input.proof.previous_status as TaskStatus)
          : undefined) ??
        (prevRow && prevRow.status !== 'in_review' ? prevRow.status : 'ready');
      const enrichedProof = { ...input.proof, previous_status: previousStatus };

      this.db.prepare('DELETE FROM agent_leases WHERE task_id = ?').run(id);
      this.db
        .prepare(
          "UPDATE tasks SET status = 'in_review', assignee = ?, rev = rev + 1, updated_at = ? WHERE id = ?",
        )
        .run(getOwnerActor(), nowIso, id);

      this.recordEvent(
        id,
        input.actor,
        'submitted_for_review',
        { proof: enrichedProof, note: input.note ?? null },
        nowIso,
      );

      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'lease', id, 'delete', { task_id: id }, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(input.client_mutation_id, view, nowIso);
      return view;
    });
  }

  completeTask(
    ref: string,
    input: CompleteTaskInput = {},
    nowIso = new Date().toISOString(),
  ): { task: TaskView; next_occurrence: TaskView | null } {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<{ task: TaskView; next_occurrence: TaskView | null }>(
        input.client_mutation_id,
      );
      if (cached) return cached;

      const id = this.resolveTaskId(ref);
      const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as
        | RawTaskRow
        | undefined;
      if (!row) throw new NotFoundError(`Task ${ref} not found`);

      const current = mapTaskRow(row);
      const targetStatus = input.status ?? 'done';
      const actor = input.actor ?? getOwnerActor();

      // Enforce closed-loop verification when an agent completes a task that specifies done_when
      const isHumanActor =
        actor === getOwnerActor() || actor === 'human' || actor.startsWith('human:');
      if (
        targetStatus === 'done' &&
        current.done_when &&
        !isHumanActor &&
        (!input.proof || Object.keys(input.proof).length === 0)
      ) {
        throw new ValidationError(
          `Task #${current.num} specifies done_when criteria ("${current.done_when}"); attach verification proof or call submitReview`,
        );
      }

      this.db.prepare('DELETE FROM agent_leases WHERE task_id = ?').run(id);
      // Disarm any armed auto-check watchers when closing (hard finish stops listening)
      const chkRows = this.db
        .prepare('SELECT id, auto_check_json FROM checklist_items WHERE task_id = ? AND auto_check_json IS NOT NULL')
        .all(id) as unknown as Array<{ id: string; auto_check_json: string | null }>;
      for (const cr of chkRows) {
        if (!cr.auto_check_json) continue;
        try {
          const parsed = normalizeAutoCheck(JSON.parse(cr.auto_check_json));
          if (parsed && (parsed.armed_at || parsed.expires_at)) {
            const disarmed: ChecklistAutoCheck = { ...parsed, armed_at: null, expires_at: null };
            this.db
              .prepare('UPDATE checklist_items SET auto_check_json = ?, updated_at = ? WHERE id = ?')
              .run(JSON.stringify(disarmed), nowIso, cr.id);
          }
        } catch {
          // ignore malformed json
        }
      }
      this.db
        .prepare('UPDATE tasks SET status = ?, rev = rev + 1, updated_at = ?, closed_at = ? WHERE id = ?')
        .run(targetStatus, nowIso, nowIso, id);

      const closeReason =
        input.close_reason ?? (targetStatus === 'wont_do' ? 'not_planned' : 'completed');
      this.enqueueExtPushInternal(id, current.source_kind, actor, 'close', { reason: closeReason }, nowIso);

      this.recordEvent(
        id,
        actor,
        targetStatus === 'done' ? 'task_completed' : 'task_wont_do',
        { proof: input.proof ?? null, note: input.note ?? null, close_reason: closeReason },
        nowIso,
      );

      // Sync completion state back to any parent checklist step linked to this child task
      this.syncLinkedParentChecklistInternal(id, targetStatus, undefined, pendingDeltas, nowIso);

      // Handle open child tasks when completing a parent task
      if (input.cascade_children === 'close' || input.cascade_children === 'detach') {
        const openChildren = this.db
          .prepare("SELECT id, num, source_kind FROM tasks WHERE parent_id = ? AND status NOT IN ('done', 'wont_do')")
          .all(id) as Array<{ id: string; num: number; source_kind: TaskRecord['source_kind'] }>;
        for (const child of openChildren) {
          if (input.cascade_children === 'close') {
            this.db.prepare('DELETE FROM agent_leases WHERE task_id = ?').run(child.id);
            this.db
              .prepare('UPDATE tasks SET status = ?, rev = rev + 1, updated_at = ?, closed_at = ? WHERE id = ?')
              .run(targetStatus, nowIso, nowIso, child.id);
            this.db
              .prepare('UPDATE checklist_items SET checked = 1, updated_at = ? WHERE child_task_id = ?')
              .run(nowIso, child.id);
            this.enqueueExtPushInternal(child.id, child.source_kind, actor, 'close', { reason: closeReason }, nowIso);
            this.recordEvent(
              child.id,
              actor,
              targetStatus === 'done' ? 'task_completed' : 'task_wont_do',
              { cascaded_from_parent_id: id, close_reason: closeReason },
              nowIso,
            );
            const childView = this.getTask(child.id, nowIso);
            this.recordDelta(pendingDeltas, 'lease', child.id, 'delete', { task_id: child.id }, nowIso);
            this.recordDelta(
              pendingDeltas,
              'task',
              child.id,
              'upsert',
              childView as unknown as Record<string, unknown>,
              nowIso,
            );
          } else {
            this.db
              .prepare('UPDATE tasks SET parent_id = NULL, rev = rev + 1, updated_at = ? WHERE id = ?')
              .run(nowIso, child.id);
            this.recordEvent(
              child.id,
              actor,
              'detached_from_parent',
              { former_parent_id: id },
              nowIso,
            );
            const childView = this.getTask(child.id, nowIso);
            this.recordDelta(
              pendingDeltas,
              'task',
              child.id,
              'upsert',
              childView as unknown as Record<string, unknown>,
              nowIso,
            );
          }
        }
      }

      let nextOccurrence: TaskView | null = null;
      if (current.rrule) {
        const nextDates = computeNextOccurrenceDates(current, nowIso);
        if (nextDates) {
          const nextId = generateId('tm');
          const nextNum = this.allocateTaskNum();
          const nextAvailable = isTaskAvailable(nextDates.defer_at, nowIso);
          const nextStatus: TaskStatus = nextAvailable ? 'ready' : 'deferred';

          this.db
            .prepare(
              `INSERT INTO tasks (
                id, num, source_kind, external_ref, parent_id, title, notes, area, component,
                tags_json, is_list, status, owner_type, assignee, size, priority,
                defer_at, planned_for, day_slot, deadline_at, rrule, recurrence_mode,
                done_when, links_json, rev, created_at, updated_at, closed_at
              ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`,
            )
            .run(
              nextId,
              nextNum,
              current.source_kind,
              current.parent_id,
              current.title,
              current.notes,
              normalizeAreaValue(current.area),
              current.component,
              JSON.stringify(current.tags),
              current.is_list ? 1 : 0,
              nextStatus,
              current.owner_type,
              current.assignee,
              current.size,
              current.priority,
              nextDates.defer_at,
              nextDates.planned_for,
              current.day_slot,
              nextDates.deadline_at,
              current.rrule,
              current.recurrence_mode,
              current.done_when,
              JSON.stringify(current.links),
              nowIso,
              nowIso,
            );

          // Copy checklist items unchecked (and decisions undecided) for next cycle
          const oldItems = this.db
            .prepare('SELECT * FROM checklist_items WHERE task_id = ? ORDER BY position ASC')
            .all(id) as unknown as RawChecklistRow[];
          const idMap = new Map<string, string>();
          for (const item of oldItems) {
            idMap.set(item.id, generateId('chk'));
          }
          // Insert unconditional rows first, then conditional rows so FK holds
          const copyOrder = [
            ...oldItems.filter((i) => !i.when_decision_id),
            ...oldItems.filter((i) => Boolean(i.when_decision_id)),
          ];
          for (const item of copyOrder) {
            const newId = idMap.get(item.id)!;
            const mappedParent = item.when_decision_id ? idMap.get(item.when_decision_id) ?? null : null;
            let clonedAutoCheckJson: string | null = null;
            if (item.auto_check_json) {
              try {
                const parsedAuto = normalizeAutoCheck(JSON.parse(item.auto_check_json));
                if (parsedAuto) {
                  clonedAutoCheckJson = JSON.stringify(resetAutoCheckForRecurrence(parsedAuto));
                }
              } catch {
                clonedAutoCheckJson = null;
              }
            }
            this.db
              .prepare(
                `INSERT INTO checklist_items (
                  id, task_id, label, checked, position,
                  kind, options_json, selected_option, when_decision_id, when_option, links_json, auto_check_json,
                  created_at, updated_at
                ) VALUES (?, ?, ?, 0, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                newId,
                nextId,
                item.label,
                item.position,
                item.kind ?? 'step',
                item.options_json ?? null,
                mappedParent,
                mappedParent ? item.when_option ?? null : null,
                item.links_json ?? '[]',
                clonedAutoCheckJson,
                nowIso,
                nowIso,
              );
          }

          this.recordEvent(nextId, 'system', 'recurrence_spawned', { previous_task_id: id }, nowIso);
          nextOccurrence = this.getTask(nextId, nowIso);
          this.recordDelta(
            pendingDeltas,
            'task',
            nextId,
            'upsert',
            nextOccurrence as unknown as Record<string, unknown>,
            nowIso,
          );
        }
      }

      const closedView = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'lease', id, 'delete', { task_id: id }, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', closedView as unknown as Record<string, unknown>, nowIso);
      const result = { task: closedView, next_occurrence: nextOccurrence };
      this.saveIdempotency(input.client_mutation_id, result, nowIso);
      return result;
    });
  }

  /**
   * Soft Finish: snooze a task until an active-branch auto_check confirmation arrives
   * (or until timeout_hours elapses, at which point sweepExpiredAutoChecks reawakens it).
   */
  softFinishTask(
    ref: string,
    input: {
      item_id?: string;
      timeout_hours?: number;
      actor?: string;
      client_mutation_id?: string;
    } = {},
    nowIso = new Date().toISOString(),
  ): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<TaskView>(input.client_mutation_id);
      if (cached) return cached;

      const id = this.resolveTaskId(ref);
      const task = this.getTask(id, nowIso);
      if (TERMINAL_STATUSES.has(task.status)) {
        throw new ValidationError(`Task #${task.num} is already closed`);
      }

      const visibleAuto = getVisibleAutoCheckItems(task.checklist).filter((i) => !i.checked);
      const target = input.item_id
        ? visibleAuto.find((i) => i.id === input.item_id)
        : visibleAuto[0];
      if (!target || !target.auto_check) {
        throw new ValidationError(
          `Task #${task.num} has no active unchecked auto-check step to soft-finish`,
        );
      }

      const timeoutHours =
        input.timeout_hours && Number.isFinite(input.timeout_hours) && input.timeout_hours > 0
          ? input.timeout_hours
          : target.auto_check.timeout_hours ?? DEFAULT_AUTO_CHECK_TIMEOUT_HOURS;
      const nowMs = new Date(nowIso).getTime();
      const expiresAt = new Date(nowMs + timeoutHours * 3_600_000).toISOString();

      const armedAuto: ChecklistAutoCheck = {
        ...target.auto_check,
        timeout_hours: timeoutHours,
        armed_at: nowIso,
        expires_at: expiresAt,
        timed_out_at: null,
        matched_at: null,
        matched_proof: null,
      };

      this.db
        .prepare('UPDATE checklist_items SET auto_check_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(armedAuto), nowIso, target.id);

      this.db
        .prepare(
          "UPDATE tasks SET status = 'deferred', defer_at = ?, rev = rev + 1, updated_at = ? WHERE id = ?",
        )
        .run(expiresAt, nowIso, id);

      this.recordEvent(
        id,
        input.actor ?? getOwnerActor(),
        'soft_finished',
        {
          item_id: target.id,
          label: target.label,
          timeout_hours: timeoutHours,
          expires_at: expiresAt,
        },
        nowIso,
      );

      const updatedItem = mapChecklistRow(
        this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(target.id) as unknown as RawChecklistRow,
      );
      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'checklist', target.id, 'upsert', updatedItem as unknown as Record<string, unknown>, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(input.client_mutation_id, view, nowIso);
      return view;
    });
  }

  /** Cancel an active Soft Finish snooze and return the task to Today/Ready immediately. */
  wakeSoftFinishedTask(
    ref: string,
    input: { actor?: string; client_mutation_id?: string } = {},
    nowIso = new Date().toISOString(),
  ): TaskView {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<TaskView>(input.client_mutation_id);
      if (cached) return cached;

      const id = this.resolveTaskId(ref);
      const task = this.getTask(id, nowIso);
      if (TERMINAL_STATUSES.has(task.status)) return task;

      const chkRows = this.db
        .prepare('SELECT * FROM checklist_items WHERE task_id = ? AND auto_check_json IS NOT NULL')
        .all(id) as unknown as RawChecklistRow[];
      for (const row of chkRows) {
        if (!row.auto_check_json) continue;
        try {
          const parsed = normalizeAutoCheck(JSON.parse(row.auto_check_json));
          if (parsed && (parsed.armed_at || parsed.expires_at)) {
            const disarmed: ChecklistAutoCheck = { ...parsed, armed_at: null, expires_at: null };
            this.db
              .prepare('UPDATE checklist_items SET auto_check_json = ?, updated_at = ? WHERE id = ?')
              .run(JSON.stringify(disarmed), nowIso, row.id);
          }
        } catch {
          // ignore
        }
      }

      const todayKey = toLocalDateKey(nowIso);
      this.db
        .prepare(
          "UPDATE tasks SET status = 'ready', defer_at = NULL, planned_for = COALESCE(planned_for, ?), rev = rev + 1, updated_at = ? WHERE id = ?",
        )
        .run(todayKey, nowIso, id);

      this.recordEvent(id, input.actor ?? getOwnerActor(), 'auto_check_woken', {}, nowIso);
      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(input.client_mutation_id, view, nowIso);
      return view;
    });
  }

  /**
   * Find soft-finished tasks whose auto_check deadline (expires_at) has elapsed without confirmation.
   * Reawakens them into Today/Ready and appends an investigation follow-up step.
   */
  sweepExpiredAutoChecks(
    nowIso = new Date().toISOString(),
  ): Array<{ task: TaskView; item: ChecklistItem; followupItem: ChecklistItem | null }> {
    const nowMs = new Date(nowIso).getTime();
    const todayKey = toLocalDateKey(nowIso);
    const openRows = this.db
      .prepare("SELECT * FROM tasks WHERE status NOT IN ('done', 'wont_do')")
      .all() as unknown as RawTaskRow[];

    const woken: Array<{ task: TaskView; item: ChecklistItem; followupItem: ChecklistItem | null }> = [];

    for (const rawTask of openRows) {
      const task = this.hydrateTask(rawTask, nowIso);
      const expiredItems = getVisibleAutoCheckItems(task.checklist).filter((item) => {
        const ac = item.auto_check;
        if (!ac || item.checked || !ac.armed_at || !ac.expires_at || ac.matched_at) return false;
        return new Date(ac.expires_at).getTime() <= nowMs;
      });
      if (expiredItems.length === 0) continue;

      const result = this.withTransaction((pendingDeltas) => {
        const target = expiredItems[0];
        const ac = target.auto_check!;
        const timeoutHours = ac.timeout_hours ?? DEFAULT_AUTO_CHECK_TIMEOUT_HOURS;
        const timedOutAuto: ChecklistAutoCheck = {
          ...ac,
          armed_at: null,
          expires_at: null,
          timed_out_at: nowIso,
        };

        this.db
          .prepare('UPDATE checklist_items SET auto_check_json = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify(timedOutAuto), nowIso, target.id);

        const followupLabel =
          ac.followup_label?.trim() ||
          `Investigate missing confirmation email (no reply after ${timeoutHours}h)`;
        const existingFollowup = task.checklist.find(
          (c) =>
            !c.checked &&
            c.label.trim().toLowerCase() === followupLabel.toLowerCase() &&
            (c.when_decision_id ?? null) === (target.when_decision_id ?? null) &&
            (c.when_option ?? null) === (target.when_option ?? null),
        );

        let followupItem: ChecklistItem | null = existingFollowup ?? null;
        if (!existingFollowup) {
          const maxRow = this.db
            .prepare('SELECT COALESCE(MAX(position), -1) AS max_pos FROM checklist_items WHERE task_id = ?')
            .get(task.id) as { max_pos: number };
          const fId = generateId('chk');
          const fLinks = ac.followup_links ?? target.links ?? [];
          this.db
            .prepare(
              `INSERT INTO checklist_items (
                id, task_id, label, checked, position,
                kind, options_json, selected_option, when_decision_id, when_option, links_json, auto_check_json,
                created_at, updated_at
              ) VALUES (?, ?, ?, 0, ?, 'step', NULL, NULL, ?, ?, ?, NULL, ?, ?)`,
            )
            .run(
              fId,
              task.id,
              followupLabel,
              Number(maxRow.max_pos) + 1,
              target.when_decision_id ?? null,
              target.when_option ?? null,
              JSON.stringify(fLinks),
              nowIso,
              nowIso,
            );
          followupItem = mapChecklistRow(
            this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(fId) as unknown as RawChecklistRow,
          );
          this.recordDelta(
            pendingDeltas,
            'checklist',
            fId,
            'upsert',
            followupItem as unknown as Record<string, unknown>,
            nowIso,
          );
        }

        this.db
          .prepare(
            "UPDATE tasks SET status = 'ready', defer_at = NULL, planned_for = ?, rev = rev + 1, updated_at = ? WHERE id = ?",
          )
          .run(todayKey, nowIso, task.id);

        this.recordEvent(
          task.id,
          'verifier:auto-check',
          'auto_check_timed_out',
          {
            item_id: target.id,
            label: target.label,
            timeout_hours: timeoutHours,
            followup_label: followupLabel,
          },
          nowIso,
        );

        const updatedTarget = mapChecklistRow(
          this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(target.id) as unknown as RawChecklistRow,
        );
        const updatedTask = this.getTask(task.id, nowIso);
        this.recordDelta(
          pendingDeltas,
          'checklist',
          target.id,
          'upsert',
          updatedTarget as unknown as Record<string, unknown>,
          nowIso,
        );
        this.recordDelta(
          pendingDeltas,
          'task',
          task.id,
          'upsert',
          updatedTask as unknown as Record<string, unknown>,
          nowIso,
        );

        return { task: updatedTask, item: updatedTarget, followupItem };
      });

      woken.push(result);
    }

    return woken;
  }

  getLatestSeq(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS latest_seq FROM sync_log').get() as {
      latest_seq: number;
    };
    return Number(row.latest_seq);
  }

  getSyncSince(sinceSeq: number, limit = 500): SyncResponse {
    const rows = this.db
      .prepare('SELECT * FROM sync_log WHERE seq > ? ORDER BY seq ASC LIMIT ?')
      .all(sinceSeq, limit) as unknown as Array<{
      seq: number;
      entity_type: string;
      entity_id: string;
      op: string;
      payload_json: string;
      created_at: string;
    }>;

    return {
      latest_seq: this.getLatestSeq(),
      deltas: rows.map((r) => ({
        seq: Number(r.seq),
        entity_type: r.entity_type as SyncDelta['entity_type'],
        entity_id: r.entity_id,
        op: r.op as SyncDelta['op'],
        payload: JSON.parse(r.payload_json) as Record<string, unknown>,
        created_at: r.created_at,
      })),
    };
  }

  createAuthToken(label: string, actor: string, scopes = ['read', 'write']): { id: string; token: string } {
    const id = generateId('tok');
    const rawToken = `tm_tok_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = hashToken(rawToken);
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO auth_tokens (id, label, actor, token_hash, scopes_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, label, actor, tokenHash, JSON.stringify(scopes), nowIso);
    return { id, token: rawToken };
  }

  verifyBearerToken(token: string): { id: string; actor: string; scopes: string[] } | null {
    const tokenHash = hashToken(token);
    const row = this.db
      .prepare('SELECT id, actor, scopes_json FROM auth_tokens WHERE token_hash = ?')
      .get(tokenHash) as { id: string; actor: string; scopes_json: string } | undefined;
    if (!row) return null;
    this.db
      .prepare('UPDATE auth_tokens SET last_used_at = ? WHERE id = ?')
      .run(new Date().toISOString(), row.id);
    return {
      id: row.id,
      actor: row.actor,
      scopes: JSON.parse(row.scopes_json) as string[],
    };
  }

  appendTaskLog(taskRef: string, entry: Record<string, unknown>): string {
    const id = this.resolveTaskId(taskRef);
    fs.mkdirSync(this.logsDir, { recursive: true, mode: 0o700 });
    const filePath = path.join(this.logsDir, `${id}.jsonl`);
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
    fs.appendFileSync(filePath, line, { mode: 0o600 });
    return filePath;
  }

  readTaskLog(taskRef: string, tail = 50): Array<Record<string, unknown>> {
    const id = this.resolveTaskId(taskRef);
    const filePath = path.join(this.logsDir, `${id}.jsonl`);
    if (!fs.existsSync(filePath)) return [];
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean);
    return lines.slice(-tail).map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  /** Helper for quick NLP-lite capture parsing (#area or #tag, !deadline, @planned, @list). */
  parseQuickCapture(text: string, nowIso = new Date().toISOString()): CreateTaskInput {
    const tokens = text.trim().split(/\s+/);
    const titleParts: string[] = [];
    const tags: string[] = [];
    let area: string | null = null;
    let isList = false;
    let plannedFor: string | null = null;
    let deadlineAt: string | null = null;
    let ownerType: CreateTaskInput['owner_type'] = 'human';

    for (const tok of tokens) {
      if (tok.startsWith('#') && tok.length > 1) {
        const candidate = tok.slice(1).toLowerCase();
        if (this.hasArea(candidate) || candidate === 'shopping') {
          area = normalizeAreaValue(candidate);
          if (area === 'errands') isList = true;
        } else {
          tags.push(candidate);
        }
      } else if (tok.startsWith('@') && tok.length > 1) {
        const val = tok.slice(1).toLowerCase();
        if (val === 'today') {
          plannedFor = toLocalDateKey(nowIso);
        } else if (val === 'tomorrow') {
          const d = new Date(nowIso);
          d.setDate(d.getDate() + 1);
          plannedFor = toLocalDateKey(d);
        } else if (val === 'agent') {
          ownerType = 'agent';
        } else if (val === 'list') {
          isList = true;
        } else if (val === 'discord') {
          // Handled by caller/UI to link or start a Discord thread
        } else {
          tags.push(val);
        }
      } else if (/^!\d{4}-\d{2}-\d{2}$/.test(tok)) {
        deadlineAt = tok.slice(1);
      } else {
        titleParts.push(tok);
      }
    }

    return {
      title: titleParts.join(' ') || text.trim(),
      area,
      tags,
      is_list: isList,
      planned_for: plannedFor,
      deadline_at: deadlineAt,
      owner_type: ownerType,
      status: plannedFor || area !== null ? 'ready' : 'triage',
    };
  }

  private mapCalendarEventRow(row: Record<string, unknown>): CalendarEventRecord {
    return {
      id: String(row.id),
      calendar_id: String(row.calendar_id),
      gcal_event_id: String(row.gcal_event_id),
      summary: String(row.summary),
      description: String(row.description ?? ''),
      location: String(row.location ?? ''),
      start_at: String(row.start_at),
      end_at: String(row.end_at),
      all_day: Boolean(row.all_day),
      status: (row.status as CalendarEventRecord['status']) ?? 'confirmed',
      html_link: row.html_link ? String(row.html_link) : null,
      attachments: JSON.parse(String(row.attachments_json ?? '[]')) as TaskLink[],
      notes: JSON.parse(String(row.notes_json ?? '[]')) as string[],
      discrepancy: row.discrepancy_json
        ? (JSON.parse(String(row.discrepancy_json)) as CalendarEventDiscrepancy)
        : null,
      synced_at: String(row.synced_at),
    };
  }

  upsertCalendarEvents(
    events: UpsertCalendarEventInput[],
    options?: { calendarIds?: string[]; windowStart?: string; windowEnd?: string; nowIso?: string },
  ): { upserted: number; removed: number } {
    const nowIso = options?.nowIso ?? new Date().toISOString();
    const keepIds = new Set<string>();
    const upsertStmt = this.db.prepare(`
      INSERT INTO calendar_events (
        id, calendar_id, gcal_event_id, summary, description, location,
        start_at, end_at, all_day, status, html_link, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(calendar_id, gcal_event_id) DO UPDATE SET
        summary = excluded.summary,
        description = excluded.description,
        location = excluded.location,
        start_at = excluded.start_at,
        end_at = excluded.end_at,
        all_day = excluded.all_day,
        status = excluded.status,
        html_link = excluded.html_link,
        synced_at = excluded.synced_at
    `);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const ev of events) {
        const id = `cal:${ev.calendar_id}:${ev.gcal_event_id}`;
        keepIds.add(id);
        upsertStmt.run(
          id,
          ev.calendar_id,
          ev.gcal_event_id,
          ev.summary,
          ev.description ?? '',
          ev.location ?? '',
          ev.start_at,
          ev.end_at,
          ev.all_day ? 1 : 0,
          ev.status ?? 'confirmed',
          ev.html_link ?? null,
          nowIso,
        );
      }

      let removed = 0;
      if (options?.windowStart && options?.windowEnd) {
        const existing = this.db
          .prepare('SELECT id, calendar_id FROM calendar_events WHERE substr(start_at, 1, 10) >= ? AND substr(start_at, 1, 10) <= ?')
          .all(options.windowStart.slice(0, 10), options.windowEnd.slice(0, 10)) as Array<{ id: string; calendar_id: string }>;
        const delStmt = this.db.prepare('DELETE FROM calendar_events WHERE id = ?');
        const calSet = options.calendarIds ? new Set(options.calendarIds) : null;
        for (const row of existing) {
          if (calSet && !calSet.has(row.calendar_id)) continue;
          if (!keepIds.has(row.id)) {
            delStmt.run(row.id);
            removed++;
          }
        }
      }
      this.db.exec('COMMIT');
      return { upserted: events.length, removed };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listCalendarEvents(options?: {
    from?: string;
    to?: string;
    includeCancelled?: boolean;
  }): CalendarEventRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (options?.from) {
      clauses.push('substr(start_at, 1, 10) >= ?');
      params.push(options.from.slice(0, 10));
    }
    if (options?.to) {
      clauses.push('substr(start_at, 1, 10) <= ?');
      params.push(options.to.slice(0, 10));
    }
    if (!options?.includeCancelled) {
      clauses.push("status != 'cancelled'");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM calendar_events ${where} ORDER BY start_at ASC, summary ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCalendarEventRow(r));
  }

  getCalendarEvent(id: string): CalendarEventRecord | null {
    const row = this.db
      .prepare('SELECT * FROM calendar_events WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapCalendarEventRow(row) : null;
  }

  attachToCalendarEvent(
    id: string,
    input: {
      link?: TaskLink;
      note?: string;
      discrepancy?: CalendarEventDiscrepancy | null;
      clearDiscrepancy?: boolean;
    },
  ): CalendarEventRecord {
    const existing = this.getCalendarEvent(id);
    if (!existing) {
      throw new NotFoundError(`Calendar event ${id} not found`);
    }

    const attachments = [...existing.attachments];
    if (input.link && !attachments.some((a) => a.url === input.link!.url)) {
      attachments.push(input.link);
    }

    const notes = [...existing.notes];
    const cleanNote = input.note?.trim();
    if (cleanNote && !notes.includes(cleanNote)) {
      notes.push(cleanNote);
    }

    const nextDiscrepancy = input.clearDiscrepancy
      ? null
      : input.discrepancy !== undefined
        ? input.discrepancy
        : existing.discrepancy;

    this.db
      .prepare(
        'UPDATE calendar_events SET attachments_json = ?, notes_json = ?, discrepancy_json = ? WHERE id = ?',
      )
      .run(
        JSON.stringify(attachments),
        JSON.stringify(notes),
        nextDiscrepancy ? JSON.stringify(nextDiscrepancy) : null,
        id,
      );

    return this.getCalendarEvent(id)!;
  }

  private mapFlightRow(row: Record<string, unknown>): FlightRecord {
    let fastTrack: FlightFastTrackProfile = {};
    try {
      const parsed = JSON.parse(String(row.fast_track_json ?? '{}')) as FlightFastTrackProfile;
      fastTrack = {
        precheck: Boolean(parsed.precheck),
        global_entry: Boolean(parsed.global_entry),
        clear: Boolean(parsed.clear),
        priority: Boolean(parsed.priority),
      };
    } catch {
      fastTrack = { precheck: false, global_entry: false, clear: false, priority: false };
    }
    const routeRaw = String(row.route_type ?? 'domestic');
    const route_type: FlightRouteType =
      routeRaw === 'international' || routeRaw === 'transborder' ? routeRaw : 'domestic';
    const paceRaw = String(row.pace ?? 'balanced');
    const pace: FlightPace = paceRaw === 'tight' || paceRaw === 'relaxed' ? paceRaw : 'balanced';
    const originRaw = String(row.departure_from ?? 'home');
    const departure_from: FlightDepartureOrigin =
      originRaw === 'current' || originRaw === 'work' || originRaw === 'other' ? originRaw : 'home';
    const modeRaw = String(row.transport_mode ?? 'rideshare');
    const transport_mode: FlightTransportMode =
      modeRaw === 'transit' || modeRaw === 'dropoff' || modeRaw === 'park_and_ride'
        ? modeRaw
        : 'rideshare';

    return {
      id: String(row.id),
      flight_number: String(row.flight_number),
      carrier_code: String(row.carrier_code),
      carrier_name: String(row.carrier_name ?? ''),
      origin_iata: String(row.origin_iata),
      origin_city: String(row.origin_city ?? ''),
      dest_iata: String(row.dest_iata),
      dest_city: String(row.dest_city ?? ''),
      route_type,
      departure_at: String(row.departure_at),
      arrival_at: row.arrival_at ? String(row.arrival_at) : null,
      terminal: row.terminal ? String(row.terminal) : null,
      gate: row.gate ? String(row.gate) : null,
      bag_drop_area: row.bag_drop_area ? String(row.bag_drop_area) : null,
      boarding_zone: row.boarding_zone ? String(row.boarding_zone) : null,
      seat: row.seat ? String(row.seat) : null,
      cabin: row.cabin ? String(row.cabin) : null,
      confirmation_code: row.confirmation_code ? String(row.confirmation_code) : null,
      e_ticket: row.e_ticket ? String(row.e_ticket) : null,
      has_checked_bag: Boolean(row.has_checked_bag),
      fast_track: fastTrack,
      pace,
      lounge_minutes: Number(row.lounge_minutes ?? 0),
      transit_minutes: Number(row.transit_minutes ?? 30),
      departure_from,
      departure_from_label: row.departure_from_label ? String(row.departure_from_label) : null,
      transport_mode,
      notes: String(row.notes ?? ''),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listFlights(options?: { includePast?: boolean; now?: string }): FlightRecord[] {
    const includePast = options?.includePast ?? true;
    const rows = includePast
      ? (this.db
          .prepare('SELECT * FROM flights ORDER BY departure_at ASC, flight_number ASC')
          .all() as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM flights WHERE departure_at >= ? ORDER BY departure_at ASC, flight_number ASC')
          .all(options?.now ?? new Date(Date.now() - 6 * 3600_000).toISOString()) as Array<
          Record<string, unknown>
        >);
    return rows.map((r) => this.mapFlightRow(r));
  }

  getFlight(id: string): FlightRecord | null {
    const row = this.db.prepare('SELECT * FROM flights WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapFlightRow(row) : null;
  }

  createFlight(input: CreateFlightInput): FlightRecord {
    const flightNumber = input.flight_number.trim().toUpperCase().replace(/\s+/g, '');
    const originIata = input.origin_iata.trim().toUpperCase();
    const destIata = input.dest_iata.trim().toUpperCase();
    const departureAt = input.departure_at.trim();
    if (!flightNumber || !originIata || !destIata || !departureAt) {
      throw new StoreError(
        'flight_number, origin_iata, dest_iata, and departure_at are required',
        400,
        'VALIDATION_ERROR',
      );
    }
    const carrierMatch = /^([A-Z0-9]{2})/.exec(flightNumber);
    const carrierCode = (input.carrier_code?.trim().toUpperCase() || carrierMatch?.[1] || 'XX').slice(0, 3);
    const now = new Date().toISOString();
    const id = input.id?.trim() || `fl_${crypto.randomBytes(6).toString('hex')}`;
    const fastTrack: FlightFastTrackProfile = {
      precheck: Boolean(input.fast_track?.precheck),
      global_entry: Boolean(input.fast_track?.global_entry),
      clear: Boolean(input.fast_track?.clear),
      priority: Boolean(input.fast_track?.priority),
    };

    this.db
      .prepare(
        `INSERT INTO flights (
          id, flight_number, carrier_code, carrier_name, origin_iata, origin_city,
          dest_iata, dest_city, route_type, departure_at, arrival_at, terminal, gate,
          bag_drop_area, boarding_zone, seat, cabin, confirmation_code, e_ticket,
          has_checked_bag, fast_track_json, pace, lounge_minutes, transit_minutes,
          departure_from, departure_from_label, transport_mode,
          notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        flightNumber,
        carrierCode,
        input.carrier_name?.trim() ?? '',
        originIata,
        input.origin_city?.trim() ?? '',
        destIata,
        input.dest_city?.trim() ?? '',
        input.route_type ?? 'domestic',
        departureAt,
        input.arrival_at?.trim() || null,
        input.terminal?.trim() || null,
        input.gate?.trim() || null,
        input.bag_drop_area?.trim() || null,
        input.boarding_zone?.trim() || null,
        input.seat?.trim() || null,
        input.cabin?.trim() || null,
        input.confirmation_code?.trim() || null,
        input.e_ticket?.trim() || null,
        input.has_checked_bag ? 1 : 0,
        JSON.stringify(fastTrack),
        input.pace ?? 'balanced',
        Math.max(0, Math.round(input.lounge_minutes ?? 0)),
        Math.max(0, Math.round(input.transit_minutes ?? 30)),
        input.departure_from ?? 'home',
        input.departure_from_label?.trim() || null,
        input.transport_mode ?? 'rideshare',
        input.notes ?? '',
        now,
        now,
      );

    return this.getFlight(id)!;
  }

  updateFlight(id: string, patch: UpdateFlightInput): FlightRecord {
    const existing = this.getFlight(id);
    if (!existing) {
      throw new NotFoundError(`Flight ${id} not found`);
    }
    const nextFlightNum =
      patch.flight_number !== undefined
        ? patch.flight_number.trim().toUpperCase().replace(/\s+/g, '') || existing.flight_number
        : existing.flight_number;
    const carrierMatch = /^([A-Z0-9]{2})/.exec(nextFlightNum);
    const nextCarrierCode =
      patch.carrier_code !== undefined
        ? patch.carrier_code.trim().toUpperCase() || carrierMatch?.[1] || existing.carrier_code
        : patch.flight_number !== undefined
          ? carrierMatch?.[1] || existing.carrier_code
          : existing.carrier_code;
    const nextFastTrack: FlightFastTrackProfile =
      patch.fast_track !== undefined
        ? {
            precheck: Boolean(patch.fast_track.precheck),
            global_entry: Boolean(patch.fast_track.global_entry),
            clear: Boolean(patch.fast_track.clear),
            priority: Boolean(patch.fast_track.priority),
          }
        : existing.fast_track;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE flights SET
          flight_number = ?, carrier_code = ?, carrier_name = ?, origin_iata = ?, origin_city = ?,
          dest_iata = ?, dest_city = ?, route_type = ?, departure_at = ?, arrival_at = ?,
          terminal = ?, gate = ?, bag_drop_area = ?, boarding_zone = ?, seat = ?, cabin = ?,
          confirmation_code = ?, e_ticket = ?, has_checked_bag = ?, fast_track_json = ?,
          pace = ?, lounge_minutes = ?, transit_minutes = ?,
          departure_from = ?, departure_from_label = ?, transport_mode = ?,
          notes = ?, updated_at = ?
        WHERE id = ?`,
      )
      .run(
        nextFlightNum,
        nextCarrierCode,
        patch.carrier_name !== undefined ? patch.carrier_name.trim() : existing.carrier_name,
        patch.origin_iata !== undefined
          ? patch.origin_iata.trim().toUpperCase() || existing.origin_iata
          : existing.origin_iata,
        patch.origin_city !== undefined ? patch.origin_city.trim() : existing.origin_city,
        patch.dest_iata !== undefined
          ? patch.dest_iata.trim().toUpperCase() || existing.dest_iata
          : existing.dest_iata,
        patch.dest_city !== undefined ? patch.dest_city.trim() : existing.dest_city,
        patch.route_type ?? existing.route_type,
        patch.departure_at !== undefined ? patch.departure_at.trim() || existing.departure_at : existing.departure_at,
        patch.arrival_at !== undefined ? patch.arrival_at?.trim() || null : existing.arrival_at,
        patch.terminal !== undefined ? patch.terminal?.trim() || null : existing.terminal,
        patch.gate !== undefined ? patch.gate?.trim() || null : existing.gate,
        patch.bag_drop_area !== undefined ? patch.bag_drop_area?.trim() || null : existing.bag_drop_area,
        patch.boarding_zone !== undefined ? patch.boarding_zone?.trim() || null : existing.boarding_zone,
        patch.seat !== undefined ? patch.seat?.trim() || null : existing.seat,
        patch.cabin !== undefined ? patch.cabin?.trim() || null : existing.cabin,
        patch.confirmation_code !== undefined ? patch.confirmation_code?.trim() || null : existing.confirmation_code,
        patch.e_ticket !== undefined ? patch.e_ticket?.trim() || null : existing.e_ticket,
        (patch.has_checked_bag !== undefined ? patch.has_checked_bag : existing.has_checked_bag) ? 1 : 0,
        JSON.stringify(nextFastTrack),
        patch.pace ?? existing.pace,
        patch.lounge_minutes !== undefined ? Math.max(0, Math.round(patch.lounge_minutes)) : existing.lounge_minutes,
        patch.transit_minutes !== undefined ? Math.max(0, Math.round(patch.transit_minutes)) : existing.transit_minutes,
        patch.departure_from ?? existing.departure_from,
        patch.departure_from_label !== undefined
          ? patch.departure_from_label?.trim() || null
          : existing.departure_from_label,
        patch.transport_mode ?? existing.transport_mode,
        patch.notes !== undefined ? patch.notes : existing.notes,
        now,
        id,
      );

    return this.getFlight(id)!;
  }

  deleteFlight(id: string): { deleted: boolean } {
    const info = this.db.prepare('DELETE FROM flights WHERE id = ?').run(id);
    if (info.changes === 0) {
      throw new NotFoundError(`Flight ${id} not found`);
    }
    return { deleted: true };
  }

  getFlightWaveCache(cacheKey: string, nowIso: string = new Date().toISOString()): FlightWaveSummary | null {
    const row = this.db
      .prepare('SELECT payload_json, expires_at FROM flight_wave_cache WHERE cache_key = ?')
      .get(cacheKey) as { payload_json: string; expires_at: string } | undefined;
    if (!row || row.expires_at <= nowIso) return null;
    try {
      const parsed = JSON.parse(row.payload_json) as FlightWaveSummary;
      return { ...parsed, cached: true };
    } catch {
      return null;
    }
  }

  setFlightWaveCache(cacheKey: string, summary: FlightWaveSummary, ttlSeconds: number): void {
    const nowMs = Date.now();
    const fetchedAt = summary.fetched_at || new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
    this.db
      .prepare(
        `INSERT INTO flight_wave_cache (
          cache_key, airport_iata, window_start, window_end, provider, payload_json, fetched_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
          provider = excluded.provider,
          payload_json = excluded.payload_json,
          fetched_at = excluded.fetched_at,
          expires_at = excluded.expires_at`,
      )
      .run(
        cacheKey,
        summary.airport_iata,
        summary.window_start,
        summary.window_end,
        summary.provider,
        JSON.stringify({ ...summary, cached: false }),
        fetchedAt,
        expiresAt,
      );
  }

  private mapAirportSpotRow(row: Record<string, unknown>): AirportSpotRecord {
    let meals: AirportMealWindow[] = ['any'];
    try {
      const parsed = JSON.parse(String(row.meals_json ?? '["any"]')) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        meals = parsed.map((m) => String(m) as AirportMealWindow);
      }
    } catch {
      meals = ['any'];
    }
    const paceRaw = String(row.pace ?? 'medium');
    const pace: AirportSpotPace =
      paceRaw === 'fast' || paceRaw === 'sitdown' ? paceRaw : 'medium';
    return {
      id: String(row.id),
      airport_iata: String(row.airport_iata),
      name: String(row.name),
      concourse: row.concourse ? String(row.concourse) : null,
      gate_hint: row.gate_hint ? String(row.gate_hint) : null,
      meals,
      min_minutes: Number(row.min_minutes ?? 20),
      max_minutes: row.max_minutes !== null && row.max_minutes !== undefined ? Number(row.max_minutes) : null,
      pace,
      priority: Number(row.priority ?? 50),
      notes: String(row.notes ?? ''),
      maps_query: row.maps_query ? String(row.maps_query) : null,
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  listAirportSpots(airportIata?: string): AirportSpotRecord[] {
    const iata = airportIata?.trim().toUpperCase();
    const rows = iata
      ? (this.db
          .prepare('SELECT * FROM airport_spots WHERE airport_iata = ? ORDER BY priority DESC, name ASC')
          .all(iata) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM airport_spots ORDER BY airport_iata ASC, priority DESC, name ASC')
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapAirportSpotRow(r));
  }

  getAirportSpot(id: string): AirportSpotRecord | null {
    const row = this.db.prepare('SELECT * FROM airport_spots WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAirportSpotRow(row) : null;
  }

  createAirportSpot(input: CreateAirportSpotInput): AirportSpotRecord {
    const iata = input.airport_iata.trim().toUpperCase();
    const name = input.name.trim();
    if (!iata || !name) {
      throw new StoreError('airport_iata and name are required', 400, 'VALIDATION_ERROR');
    }
    const id = input.id?.trim() || `spot_${crypto.randomBytes(5).toString('hex')}`;
    const now = new Date().toISOString();
    const meals = input.meals && input.meals.length > 0 ? input.meals : (['any'] as AirportMealWindow[]);
    this.db
      .prepare(
        `INSERT INTO airport_spots (
          id, airport_iata, name, concourse, gate_hint, meals_json, min_minutes, max_minutes,
          pace, priority, notes, maps_query, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        iata,
        name,
        input.concourse?.trim() || null,
        input.gate_hint?.trim() || null,
        JSON.stringify(meals),
        Math.max(0, Math.round(input.min_minutes ?? 20)),
        input.max_minutes !== undefined && input.max_minutes !== null
          ? Math.max(0, Math.round(input.max_minutes))
          : null,
        input.pace ?? 'medium',
        Math.round(input.priority ?? 50),
        input.notes ?? '',
        input.maps_query?.trim() || null,
        now,
        now,
      );
    return this.getAirportSpot(id)!;
  }

  updateAirportSpot(id: string, patch: UpdateAirportSpotInput): AirportSpotRecord {
    const existing = this.getAirportSpot(id);
    if (!existing) throw new NotFoundError(`Airport spot ${id} not found`);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE airport_spots SET
          airport_iata = ?, name = ?, concourse = ?, gate_hint = ?, meals_json = ?,
          min_minutes = ?, max_minutes = ?, pace = ?, priority = ?, notes = ?,
          maps_query = ?, updated_at = ?
        WHERE id = ?`,
      )
      .run(
        patch.airport_iata !== undefined
          ? patch.airport_iata.trim().toUpperCase() || existing.airport_iata
          : existing.airport_iata,
        patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
        patch.concourse !== undefined ? patch.concourse?.trim() || null : existing.concourse,
        patch.gate_hint !== undefined ? patch.gate_hint?.trim() || null : existing.gate_hint,
        JSON.stringify(patch.meals && patch.meals.length > 0 ? patch.meals : existing.meals),
        patch.min_minutes !== undefined ? Math.max(0, Math.round(patch.min_minutes)) : existing.min_minutes,
        patch.max_minutes !== undefined
          ? patch.max_minutes !== null
            ? Math.max(0, Math.round(patch.max_minutes))
            : null
          : existing.max_minutes,
        patch.pace ?? existing.pace,
        patch.priority !== undefined ? Math.round(patch.priority) : existing.priority,
        patch.notes !== undefined ? patch.notes : existing.notes,
        patch.maps_query !== undefined ? patch.maps_query?.trim() || null : existing.maps_query,
        now,
        id,
      );
    return this.getAirportSpot(id)!;
  }

  deleteAirportSpot(id: string): { deleted: boolean } {
    const info = this.db.prepare('DELETE FROM airport_spots WHERE id = ?').run(id);
    if (info.changes === 0) throw new NotFoundError(`Airport spot ${id} not found`);
    return { deleted: true };
  }
}
