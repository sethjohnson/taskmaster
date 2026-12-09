import { isTaskAvailable, isTaskOverdue } from '../../../src/shared/dates.ts';
import {
  DEFAULT_AUTO_CHECK_TIMEOUT_HOURS,
  getVisibleAutoCheckItems,
} from '../../../src/shared/autoCheck.ts';
import { reloadBanner } from '../reloadBanner.ts';
import type {
  AreaKind,
  AreaRecord,
  ChecklistItem,
  ChecklistItemInput,
  CompleteTaskInput,
  CreateTaskInput,
  HandoffInput,
  ReplanTaskInput,
  SyncDelta,
  SyncResponse,
  TaskView,
  UnpackStepInput,
  UpdateTaskInput,
} from '../../../src/shared/types.ts';
import {
  idbDeleteTask,
  idbEnqueueOutbox,
  idbGetAllTasks,
  idbGetMeta,
  idbGetOutbox,
  idbRemoveOutbox,
  idbReplaceTasks,
  idbSetMeta,
  idbUpsertTask,
  type OutboxMutation,
} from './idb.ts';

function materializeOptimisticChecklist(
  taskId: string,
  items: Array<string | ChecklistItemInput>,
  nowIso: string,
): ChecklistItem[] {
  const keyToId = new Map<string, string>();
  const prelim = items.map((raw, idx) => {
    const input: ChecklistItemInput = typeof raw === 'string' ? { label: raw } : raw;
    const id = input.id?.trim() || makeClientId('chk');
    if (input.key?.trim()) keyToId.set(input.key.trim(), id);
    return { input, id, idx };
  });
  return prelim.map(({ input, id, idx }) => ({
    id,
    task_id: taskId,
    label: input.label.trim(),
    checked: Boolean(input.checked || (input.kind === 'decision' && input.selected_option)),
    position: input.position ?? idx,
    kind: input.kind === 'decision' ? 'decision' : 'step',
    options: input.kind === 'decision' ? input.options ?? null : undefined,
    selected_option: input.kind === 'decision' ? input.selected_option ?? null : undefined,
    when_decision_id: input.when_decision_key
      ? keyToId.get(input.when_decision_key.trim()) ?? null
      : input.when_decision_id ?? null,
    when_option: input.when_option ?? null,
    links: input.links && input.links.length > 0 ? input.links : undefined,
    auto_check: input.auto_check ?? undefined,
    created_at: nowIso,
    updated_at: nowIso,
  }));
}

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'auth_required' | 'error';

export interface ExtPushSummary {
  pending: number;
  failed: number;
  last_error: string | null;
}

export interface EngineSnapshot {
  tasks: TaskView[];
  areas: AreaRecord[];
  extPush: ExtPushSummary;
  outboxCount: number;
  lastSeq: number;
  status: SyncStatus;
  errorMessage: string | null;
  bearerToken: string;
}

