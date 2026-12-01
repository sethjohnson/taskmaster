import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  computeNextOccurrenceDates,
  isTaskAvailable,
  isTaskForToday,
  isTaskOverdue,
  toLocalDateKey,
} from '../shared/dates.ts';
import {
  TERMINAL_STATUSES,
  type AgentLease,
  type AreaKind,
  type AreaRecord,
  type ChecklistItem,
  type ClaimTaskInput,
  type CompleteTaskInput,
  type CreateTaskInput,
  type ExtPushQueueItem,
  type HandoffInput,
  type ListFilter,
  type SyncDelta,
  type SyncResponse,
  type TaskEvent,
  type TaskLink,
  type TaskRecord,
  type TaskStatus,
  type TaskView,
  type UpdateTaskInput,
} from '../shared/types.ts';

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
  created_at: string;
  updated_at: string;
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
  return {
    id: row.id,
    task_id: row.task_id,
    label: row.label,
    checked: Boolean(row.checked),
    position: Number(row.position),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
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

    return {
      ...base,
      checklist: checklistRows.map(mapChecklistRow),
      blocked_by: blockedByRows.map((r) => r.blocked_by_id),
      blocking: blockingRows.map((r) => r.task_id),
      lease: leaseRow ? mapLeaseRow(leaseRow) : null,
      is_overdue: isTaskOverdue(base, nowIso),
      is_available: isTaskAvailable(base.defer_at, nowIso),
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
      const actor = input.actor ?? 'human';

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
        input.checklist.forEach((label, idx) => {
          const itemId = generateId('chk');
          this.db
            .prepare(
              'INSERT INTO checklist_items (id, task_id, label, checked, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)',
            )
            .run(itemId, id, label.trim(), idx, nowIso, nowIso);
        });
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

      const actor = patch.actor ?? 'human';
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

      this.recordEvent(
        id,
        actor,
        'task_updated',
        { from_status: current.status, to_status: nextStatus, reason: patch.reason ?? null },
        nowIso,
      );

      const view = this.getTask(id, nowIso);
      this.recordDelta(pendingDeltas, 'task', id, 'upsert', view as unknown as Record<string, unknown>, nowIso);
      this.saveIdempotency(patch.client_mutation_id, view, nowIso);
      return view;
    });
  }

  deleteTask(ref: string, nowIso = new Date().toISOString()): { deleted: true; id: string } {
    return this.withTransaction((pendingDeltas) => {
      const id = this.resolveTaskId(ref);
      this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
      this.recordDelta(pendingDeltas, 'task', id, 'delete', { id }, nowIso);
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
          t.status === 'in_review',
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
          !hasOpenBlocker(t),
      );
    }

    if (view === 'today') {
      return hydrated.filter((t) => isTaskForToday(t, nowIso) && !hasOpenBlocker(t));
    }

    return hydrated;
  }

  addChecklistItem(
    taskRef: string,
    label: string,
    options?: { position?: number; client_mutation_id?: string },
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

      this.db
        .prepare(
          'INSERT INTO checklist_items (id, task_id, label, checked, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)',
        )
        .run(itemId, taskId, label.trim(), pos, nowIso, nowIso);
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
    patch: { label?: string; checked?: boolean; position?: number; client_mutation_id?: string },
    nowIso = new Date().toISOString(),
  ): ChecklistItem {
    return this.withTransaction((pendingDeltas) => {
      const cached = this.checkIdempotency<ChecklistItem>(patch.client_mutation_id);
      if (cached) return cached;

      const row = this.db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(itemId) as unknown as
        | RawChecklistRow
        | undefined;
      if (!row) throw new NotFoundError(`Checklist item ${itemId} not found`);

      this.db
        .prepare(
          'UPDATE checklist_items SET label = ?, checked = ?, position = ?, updated_at = ? WHERE id = ?',
        )
        .run(
          patch.label !== undefined ? patch.label.trim() : row.label,
          patch.checked !== undefined ? (patch.checked ? 1 : 0) : row.checked,
          patch.position ?? row.position,
          nowIso,
          itemId,
        );
      this.db
        .prepare('UPDATE tasks SET rev = rev + 1, updated_at = ? WHERE id = ?')
        .run(nowIso, row.task_id);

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
            ? 'human'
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
        input.actor ?? 'human',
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
      this.db.prepare('DELETE FROM agent_leases WHERE task_id = ?').run(id);
      this.db
        .prepare(
          "UPDATE tasks SET status = 'in_review', assignee = 'human', rev = rev + 1, updated_at = ? WHERE id = ?",
        )
        .run(nowIso, id);

      this.recordEvent(
        id,
        input.actor,
        'submitted_for_review',
        { proof: input.proof, note: input.note ?? null },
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
      const actor = input.actor ?? 'human';

      // Enforce closed-loop verification when an agent completes a task that specifies done_when
      const isHumanActor = actor === 'human' || actor.startsWith('human:');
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

          // Copy checklist items unchecked for next cycle
          const oldItems = this.db
            .prepare('SELECT label, position FROM checklist_items WHERE task_id = ? ORDER BY position ASC')
            .all(id) as unknown as Array<{ label: string; position: number }>;
          for (const item of oldItems) {
            this.db
              .prepare(
                'INSERT INTO checklist_items (id, task_id, label, checked, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)',
              )
              .run(generateId('chk'), nextId, item.label, item.position, nowIso, nowIso);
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
}