function makeClientId(prefix = 'mut'): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export class SyncEngine {
  private tasksMap = new Map<string, TaskView>();
  private areas: AreaRecord[] = [];
  private extPush: ExtPushSummary = { pending: 0, failed: 0, last_error: null };
  private outboxCount = 0;
  private lastSeq = 0;
  private status: SyncStatus = navigator.onLine ? 'idle' : 'offline';
  private errorMessage: string | null = null;
  private bearerToken = '';
  private eventSource: EventSource | null = null;
  private pollTimer: number | null = null;
  private flushInFlight: Promise<void> | null = null;
  private listeners = new Set<(snap: EngineSnapshot) => void>();

  subscribe(fn: (snap: EngineSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.getSnapshot());
    return () => {
      this.listeners.delete(fn);
    };
  }

  getSnapshot(): EngineSnapshot {
    return {
      tasks: Array.from(this.tasksMap.values()).sort((a, b) => b.priority - a.priority || a.num - b.num),
      areas: this.areas,
      extPush: this.extPush,
      outboxCount: this.outboxCount,
      lastSeq: this.lastSeq,
      status: this.status,
      errorMessage: this.errorMessage,
      bearerToken: this.bearerToken,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const fn of this.listeners) fn(snap);
  }

  async init(): Promise<void> {
    const [cachedTasks, cachedAreas, outbox, savedSeq, savedToken] = await Promise.all([
      idbGetAllTasks(),
      idbGetMeta<AreaRecord[]>('areas'),
      idbGetOutbox(),
      idbGetMeta<number>('last_seq'),
      idbGetMeta<string>('bearer_token'),
    ]);

    for (const t of cachedTasks) {
      this.tasksMap.set(t.id, t);
    }
    this.areas = cachedAreas ?? [];
    this.outboxCount = outbox.length;
    this.lastSeq = savedSeq ?? 0;
    this.bearerToken = savedToken ?? '';
    this.emit();

    window.addEventListener('online', () => {
      this.status = 'idle';
      void this.syncNow();
    });
    window.addEventListener('offline', () => {
      this.status = 'offline';
      this.emit();
    });

    await this.syncNow();
    this.connectRealtime();
  }

  async setBearerToken(token: string): Promise<void> {
    this.bearerToken = token.trim();
    await idbSetMeta('bearer_token', this.bearerToken);
    this.status = navigator.onLine ? 'idle' : 'offline';
    this.errorMessage = null;
    this.emit();
    await this.syncNow();
    this.connectRealtime();
  }

  private async apiFetch<T>(method: string, route: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.bearerToken) {
      headers.Authorization = `Bearer ${this.bearerToken}`;
    }
    const res = await fetch(route, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      throw new AuthRequiredError();
    }
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new ApiRequestError(String(data.error ?? `HTTP ${res.status}`), res.status);
    }
    return data as T;
  }

  private connectRealtime(): void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    if (this.bearerToken) {
      this.pollTimer = window.setInterval(() => {
        if (navigator.onLine && this.status !== 'auth_required') {
          void this.pullDeltas();
        }
      }, 5000);
      return;
    }

    const es = new EventSource('/api/events');
    es.addEventListener('hello', (ev) => {
      try {
        const hello = JSON.parse((ev as MessageEvent).data) as { build?: number | string };
        if (hello.build) reloadBanner.notifyBuild(hello.build);
      } catch {
        // ignore malformed frames
      }
    });
    es.addEventListener('delta', (ev) => {
      try {
        const delta = JSON.parse((ev as MessageEvent).data) as SyncDelta;
        void this.applyDeltas([delta], delta.seq);
      } catch {
        // ignore malformed frames
      }
    });
    es.onerror = () => {
      if (!navigator.onLine) {
        this.status = 'offline';
        this.emit();
      }
    };
    this.eventSource = es;
  }

  async syncNow(forceFull = false): Promise<void> {
    if (!navigator.onLine) {
      this.status = 'offline';
      this.emit();
      return;
    }
    if (this.flushInFlight) return this.flushInFlight;

    this.flushInFlight = (async () => {
      this.status = 'syncing';
      this.errorMessage = null;
      this.emit();

      try {
        await this.flushOutbox();
        const uiVer = await idbGetMeta<string>('ui_version');
        if (
          forceFull ||
          uiVer !== '1.1' ||
          this.lastSeq === 0 ||
          this.tasksMap.size === 0 ||
          this.areas.length === 0
        ) {
          await this.fullRefresh();
          await idbSetMeta('ui_version', '1.1');
        } else {
          await this.pullDeltas();
        }
        this.status = 'idle';
      } catch (err) {
        if (err instanceof AuthRequiredError) {
          this.status = 'auth_required';
          this.errorMessage = 'Enter a Bearer token or open via Tailscale Serve.';
        } else if (err instanceof TypeError || !navigator.onLine) {
          this.status = 'offline';
        } else {
          this.status = 'error';
          this.errorMessage = err instanceof Error ? err.message : String(err);
        }
      } finally {
        this.flushInFlight = null;
        this.emit();
      }
    })();

    return this.flushInFlight;
  }

  private async fullRefresh(): Promise<void> {
    const res = await this.apiFetch<{
      tasks: TaskView[];
      areas?: AreaRecord[];
      ext_push?: ExtPushSummary;
      latest_seq: number;
    }>('GET', '/api/tasks?view=all');
    this.tasksMap.clear();
    for (const t of res.tasks) {
      this.tasksMap.set(t.id, t);
    }
    if (res.areas) {
      this.areas = res.areas;
      await idbSetMeta('areas', this.areas);
    }
    if (res.ext_push) {
      this.extPush = res.ext_push;
    }
    this.lastSeq = res.latest_seq;
    await Promise.all([idbReplaceTasks(res.tasks), idbSetMeta('last_seq', this.lastSeq)]);
  }

  private async pullDeltas(): Promise<void> {
    const [res, syncStatus] = await Promise.all([
      this.apiFetch<SyncResponse>('GET', `/api/sync?since_seq=${this.lastSeq}`),
      this.apiFetch<{ latest_seq: number; ext_push: ExtPushSummary }>('GET', '/api/sync/status'),
    ]);
    this.extPush = syncStatus.ext_push;
    if (res.deltas.length > 0) {
      await this.applyDeltas(res.deltas, res.latest_seq);
    } else if (res.latest_seq > this.lastSeq) {
      this.lastSeq = res.latest_seq;
      await idbSetMeta('last_seq', this.lastSeq);
      this.emit();
    } else {
      this.emit();
    }
  }

  private async applyDeltas(deltas: SyncDelta[], latestSeq: number): Promise<void> {
    for (const d of deltas) {
      if (d.entity_type === 'task') {
        if (d.op === 'delete') {
          this.tasksMap.delete(d.entity_id);
          await idbDeleteTask(d.entity_id);
        } else {
          const task = d.payload as unknown as TaskView;
          this.tasksMap.set(task.id, task);
          await idbUpsertTask(task);
        }
      }
      if (d.seq > this.lastSeq) {
        this.lastSeq = d.seq;
      }
    }
    if (latestSeq > this.lastSeq) {
      this.lastSeq = latestSeq;
    }
    await idbSetMeta('last_seq', this.lastSeq);
    this.emit();
  }

  private async flushOutbox(): Promise<void> {
    const items = await idbGetOutbox();
    this.outboxCount = items.length;
    for (const item of items) {
      try {
        const res = await this.apiFetch<{ task?: TaskView; next_occurrence?: TaskView | null }>(
          item.method,
          item.route,
          item.body,
        );
        if (res.task) {
          this.tasksMap.set(res.task.id, res.task);
          await idbUpsertTask(res.task);
        }
        if (res.next_occurrence) {
          this.tasksMap.set(res.next_occurrence.id, res.next_occurrence);
          await idbUpsertTask(res.next_occurrence);
        }
        await idbRemoveOutbox(item.client_mutation_id);
        this.outboxCount = Math.max(0, this.outboxCount - 1);
      } catch (err) {
        if (err instanceof ApiRequestError && err.status >= 400 && err.status < 500 && err.status !== 401) {
          await idbRemoveOutbox(item.client_mutation_id);
          this.outboxCount = Math.max(0, this.outboxCount - 1);
          this.errorMessage = err.message;
        } else {
          throw err;
        }
      }
    }
  }

  private async queueMutation(mutation: OutboxMutation): Promise<void> {
    await idbEnqueueOutbox(mutation);
    this.outboxCount += 1;
    this.emit();
    if (navigator.onLine) {
      await this.syncNow();
    } else {
      this.status = 'offline';
      this.emit();
    }
  }

  async createTask(input: CreateTaskInput): Promise<TaskView> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const localId = input.id ?? makeClientId('tm');
    const maxNum = Array.from(this.tasksMap.values()).reduce((m, t) => Math.max(m, t.num), 0);
    const cleanArea = input.area && input.area !== 'inbox' ? input.area : null;
    const optimistic: TaskView = {
      id: localId,
      num: maxNum + 1,
      source_kind: input.source_kind ?? 'local',
      external_ref: input.external_ref ?? null,
      ext_updated_at: null,
      ext_snapshot_json: null,
      parent_id: input.parent_id ?? null,
      title: input.title,
      notes: input.notes ?? '',
      area: cleanArea,
      component: input.component ?? null,
      tags: input.tags ?? [],
      is_list: Boolean(input.is_list || cleanArea === 'errands'),
      status: input.status ?? (input.defer_at && !isTaskAvailable(input.defer_at, nowIso) ? 'deferred' : 'triage'),
      owner_type: input.owner_type ?? 'human',
      assignee: input.assignee ?? null,
      size: input.size ?? null,
      priority: input.priority ?? 0,
      defer_at: input.defer_at ?? null,
      planned_for: input.planned_for ?? null,
      day_slot: input.day_slot ?? null,
      deadline_at: input.deadline_at ?? null,
      rrule: input.rrule ?? null,
      recurrence_mode: input.recurrence_mode ?? null,
      done_when: input.done_when ?? null,
      links: input.links ?? [],
      rev: 1,
      created_at: nowIso,
      updated_at: nowIso,
      closed_at: null,
      checklist: materializeOptimisticChecklist(localId, input.checklist ?? [], nowIso),
      blocked_by: input.blocked_by ?? [],
      blocking: [],
      lease: null,
      is_overdue: isTaskOverdue({ deadline_at: input.deadline_at ?? null, status: input.status ?? 'triage' }, nowIso),
      is_available: isTaskAvailable(input.defer_at ?? null, nowIso),
    };

    this.tasksMap.set(localId, optimistic);
    await idbUpsertTask(optimistic);

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: '/api/tasks',
      body: { ...input, id: localId, client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
    return this.tasksMap.get(localId) ?? optimistic;
  }

  async captureQuick(text: string, url?: string): Promise<TaskView> {
    const clientMutationId = makeClientId('mut');
    const nowIso = new Date().toISOString();
    const tempId = makeClientId('tm');
    const maxNum = Array.from(this.tasksMap.values()).reduce((m, t) => Math.max(m, t.num), 0);
    const optimistic: TaskView = {
      id: tempId,
      num: maxNum + 1,
      source_kind: 'local',
      external_ref: null,
      ext_updated_at: null,
      ext_snapshot_json: null,
      parent_id: null,
      title: text.trim(),
      notes: '',
      area: null,
      component: null,
      tags: [],
      is_list: false,
      status: 'triage',
      owner_type: 'human',
      assignee: null,
      size: null,
      priority: 0,
      defer_at: null,
      planned_for: null,
      day_slot: null,
      deadline_at: null,
      rrule: null,
      recurrence_mode: null,
      done_when: null,
      links: url ? [{ label: 'Source', url, kind: 'url' }] : [],
      rev: 1,
      created_at: nowIso,
      updated_at: nowIso,
      closed_at: null,
      checklist: [],
      blocked_by: [],
      blocking: [],
      lease: null,
      is_overdue: false,
      is_available: true,
    };
    this.tasksMap.set(tempId, optimistic);
    await idbUpsertTask(optimistic);

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: '/api/capture',
      body: { id: tempId, text, url, client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
    return this.tasksMap.get(tempId) ?? optimistic;
  }

  async updateTask(taskId: string, patch: UpdateTaskInput): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    if (existing) {
      const { checklist: patchChecklist, ...restPatch } = patch;
      const updated: TaskView = {
        ...existing,
        ...restPatch,
        checklist:
          patchChecklist !== undefined
            ? materializeOptimisticChecklist(taskId, patchChecklist, nowIso)
            : existing.checklist,
        updated_at: nowIso,
        rev: existing.rev + 1,
        is_available: isTaskAvailable(patch.defer_at !== undefined ? patch.defer_at : existing.defer_at, nowIso),
        is_overdue: isTaskOverdue(
          {
            deadline_at: patch.deadline_at !== undefined ? patch.deadline_at : existing.deadline_at,
            status: patch.status ?? existing.status,
          },
          nowIso,
        ),
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'PATCH',
      route: `/api/tasks/${encodeURIComponent(taskId)}`,
      body: { ...patch, client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async completeTask(taskId: string, input: CompleteTaskInput = {}): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    if (existing) {
      const updated: TaskView = {
        ...existing,
        status: input.status ?? 'done',
        closed_at: nowIso,
        updated_at: nowIso,
        is_overdue: false,
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: `/api/tasks/${encodeURIComponent(taskId)}/complete`,
      body: { ...input, client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async reopenTask(taskId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    if (existing) {
      const updated: TaskView = {
        ...existing,
        status: 'ready',
        closed_at: null,
        updated_at: nowIso,
        is_overdue: isTaskOverdue({ deadline_at: existing.deadline_at, status: 'ready' }, nowIso),
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: `/api/tasks/${encodeURIComponent(taskId)}/reopen`,
      body: { status: 'ready', client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async handoffTask(taskId: string, input: HandoffInput): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    if (existing) {
      const updated: TaskView = {
        ...existing,
        status: input.to === 'human' ? 'waiting_on_human' : 'waiting_on_agent',
        assignee: input.assignee ?? (input.to === 'human' ? 'human' : existing.assignee),
        lease: null,
        updated_at: nowIso,
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: `/api/tasks/${encodeURIComponent(taskId)}/handoff`,
      body: { ...input, client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async toggleChecklistItem(taskId: string, item: ChecklistItem): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    const nextChecked = !item.checked;
    if (existing) {
      const updated: TaskView = {
        ...existing,
        checklist: existing.checklist.map((c) => (c.id === item.id ? { ...c, checked: nextChecked } : c)),
        updated_at: nowIso,
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'PATCH',
      route: `/api/checklists/${encodeURIComponent(item.id)}`,
      body: { checked: nextChecked, client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async selectDecisionOption(
    taskId: string,
    item: ChecklistItem,
    optionKey: string | null,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    const nextSelected = optionKey && optionKey.trim() ? optionKey.trim() : null;
    const nextChecked = nextSelected !== null;
    if (existing) {
      const updated: TaskView = {
        ...existing,
        checklist: existing.checklist.map((c) =>
          c.id === item.id
            ? { ...c, selected_option: nextSelected, checked: nextChecked, updated_at: nowIso }
            : c,
        ),
        updated_at: nowIso,
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'PATCH',
      route: `/api/checklists/${encodeURIComponent(item.id)}`,
      body: { selected_option: nextSelected, client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async addChecklistItem(taskId: string, label: string): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    if (existing) {
      const tempItem: ChecklistItem = {
        id: makeClientId('chk'),
        task_id: taskId,
        label: label.trim(),
        checked: false,
        position: existing.checklist.length,
        created_at: nowIso,
        updated_at: nowIso,
      };
      const updated: TaskView = {
        ...existing,
        checklist: [...existing.checklist, tempItem],
        updated_at: nowIso,
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: `/api/tasks/${encodeURIComponent(taskId)}/checklists`,
      body: { label: label.trim(), client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async upsertArea(input: { key: string; label: string; kind: AreaKind }): Promise<AreaRecord> {
    const res = await this.apiFetch<{ area: AreaRecord }>('POST', '/api/areas', input);
    await this.syncNow(true);
    return res.area;
  }

  async createShortcutToken(label: string): Promise<{ id: string; token: string }> {
    return this.apiFetch<{ id: string; token: string }>('POST', '/api/tokens', {
      label,
      actor: 'human',
      scopes: ['read', 'write'],
    });
  }

  async syncGitHub(): Promise<{
    created: number;
    updated: number;
    unchanged: number;
    pushed?: { processed: number; failed: number };
  }> {
    const res = await this.apiFetch<{
      created: number;
      updated: number;
      unchanged: number;
      pushed?: { processed: number; failed: number };
    }>('POST', '/api/sync/github', {});
    await this.syncNow(true);
    return res;
  }

  async softFinishTask(
    taskId: string,
    options?: { item_id?: string; timeout_hours?: number },
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    if (existing) {
      const visibleAuto = getVisibleAutoCheckItems(existing.checklist).filter((i) => !i.checked);
      const target = options?.item_id
        ? visibleAuto.find((i) => i.id === options.item_id)
        : visibleAuto[0];
      const hrs =
        options?.timeout_hours ??
        target?.auto_check?.timeout_hours ??
        DEFAULT_AUTO_CHECK_TIMEOUT_HOURS;
      const expiresAt = new Date(Date.now() + hrs * 3_600_000).toISOString();
      const updated: TaskView = {
        ...existing,
        status: 'deferred',
        defer_at: expiresAt,
        is_available: false,
        updated_at: nowIso,
        checklist: existing.checklist.map((c) =>
          target && c.id === target.id && c.auto_check
            ? {
                ...c,
                auto_check: {
                  ...c.auto_check,
                  timeout_hours: hrs,
                  armed_at: nowIso,
                  expires_at: expiresAt,
                  timed_out_at: null,
                  matched_at: null,
                  matched_proof: null,
                },
                updated_at: nowIso,
              }
            : c,
        ),
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: `/api/tasks/${encodeURIComponent(taskId)}/soft-finish`,
      body: {
        item_id: options?.item_id,
        timeout_hours: options?.timeout_hours,
        client_mutation_id: clientMutationId,
      },
      created_at: nowIso,
    });
  }

  async wakeSoftFinishedTask(taskId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    const clientMutationId = makeClientId('mut');
    const existing = this.tasksMap.get(taskId);
    if (existing) {
      const updated: TaskView = {
        ...existing,
        status: 'ready',
        defer_at: null,
        is_available: true,
        updated_at: nowIso,
        checklist: existing.checklist.map((c) =>
          c.auto_check && (c.auto_check.armed_at || c.auto_check.expires_at)
            ? {
                ...c,
                auto_check: { ...c.auto_check, armed_at: null, expires_at: null },
                updated_at: nowIso,
              }
            : c,
        ),
      };
      this.tasksMap.set(taskId, updated);
      await idbUpsertTask(updated);
    }

    await this.queueMutation({
      client_mutation_id: clientMutationId,
      method: 'POST',
      route: `/api/tasks/${encodeURIComponent(taskId)}/wake`,
      body: { client_mutation_id: clientMutationId },
      created_at: nowIso,
    });
  }

  async verifyGmail(taskRef?: string): Promise<{
    checked_rules: number;
    checked_steps?: number;
    matched: number;
    task?: TaskView;
  }> {
    const res = await this.apiFetch<{
      checked_rules: number;
      checked_steps?: number;
      matched: number;
      task?: TaskView;
    }>('POST', '/api/verify/gmail', taskRef ? { task_ref: taskRef } : {});
    if (res.task) {
      this.tasksMap.set(res.task.id, res.task);
      await idbUpsertTask(res.task);
      this.emit();
    } else {
      await this.syncNow();
    }
    return res;
  }

  async getDiscordSessions(taskRef?: string, query?: string): Promise<DiscordSessionsPayload> {
    const qs = new URLSearchParams();
    if (taskRef) qs.set('task_ref', taskRef);
    if (query) qs.set('q', query);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.apiFetch<DiscordSessionsPayload>('GET', `/api/discord/sessions${suffix}`);
  }

  async linkDiscordSession(
    taskId: string,
    payload: { session_id?: string; thread_id?: string; thread_url?: string; label?: string },
  ): Promise<{ task: TaskView; threadId: string | null; threadUrl: string }> {
    const res = await this.apiFetch<{ task: TaskView; threadId: string | null; threadUrl: string }>(
      'POST',
      `/api/tasks/${encodeURIComponent(taskId)}/discord/link`,
      payload,
    );
    this.tasksMap.set(res.task.id, res.task);
    await idbUpsertTask(res.task);
    this.emit();
    return res;
  }

  async startDiscordConversation(
    taskId: string,
    payload: {
      title?: string;
      workspace?: string;
      profile?: string;
      prompt?: string;
      send_brief?: boolean;
    },
  ): Promise<{ task: TaskView; sessionId: string; threadId: string; threadUrl: string }> {
    const res = await this.apiFetch<{
      task: TaskView;
      sessionId: string;
      threadId: string;
      threadUrl: string;
    }>('POST', `/api/tasks/${encodeURIComponent(taskId)}/discord/start`, payload);
    this.tasksMap.set(res.task.id, res.task);
    await idbUpsertTask(res.task);
    this.emit();
    return res;
  }

  async unlinkDiscordLink(taskId: string, url: string): Promise<TaskView> {
    const res = await this.apiFetch<{ task: TaskView }>(
      'POST',
      `/api/tasks/${encodeURIComponent(taskId)}/discord/unlink`,
      { url },
    );
    this.tasksMap.set(res.task.id, res.task);
    await idbUpsertTask(res.task);
    this.emit();
    return res.task;
  }

  async unpackChecklistItem(
    itemId: string,
    input: UnpackStepInput,
  ): Promise<{ parent: TaskView; child: TaskView }> {
    const res = await this.apiFetch<{ parent: TaskView; child: TaskView }>(
      'POST',
      `/api/checklists/${encodeURIComponent(itemId)}/unpack`,
      {
        ...input,
        client_mutation_id: input.client_mutation_id ?? makeClientId('mut'),
      },
    );
    this.tasksMap.set(res.parent.id, res.parent);
    this.tasksMap.set(res.child.id, res.child);
    await idbUpsertTask(res.parent);
    await idbUpsertTask(res.child);
    this.emit();
    return res;
  }

  async replanTask(taskId: string, input: ReplanTaskInput): Promise<TaskView> {
    const res = await this.apiFetch<{ task: TaskView }>(
      'POST',
      `/api/tasks/${encodeURIComponent(taskId)}/replan`,
      input,
    );
    this.tasksMap.set(res.task.id, res.task);
    await idbUpsertTask(res.task);
    this.emit();
    return res.task;
  }

  async foldBackTask(
    childId: string,
    preserveNotes = true,
  ): Promise<{ parent: TaskView; deleted_child_id: string }> {
    const res = await this.apiFetch<{ parent: TaskView; deleted_child_id: string }>(
      'POST',
      `/api/tasks/${encodeURIComponent(childId)}/fold-back`,
      {
        preserve_notes: preserveNotes,
        client_mutation_id: makeClientId('mut'),
      },
    );
    this.tasksMap.delete(res.deleted_child_id);
    this.tasksMap.set(res.parent.id, res.parent);
    await idbDeleteTask(res.deleted_child_id);
    await idbUpsertTask(res.parent);
    this.emit();
    return res;
  }

  async foldFromToday(taskId: string): Promise<void> {
    await this.updateTask(taskId, { planned_for: null, day_slot: null });
  }
}

export interface DiscordSessionOption {
  agentName: string;
  agentLabel: string;
  sessionId: string;
  title: string;
  cwd: string;
  project: string;
  updatedMs: number;
  existingThreadId: string | null;
  threadUrl: string | null;
  matchScore: number;
}

export interface DiscordProfileOption {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  agent: string;
  pool: string;
  when: string;
  isDefault: boolean;
}

export interface DiscordSessionsPayload {
  ok: true;
  guildId: string | null;
  sessions: DiscordSessionOption[];
  profiles: DiscordProfileOption[];
  defaultProfile: string;
  workspaces: Array<{ path: string; label: string }>;
  suggestedWorkspace: string;
  suggestedProfile: string;
}

class AuthRequiredError extends Error {}
class ApiRequestError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
