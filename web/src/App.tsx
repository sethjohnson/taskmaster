import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_AUTO_CHECK_TIMEOUT_HOURS,
  isTaskSoftFinished,
} from '../../src/shared/autoCheck.ts';
import {
  isTaskForToday,
  isTaskInErrandsView,
  isTaskInReadyView,
  resolveApprovedStatus,
  resolveKeepOpenStatus,
  toLocalDateKey,
} from '../../src/shared/dates.ts';
import {
  TERMINAL_STATUSES,
  type CalendarEventRecord,
  type ChecklistItem,
  type FlightView,
  type OwnerType,
  type SourceKind,
  type TaskLink,
  type TaskView,
  type UnpackDetailLevel,
} from '../../src/shared/types.ts';
import { CalendarStrip } from './components/CalendarStrip.tsx';
import { CaptureModal, type CaptureDiscordChoice } from './components/CaptureModal.tsx';
import { CommandPalette, type PaletteAction } from './components/CommandPalette.tsx';
import { DiscordModal } from './components/DiscordModal.tsx';
import { EmailReaderModal } from './components/EmailReaderModal.tsx';
import { FiltersModal, type ScopeFilter } from './components/FiltersModal.tsx';
import { FlightsView } from './components/FlightsView.tsx';
import { MoreModal } from './components/MoreModal.tsx';
import { ParentCloseModal } from './components/ParentCloseModal.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { SkipModal } from './components/SkipModal.tsx';
import { StepRichLabel } from './components/StepLinkPills.tsx';
import { TaskModal } from './components/TaskModal.tsx';
import { TaskRow } from './components/TaskRow.tsx';
import { TemplatesModal } from './components/TemplatesModal.tsx';
import { applyColorMode, getColorMode } from './colorMode.ts';
import { useSurfaceInboxInViews, useSurfaceReviewInViews } from './inboxSurface.ts';
import { SyncEngine, type EngineSnapshot } from './sync/engine.ts';

type PrimaryViewKey = 'inbox' | 'today' | 'ready' | 'waiting' | 'errands' | 'projects';
type ViewKey = PrimaryViewKey | 'flights' | 'closed';

const SIDEBAR_NAV: Array<{ key: PrimaryViewKey; label: string; chord: string }> = [
  { key: 'inbox', label: 'Inbox', chord: 'G I' },
  { key: 'today', label: 'Today', chord: 'G T' },
  { key: 'ready', label: 'Ready', chord: 'G R' },
  { key: 'waiting', label: 'Waiting & Review', chord: 'G W' },
  { key: 'errands', label: 'Errands & Lists', chord: 'G E' },
  { key: 'projects', label: 'Projects', chord: 'G P' },
];

interface PendingUndoItem {
  id: string;
  taskId: string;
  label: string;
  timer: number;
  optimisticHidden?: boolean;
  commit: () => Promise<void>;
}

function loadViewScopes(): Record<string, ScopeFilter> {
  try {
    const raw = localStorage.getItem('tm_view_scopes');
    return raw ? (JSON.parse(raw) as Record<string, ScopeFilter>) : {};
  } catch {
    return {};
  }
}

export function App() {
  const engineRef = useRef<SyncEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SyncEngine();
  }
  const engine = engineRef.current;

  const [snap, setSnap] = useState<EngineSnapshot>(() => engine.getSnapshot());
  const [view, setView] = useState<ViewKey>('today');
  const [scopesByView, setScopesByView] = useState<Record<string, ScopeFilter>>(loadViewScopes);
  const [surfaceInboxInViews, setSurfaceInboxInViews] = useSurfaceInboxInViews();
  const [surfaceReviewInViews, setSurfaceReviewInViews] = useSurfaceReviewInViews();
  const [areaFilter, setAreaFilter] = useState<string | null>(null);
  const [componentFilter, setComponentFilter] = useState<string | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<'all' | OwnerType>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | SourceKind>('all');
  const [search, setSearch] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [hideDoneSteps, setHideDoneSteps] = useState(true);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [nowIso, setNowIso] = useState(() => new Date().toISOString());
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);

  const [captureOpen, setCaptureOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [discordModal, setDiscordModal] = useState<{ taskId: string; mode: 'new' | 'manage' } | null>(null);
  const [emailLink, setEmailLink] = useState<TaskLink | null>(null);
  const [skipTarget, setSkipTarget] = useState<TaskView | null>(null);
  const [parentCloseTarget, setParentCloseTarget] = useState<TaskView | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [pendingUndo, setPendingUndo] = useState<PendingUndoItem | null>(null);
  const [hiddenTaskIds, setHiddenTaskIds] = useState<Set<string>>(() => new Set());
  const [justCompletedIds, setJustCompletedIds] = useState<Set<string>>(() => new Set());
  const [pendingRemoteClose, setPendingRemoteClose] = useState<Record<string, number>>({});
  const [showCompletedToday, setShowCompletedToday] = useState(true);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEventRecord[]>([]);
  const [calendarSyncing, setCalendarSyncing] = useState(false);
  const [flightsSummary, setFlightsSummary] = useState<FlightView[]>([]);

  const fetchCalendarEvents = useCallback(async () => {
    try {
      const from = toLocalDateKey(nowIso);
      const to = toLocalDateKey(new Date(Date.parse(nowIso) + 7 * 86400 * 1000).toISOString());
      const headers: Record<string, string> = {};
      if (snap.bearerToken) headers.Authorization = `Bearer ${snap.bearerToken}`;
      const res = await fetch(`/api/calendar/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
        headers,
      });
      if (!res.ok) return;
      const data = (await res.json()) as { events?: CalendarEventRecord[] };
      setCalendarEvents(data.events ?? []);
    } catch {
      // Offline or calendar not configured; keep existing cache
    }
  }, [nowIso, snap.bearerToken]);

  useEffect(() => {
    if (view !== 'today') return;
    let cancelled = false;
    const headers: Record<string, string> = {};
    if (snap.bearerToken) headers.Authorization = `Bearer ${snap.bearerToken}`;
    void fetch('/api/flights', { headers })
      .then((res) => (res.ok ? (res.json() as Promise<{ flights?: FlightView[] }>) : null))
      .then((data) => {
        if (!cancelled && data?.flights) setFlightsSummary(data.flights);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [view, snap.bearerToken]);

  const handleSyncCalendar = useCallback(async () => {
    setCalendarSyncing(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (snap.bearerToken) headers.Authorization = `Bearer ${snap.bearerToken}`;
      await fetch('/api/calendar/sync', { method: 'POST', headers, body: '{}' });
      await fetchCalendarEvents();
    } finally {
      setCalendarSyncing(false);
    }
  }, [snap.bearerToken, fetchCalendarEvents]);

  useEffect(() => {
    void fetchCalendarEvents();
  }, [fetchCalendarEvents]);

  const searchRef = useRef<HTMLInputElement>(null);
  const pendingChord = useRef<string | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const pendingUndoRef = useRef<PendingUndoItem | null>(null);
  const pendingRemoteCloseRef = useRef<Record<string, number>>({});
  pendingUndoRef.current = pendingUndo;
  pendingRemoteCloseRef.current = pendingRemoteClose;

  const scope = scopesByView[view] ?? 'all';
  const setScopeForView = (nextScope: ScopeFilter) => {
    setScopesByView((prev) => {
      const updated = { ...prev, [view]: nextScope };
      try {
        localStorage.setItem('tm_view_scopes', JSON.stringify(updated));
      } catch {
        // ignore storage quota
      }
      return updated;
    });
  };

  useEffect(() => {
    applyColorMode(getColorMode());
  }, []);

  useEffect(() => {
    const unsub = engine.subscribe(setSnap);
    void engine.init();
    return unsub;
  }, [engine]);

  // Refresh clock on minute tick and visibilitychange so overnight iPhone PWA wakes show current Today
  useEffect(() => {
    const bump = () => setNowIso(new Date().toISOString());
    const id = window.setInterval(bump, 60000);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        bump();
        if (navigator.onLine) void engine.syncNow();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [engine]);

  const flushPendingUndoNow = useCallback(async () => {
    const current = pendingUndoRef.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    setPendingUndo(null);
    setHiddenTaskIds((prev) => {
      const next = new Set(prev);
      next.delete(current.taskId);
      return next;
    });
    await current.commit();
  }, []);

  const scheduleUndoAction = useCallback(
    (task: TaskView, label: string, commit: () => Promise<void>) => {
      if (pendingUndoRef.current) {
        void flushPendingUndoNow();
      }
      setHiddenTaskIds((prev) => {
        const next = new Set(prev);
        next.add(task.id);
        return next;
      });
      const timer = window.setTimeout(() => {
        setPendingUndo(null);
        setHiddenTaskIds((prev) => {
          const next = new Set(prev);
          next.delete(task.id);
          return next;
        });
        void commit();
      }, 6000);
      setPendingUndo({
        id: `${task.id}-${Date.now()}`,
        taskId: task.id,
        label,
        timer,
        optimisticHidden: true,
        commit,
      });
    },
    [flushPendingUndoNow],
  );

  const triggerUndo = useCallback(() => {
    const current = pendingUndoRef.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    setPendingUndo(null);
    setHiddenTaskIds((prev) => {
      const next = new Set(prev);
      next.delete(current.taskId);
      return next;
    });
  }, []);

  const todayKey = toLocalDateKey(nowIso);
  const tomorrowKey = useMemo(() => {
    const d = new Date(nowIso);
    d.setDate(d.getDate() + 1);
    return toLocalDateKey(d);
  }, [nowIso]);

  const areaKindMap = useMemo(() => {
    const map = new Map<string, 'life' | 'work'>();
    for (const a of snap.areas) map.set(a.key, a.kind);
    return map;
  }, [snap.areas]);

  const openSet = useMemo(
    () => new Set(snap.tasks.filter((t) => !TERMINAL_STATUSES.has(t.status)).map((t) => t.id)),
    [snap.tasks],
  );
  const hasOpenBlocker = useCallback(
    (t: TaskView) => t.blocked_by.some((id) => openSet.has(id)),
    [openSet],
  );

  const openCountsByArea = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of snap.tasks) {
      if (TERMINAL_STATUSES.has(t.status) || hiddenTaskIds.has(t.id) || !t.area) continue;
      counts[t.area] = (counts[t.area] ?? 0) + 1;
    }
    return counts;
  }, [snap.tasks, hiddenTaskIds]);

  const componentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of snap.tasks) {
      if (TERMINAL_STATUSES.has(t.status) || hiddenTaskIds.has(t.id) || !t.component) continue;
      if (areaFilter && t.area !== areaFilter) continue;
      counts.set(t.component, (counts.get(t.component) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [snap.tasks, hiddenTaskIds, areaFilter]);

  const tagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of snap.tasks) {
      if (TERMINAL_STATUSES.has(t.status) || hiddenTaskIds.has(t.id)) continue;
      for (const tag of t.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 20);
  }, [snap.tasks, hiddenTaskIds]);

  const matchesActiveFilters = useCallback(
    (t: TaskView) => {
      if (hiddenTaskIds.has(t.id)) return false;

      if (scope !== 'all') {
        const kind = t.area ? areaKindMap.get(t.area) ?? (t.source_kind === 'github' ? 'work' : 'life') : 'life';
        if (kind !== scope) return false;
      }

      if (areaFilter !== null && t.area !== areaFilter) return false;
      if (componentFilter !== null && t.component !== componentFilter) return false;
      if (tagFilter !== null && !t.tags.includes(tagFilter)) return false;
      if (ownerFilter !== 'all' && t.owner_type !== ownerFilter) return false;
      if (sourceFilter !== 'all' && t.source_kind !== sourceFilter) return false;

      const rawSearch = search.trim().toLowerCase();
      if (rawSearch) {
        const terms = rawSearch.split(/\s+/);
        for (const term of terms) {
          if (term === 'is:github') {
            if (t.source_kind !== 'github') return false;
          } else if (term === 'is:local') {
            if (t.source_kind !== 'local') return false;
          } else if (term === 'is:agent') {
            if (t.owner_type !== 'agent') return false;
          } else if (term === 'is:inbox' || term === 'is:triage') {
            if (t.status !== 'triage') return false;
          } else if (term === 'is:review' || term === 'is:tentative') {
            if (t.status !== 'in_review') return false;
          } else if (term.startsWith('area:')) {
            if ((t.area ?? '') !== term.slice(5)) return false;
          } else if (term.startsWith('tag:')) {
            if (!t.tags.includes(term.slice(4))) return false;
          } else if (/^#\d+$/.test(term)) {
            if (`#${t.num}` !== term) return false;
          } else {
            const hay = `${t.title} ${t.notes} ${t.area ?? ''} ${t.component ?? ''} ${t.external_ref ?? ''} ${t.tags.join(' ')}`.toLowerCase();
            if (!hay.includes(term)) return false;
          }
        }
      }
      return true;
    },
    [
      hiddenTaskIds,
      scope,
      areaKindMap,
      areaFilter,
      componentFilter,
      tagFilter,
      ownerFilter,
      sourceFilter,
      search,
    ],
  );

  const tasksById = useMemo(() => {
    const map = new Map<string, TaskView>();
    for (const t of snap.tasks) map.set(t.id, t);
    return map;
  }, [snap.tasks]);

  const openParentIds = useMemo(() => {
    const set = new Set<string>();
    for (const t of snap.tasks) {
      if (!TERMINAL_STATUSES.has(t.status)) set.add(t.id);
    }
    return set;
  }, [snap.tasks]);

  const openChildrenByParent = useMemo(() => {
    const map = new Map<string, TaskView[]>();
    for (const t of snap.tasks) {
      if (t.parent_id && !TERMINAL_STATUSES.has(t.status)) {
        const list = map.get(t.parent_id) ?? [];
        list.push(t);
        map.set(t.parent_id, list);
      }
    }
    return map;
  }, [snap.tasks]);

  const projects = useMemo(() => {
    const childrenByParent = new Map<string, TaskView[]>();
    for (const t of snap.tasks) {
      if (t.parent_id) {
        const list = childrenByParent.get(t.parent_id) ?? [];
        list.push(t);
        childrenByParent.set(t.parent_id, list);
      }
    }
    return snap.tasks
      .filter((t) => childrenByParent.has(t.id) && !TERMINAL_STATUSES.has(t.status))
      .map((parent) => {
        const allChildren = childrenByParent.get(parent.id) ?? [];
        const visibleChildren = allChildren.filter(
          (c) =>
            matchesActiveFilters(c) &&
            (surfaceInboxInViews || c.status !== 'triage') &&
            (surfaceReviewInViews || c.status !== 'in_review'),
        );
        const doneCount = visibleChildren.filter((c) => TERMINAL_STATUSES.has(c.status)).length;
        return { parent, children: visibleChildren, doneCount };
      })
      .filter((p) => p.children.length > 0 || matchesActiveFilters(p.parent));
  }, [snap.tasks, matchesActiveFilters, surfaceInboxInViews, surfaceReviewInViews]);

  const counts = useMemo(() => {
    const visibleOpen = snap.tasks.filter((t) => !hiddenTaskIds.has(t.id));
    const inbox = visibleOpen.filter((t) => t.status === 'triage').length;
    const review = visibleOpen.filter((t) => t.status === 'in_review').length;
    const today = visibleOpen.filter(
      (t) =>
        isTaskForToday(t, nowIso, {
          includeTriage: surfaceInboxInViews,
          includeReview: surfaceReviewInViews,
        }) && !hasOpenBlocker(t),
    ).length;
    const ready = visibleOpen.filter((t) =>
      isTaskInReadyView(t, nowIso, {
        includeTriage: surfaceInboxInViews,
        includeReview: surfaceReviewInViews,
        hasOpenBlocker: hasOpenBlocker(t),
        openParentIds,
      }),
    ).length;
    const waiting = visibleOpen.filter(
      (t) =>
        t.status === 'waiting_on_human' ||
        t.status === 'waiting_on_agent' ||
        t.status === 'in_review' ||
        isTaskSoftFinished(t),
    ).length;
    const waitingNeedsHuman = visibleOpen.filter(
      (t) => t.status === 'waiting_on_human' || t.status === 'in_review',
    ).length;
    const errands = visibleOpen.filter((t) =>
      isTaskInErrandsView(t, {
        includeTriage: surfaceInboxInViews,
        includeReview: surfaceReviewInViews,
      }),
    ).length;
    return {
      inbox,
      review,
      today,
      ready,
      waiting,
      waitingNeedsHuman,
      errands,
      projects: projects.length,
    };
  }, [
    snap.tasks,
    hiddenTaskIds,
    nowIso,
    hasOpenBlocker,
    projects.length,
    openParentIds,
    surfaceInboxInViews,
    surfaceReviewInViews,
  ]);

  const completedTodayTasks = useMemo(() => {
    return snap.tasks.filter((t) => {
      if (!TERMINAL_STATUSES.has(t.status) && !justCompletedIds.has(t.id)) return false;
      if (!matchesActiveFilters(t)) return false;
      if (justCompletedIds.has(t.id)) return false; // still lingering in-place for ~1.2s
      if (!t.closed_at || toLocalDateKey(t.closed_at) !== todayKey) return false;
      if (view === 'errands') return t.is_list || t.area === 'errands';
      if (view === 'inbox') return false;
      if (view === 'projects') return false;
      return true;
    });
  }, [snap.tasks, justCompletedIds, matchesActiveFilters, todayKey, view]);

  const visibleTasks = useMemo(() => {
    const filtered = snap.tasks.filter((t) => {
      if (!matchesActiveFilters(t)) return false;
      // Keep newly checked items in-place during the brief 1.2s animation window
      if (justCompletedIds.has(t.id)) {
        if (view === 'inbox') return t.status === 'done' || t.status === 'triage';
        if (view === 'today') return true;
        if (view === 'ready') return true;
        if (view === 'errands') return t.is_list || t.area === 'errands';
      }
      if (view === 'inbox') return t.status === 'triage';
      if (view === 'today') {
        return (
          isTaskForToday(t, nowIso, {
            includeTriage: surfaceInboxInViews,
            includeReview: surfaceReviewInViews,
          }) && !hasOpenBlocker(t)
        );
      }
      if (view === 'ready') {
        return isTaskInReadyView(t, nowIso, {
          includeTriage: surfaceInboxInViews,
          includeReview: surfaceReviewInViews,
          hasOpenBlocker: hasOpenBlocker(t),
          openParentIds,
        });
      }
      if (view === 'waiting') {
        return (
          t.status === 'waiting_on_human' ||
          t.status === 'waiting_on_agent' ||
          t.status === 'in_review' ||
          isTaskSoftFinished(t)
        );
      }
      if (view === 'errands') {
        return isTaskInErrandsView(t, {
          includeTriage: surfaceInboxInViews,
          includeReview: surfaceReviewInViews,
        });
      }
      if (view === 'projects') {
        return (
          Boolean(t.parent_id) &&
          (surfaceInboxInViews || t.status !== 'triage') &&
          (surfaceReviewInViews || t.status !== 'in_review')
        );
      }
      return TERMINAL_STATUSES.has(t.status);
    });

    if (view === 'today' || view === 'ready') {
      // Place tentatively crossed-off items below active uncompleted tasks
      filtered.sort(
        (a, b) => Number(a.status === 'in_review') - Number(b.status === 'in_review'),
      );
    }
    return filtered;
  }, [
    snap.tasks,
    view,
    matchesActiveFilters,
    nowIso,
    hasOpenBlocker,
    justCompletedIds,
    openParentIds,
    surfaceInboxInViews,
    surfaceReviewInViews,
  ]);

  const commitCompleteInPlace = useCallback(
    (task: TaskView, cascadeChildren?: 'close' | 'detach') => {
      // Linger in-place for 1.2s so the spring check + ring burst + strikethrough play visibly
      setJustCompletedIds((prev) => {
        const next = new Set(prev);
        next.add(task.id);
        return next;
      });
      window.setTimeout(() => {
        setJustCompletedIds((prev) => {
          const next = new Set(prev);
          next.delete(task.id);
          return next;
        });
      }, 1200);

      if (task.source_kind === 'github') {
        // Hold remote GitHub close for 4s while row stays checked in-place; tapping checkmark cancels
        const timer = window.setTimeout(() => {
          setPendingRemoteClose((prev) => {
            const next = { ...prev };
            delete next[task.id];
            return next;
          });
          void engine.completeTask(task.id, { status: 'done', cascade_children: cascadeChildren });
        }, 4000);
        setPendingRemoteClose((prev) => ({ ...prev, [task.id]: timer }));
        return;
      }

      void engine.completeTask(task.id, { status: 'done', cascade_children: cascadeChildren });
    },
    [engine],
  );

  const handleCompleteInPlace = useCallback(
    (task: TaskView) => {
      const openKids = openChildrenByParent.get(task.id) ?? [];
      if (openKids.length > 0) {
        setParentCloseTarget(task);
        return;
      }
      commitCompleteInPlace(task);
    },
    [openChildrenByParent, commitCompleteInPlace],
  );

  const handleUnpackStep = useCallback(
    async (
      item: ChecklistItem,
      options: { mode: 'empty' | 'ollama'; detail_level: UnpackDetailLevel; openDiscord?: boolean },
    ): Promise<TaskView> => {
      const { child } = await engine.unpackChecklistItem(item.id, {
        mode: options.mode,
        detail_level: options.detail_level,
      });
      if (options.openDiscord) {
        setDiscordModal({ taskId: child.id, mode: 'new' });
      }
      return child;
    },
    [engine],
  );

  const handleFoldFromToday = useCallback(
    (task: TaskView) => {
      void engine.foldFromToday(task.id);
    },
    [engine],
  );

  const handleReplanTask = useCallback(
    async (taskId: string, detailLevel: UnpackDetailLevel) => {
      await engine.replanTask(taskId, { detail_level: detailLevel, replace_checklist: true });
    },
    [engine],
  );

  const handleFoldBackTask = useCallback(
    async (childId: string, preserveNotes: boolean): Promise<TaskView> => {
      const { parent } = await engine.foldBackTask(childId, preserveNotes);
      return parent;
    },
    [engine],
  );

  const handleReopenTask = useCallback(
    (task: TaskView) => {
      const pendingTimer = pendingRemoteCloseRef.current[task.id];
      if (pendingTimer) {
        window.clearTimeout(pendingTimer);
        setPendingRemoteClose((prev) => {
          const next = { ...prev };
          delete next[task.id];
          return next;
        });
      }
      setJustCompletedIds((prev) => {
        const next = new Set(prev);
        next.delete(task.id);
        return next;
      });
      void engine.reopenTask(task.id);
    },
    [engine],
  );

  const handleSkipRequest = useCallback(
    (task: TaskView) => {
      if (task.source_kind === 'github') {
        setSkipTarget(task);
        return;
      }
      scheduleUndoAction(task, `Skipped #${task.num}`, () =>
        engine.completeTask(task.id, { status: 'wont_do', close_reason: 'not_planned' }),
      );
    },
    [engine, scheduleUndoAction],
  );

  const handleDeferTomorrowWithUndo = useCallback(
    (task: TaskView) => {
      scheduleUndoAction(task, `Moved #${task.num} to tomorrow`, () =>
        engine.updateTask(task.id, {
          status: 'deferred',
          defer_at: tomorrowKey,
          planned_for: tomorrowKey,
        }),
      );
    },
    [engine, scheduleUndoAction, tomorrowKey],
  );

  const handleApproveTask = useCallback(
    (task: TaskView) => {
      const nextStatus = resolveApprovedStatus(task, nowIso);
      void engine.updateTask(task.id, { status: nextStatus });
    },
    [engine, nowIso],
  );

  const handleDismissReview = useCallback(
    (task: TaskView) => {
      const nextStatus = resolveKeepOpenStatus(task, nowIso);
      void engine.updateTask(task.id, {
        status: nextStatus,
        reason: 'Kept open from tentative review',
      });
    },
    [engine, nowIso],
  );

  const handlePlanToday = useCallback(
    (task: TaskView) => {
      void engine.updateTask(task.id, {
        status: task.status === 'triage' || task.status === 'deferred' ? 'ready' : task.status,
        planned_for: todayKey,
        day_slot: 'day',
        defer_at: null,
      });
    },
    [engine, todayKey],
  );

  const handleSoftFinish = useCallback(
    (task: TaskView, item?: ChecklistItem) => {
      const hrs = item?.auto_check?.timeout_hours ?? DEFAULT_AUTO_CHECK_TIMEOUT_HOURS;
      scheduleUndoAction(task, `Soft-finished #${task.num} (snoozed ${hrs}h for Gmail)`, () =>
        engine.softFinishTask(task.id, { item_id: item?.id, timeout_hours: hrs }),
      );
    },
    [engine, scheduleUndoAction],
  );

  const handleWakeSoftFinish = useCallback(
    (task: TaskView) => {
      void engine.wakeSoftFinishedTask(task.id);
    },
    [engine],
  );

  const handleVerifyAutoCheck = useCallback(
    async (task: TaskView) => {
      await engine.verifyGmail(task.id);
    },
    [engine],
  );

  const anyModalOpen =
    captureOpen ||
    paletteOpen ||
    settingsOpen ||
    templatesOpen ||
    filtersOpen ||
    moreOpen ||
    Boolean(selectedTaskId) ||
    Boolean(discordModal) ||
    Boolean(emailLink) ||
    Boolean(skipTarget);

  // Keyboard shortcuts: Cmd/Ctrl+K, C capture, / search, G+{I,T,R,W,E,P}, j/k/x/t/d/z/Enter
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (inInput || anyModalOpen) return;

      const key = e.key.toLowerCase();
      if (pendingChord.current === 'g') {
        pendingChord.current = null;
        if (key === 'i') setView('inbox');
        else if (key === 't') setView('today');
        else if (key === 'r') setView('ready');
        else if (key === 'w') setView('waiting');
        else if (key === 'e') setView('errands');
        else if (key === 'p') setView('projects');
        return;
      }

      if (key === 'g') {
        pendingChord.current = 'g';
        window.setTimeout(() => {
          pendingChord.current = null;
        }, 900);
        return;
      }
      if (key === 'c') {
        e.preventDefault();
        setCaptureOpen(true);
      } else if (key === '/') {
        e.preventDefault();
        setMobileSearchOpen(true);
        window.setTimeout(() => searchRef.current?.focus(), 0);
      } else if (key === 'z' && pendingUndoRef.current) {
        e.preventDefault();
        triggerUndo();
      } else if (key === 'j' || key === 'k') {
        if (visibleTasks.length === 0) return;
        e.preventDefault();
        const idx = visibleTasks.findIndex((t) => t.id === focusedTaskId);
        const nextIdx =
          key === 'j'
            ? Math.min(visibleTasks.length - 1, idx < 0 ? 0 : idx + 1)
            : Math.max(0, idx < 0 ? 0 : idx - 1);
        const nextTask = visibleTasks[nextIdx];
        if (nextTask) {
          setFocusedTaskId(nextTask.id);
          const el = document.querySelector(`[data-task-id="${nextTask.id}"]`) as HTMLElement | null;
          el?.focus();
        }
      } else if (focusedTaskId) {
        const focusedTask = visibleTasks.find((t) => t.id === focusedTaskId);
        if (!focusedTask) return;
        if (key === 'x') {
          e.preventDefault();
          if (TERMINAL_STATUSES.has(focusedTask.status)) {
            handleReopenTask(focusedTask);
          } else {
            handleCompleteInPlace(focusedTask);
          }
        } else if (key === 'a' && focusedTask.status === 'triage') {
          e.preventDefault();
          handleApproveTask(focusedTask);
        } else if (key === 't') {
          e.preventDefault();
          handlePlanToday(focusedTask);
        } else if (key === 'd') {
          e.preventDefault();
          handleDeferTomorrowWithUndo(focusedTask);
        } else if (key === 'enter') {
          e.preventDefault();
          setSelectedTaskId(focusedTask.id);
        }
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    anyModalOpen,
    visibleTasks,
    focusedTaskId,
    engine,
    triggerUndo,
    handleCompleteInPlace,
    handleReopenTask,
    handleApproveTask,
    handlePlanToday,
    handleDeferTomorrowWithUndo,
  ]);

  const selectedTask = useMemo(
    () => (selectedTaskId ? snap.tasks.find((t) => t.id === selectedTaskId) ?? null : null),
    [snap.tasks, selectedTaskId],
  );

  async function toggleWakeLock() {
    if (wakeLockRef.current) {
      await wakeLockRef.current.release();
      wakeLockRef.current = null;
      setWakeLockActive(false);
      return;
    }
    if ('wakeLock' in navigator) {
      try {
        wakeLockRef.current = await navigator.wakeLock.request('screen');
        setWakeLockActive(true);
      } catch {
        setWakeLockActive(false);
      }
    }
  }

  const paletteActions: PaletteAction[] = [
    { id: 'cap', label: 'New Task / Quick Capture', hint: 'C', run: () => setCaptureOpen(true) },
    { id: 'v-inbox', label: 'Go to Inbox', hint: 'G I', run: () => setView('inbox') },
    { id: 'v-today', label: 'Go to Today', hint: 'G T', run: () => setView('today') },
    { id: 'v-ready', label: 'Go to Ready', hint: 'G R', run: () => setView('ready') },
    { id: 'v-waiting', label: 'Go to Waiting & Review', hint: 'G W', run: () => setView('waiting') },
    { id: 'v-errands', label: 'Go to Errands & Lists', hint: 'G E', run: () => setView('errands') },
    { id: 'v-projects', label: 'Go to Projects', hint: 'G P', run: () => setView('projects') },
    { id: 'v-closed', label: 'Go to Completed / Closed', run: () => setView('closed') },
    { id: 'filters', label: 'Open Filters', run: () => setFiltersOpen(true) },
    { id: 'sync', label: 'Sync Now', run: () => void engine.syncNow() },
    { id: 'sync-gh', label: 'Sync GitHub Issues', run: () => void engine.syncGitHub() },
    { id: 'templates', label: 'Open Checklist Templates', run: () => setTemplatesOpen(true) },
    {
      id: 'toggle-inbox-surface',
      label: surfaceInboxInViews
        ? 'Hide Unapproved Inbox Items from Normal Views'
        : 'Show Unapproved Inbox Items in Normal Views',
      run: () => setSurfaceInboxInViews(!surfaceInboxInViews),
    },
    { id: 'settings', label: 'Open Areas & iPhone Setup', run: () => setSettingsOpen(true) },
  ];

  const discordTask = useMemo(
    () => (discordModal ? snap.tasks.find((t) => t.id === discordModal.taskId) ?? null : null),
    [discordModal, snap.tasks],
  );

  async function applyCaptureDiscordChoice(taskId: string, choice?: CaptureDiscordChoice) {
    if (!choice || choice.mode === 'none') return;
    if (choice.mode === 'start') {
      await engine.startDiscordConversation(taskId, {
        profile: choice.profile,
        workspace: choice.workspace,
      });
      setDiscordModal({ taskId, mode: 'manage' });
      return;
    }
    if (choice.mode === 'link') {
      await engine.linkDiscordSession(taskId, {
        session_id: choice.session.sessionId,
        thread_id: choice.session.existingThreadId ?? undefined,
        thread_url: choice.session.threadUrl ?? undefined,
      });
      setDiscordModal({ taskId, mode: 'manage' });
    }
  }

  const renderTaskRow = (task: TaskView) => {
    const isPendingRemote = Boolean(pendingRemoteClose[task.id]);
    const displayTask: TaskView = isPendingRemote ? { ...task, status: 'done' } : task;
    const parentTask = task.parent_id ? tasksById.get(task.parent_id) ?? null : null;
    return (
      <TaskRow
        key={task.id}
        task={displayTask}
        activeView={view}
        filteredArea={areaFilter}
        parentTask={parentTask}
        childTasksById={tasksById}
        focused={focusedTaskId === task.id}
        justCompleted={justCompletedIds.has(task.id)}
        closingRemotePending={isPendingRemote}
        onOpen={(t) => setSelectedTaskId(t.id)}
        onOpenTaskById={(id) => setSelectedTaskId(id)}
        onOpenEmail={(link) => setEmailLink(link)}
        onOpenDiscord={(t, mode) => setDiscordModal({ taskId: t.id, mode: mode ?? 'manage' })}
        onToggleChecklist={(id, item) => engine.toggleChecklistItem(id, item)}
        onSelectDecision={(id, item, optionKey) =>
          engine.selectDecisionOption(id, item, optionKey)
        }
        onUnpackStep={handleUnpackStep}
        onFoldFromToday={handleFoldFromToday}
        onSoftFinish={handleSoftFinish}
        onWakeSoftFinish={handleWakeSoftFinish}
        onVerifyAutoCheck={handleVerifyAutoCheck}
        onApprove={handleApproveTask}
        onDismissReview={handleDismissReview}
        onComplete={handleCompleteInPlace}
        onReopen={handleReopenTask}
        onPlanToday={handlePlanToday}
        onDeferTomorrow={handleDeferTomorrowWithUndo}
        onWontDo={handleSkipRequest}
      />
    );
  };

  const daytimeToday = visibleTasks.filter((t) => t.day_slot !== 'evening');
  const eveningToday = visibleTasks.filter((t) => t.day_slot === 'evening');

  const inboxSurfaceFilterActive =
    !surfaceInboxInViews && view !== 'inbox' && view !== 'waiting' && view !== 'closed';
  const reviewSurfaceFilterActive =
    !surfaceReviewInViews && view !== 'inbox' && view !== 'waiting' && view !== 'closed';
  const activeFilterCount =
    (inboxSurfaceFilterActive ? 1 : 0) +
    (reviewSurfaceFilterActive ? 1 : 0) +
    (areaFilter !== null ? 1 : 0) +
    (componentFilter !== null ? 1 : 0) +
    (tagFilter !== null ? 1 : 0) +
    (ownerFilter !== 'all' ? 1 : 0) +
    (sourceFilter !== 'all' ? 1 : 0);

  const viewTitle =
    view === 'flights'
      ? 'Flights'
      : SIDEBAR_NAV.find((n) => n.key === view)?.label ?? 'Closed Tasks';
  const viewCount =
    view === 'flights' ? null : view === 'projects' ? projects.length : visibleTasks.length;

  const lifeAreasSidebar = snap.areas.filter(
    (a) => a.kind === 'life' && ((openCountsByArea[a.key] ?? 0) > 0 || areaFilter === a.key),
  );
  const workAreasSidebar = snap.areas.filter(
    (a) => a.kind === 'work' && ((openCountsByArea[a.key] ?? 0) > 0 || areaFilter === a.key),
  );

  const syncDotClass =
    snap.status === 'auth_required' || snap.status === 'error' || snap.extPush.failed > 0
      ? 'dot-danger'
      : snap.status === 'offline' || snap.outboxCount > 0 || snap.extPush.pending > 0
        ? 'dot-warn'
        : snap.status === 'syncing'
          ? 'dot-sync'
          : 'dot-ok';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-title">Taskmaster</span>
          <button
            type="button"
            className={`sync-pill ${snap.status}`}
            onClick={() => setSettingsOpen(true)}
            title="Sync status and iPhone setup"
          >
            {snap.status === 'offline'
              ? `offline (${snap.outboxCount})`
              : snap.status === 'syncing'
                ? 'syncing'
                : snap.extPush.failed > 0
                  ? `gh err (${snap.extPush.failed})`
                  : snap.outboxCount > 0
                    ? `queued (${snap.outboxCount})`
                    : `#${snap.lastSeq}`}
          </button>
        </div>

        <button type="button" className="btn btn-primary" onClick={() => setCaptureOpen(true)}>
          + New Task (C)
        </button>

        <nav className="nav-list" aria-label="Task views">
          {SIDEBAR_NAV.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-btn${view === item.key && !areaFilter ? ' active' : ''}`}
              onClick={() => {
                setView(item.key);
                setAreaFilter(null);
                setComponentFilter(null);
              }}
            >
              <span>{item.label}</span>
              <span className="nav-count">{counts[item.key]}</span>
            </button>
          ))}
          <button
            type="button"
            className={`nav-btn${view === 'flights' ? ' active' : ''}`}
            onClick={() => {
              setView('flights');
              setAreaFilter(null);
              setComponentFilter(null);
            }}
          >
            <span>Flights</span>
          </button>
          <button
            type="button"
            className={`nav-btn${view === 'closed' ? ' active' : ''}`}
            onClick={() => {
              setView('closed');
              setAreaFilter(null);
              setComponentFilter(null);
            }}
          >
            <span>Closed</span>
          </button>
        </nav>

        {lifeAreasSidebar.length > 0 && (
          <div className="sidebar-group">
            <div className="sidebar-group-title">Life</div>
            <div className="nav-list">
              {lifeAreasSidebar.map((a) => (
                <button
                  key={a.key}
                  type="button"
                  className={`nav-btn${areaFilter === a.key ? ' active' : ''}`}
                  onClick={() => {
                    setAreaFilter(areaFilter === a.key ? null : a.key);
                    setComponentFilter(null);
                  }}
                >
                  <span>{a.label}</span>
                  <span className="nav-count">{openCountsByArea[a.key] ?? 0}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {workAreasSidebar.length > 0 && (
          <div className="sidebar-group">
            <div className="sidebar-group-title">Work</div>
            <div className="nav-list">
              {workAreasSidebar.map((a) => (
                <div key={a.key}>
                  <button
                    type="button"
                    className={`nav-btn${areaFilter === a.key && !componentFilter ? ' active' : ''}`}
                    onClick={() => {
                      setAreaFilter(areaFilter === a.key ? null : a.key);
                      setComponentFilter(null);
                    }}
                  >
                    <span>{a.label}</span>
                    <span className="nav-count">{openCountsByArea[a.key] ?? 0}</span>
                  </button>
                  {areaFilter === a.key && componentCounts.length > 0 && (
                    <div className="sidebar-sublist">
                      {componentCounts.map((c) => (
                        <button
                          key={c.name}
                          type="button"
                          className={`nav-btn nav-sub${componentFilter === c.name ? ' active' : ''}`}
                          onClick={() =>
                            setComponentFilter(componentFilter === c.name ? null : c.name)
                          }
                        >
                          <span>{c.name}</span>
                          <span className="nav-count">{c.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="sidebar-footer">
          <button type="button" className="btn btn-sm" onClick={() => setTemplatesOpen(true)}>
            Templates
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setPaletteOpen(true)}>
            Command Palette (⌘K)
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>
            Areas &amp; iPhone Setup
          </button>
        </div>
      </aside>

      <main className="main-pane">
        <header className="topbar">
          {mobileSearchOpen ? (
            <div className="mobile-search-bar">
              <input
                ref={searchRef}
                className="search-input"
                type="search"
                autoFocus
                placeholder="Search title, #num, area:, tag:, is:github..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setSearch('');
                  setMobileSearchOpen(false);
                }}
              >
                Done
              </button>
            </div>
          ) : (
            <>
              <h1 className="topbar-title">
                {viewTitle}{' '}
                {viewCount !== null && <span className="title-count">{viewCount}</span>}
              </h1>
              <div className="topbar-actions">
                <input
                  ref={searchRef}
                  className="search-input desktop-only"
                  type="search"
                  placeholder="Filter (/ or area:, tag:, is:github)"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm mobile-only"
                  aria-label="Search tasks"
                  onClick={() => setMobileSearchOpen(true)}
                >
                  Search
                </button>
                <button
                  type="button"
                  className="btn btn-sm mobile-only"
                  aria-label="Views and tools menu"
                  onClick={() => setMoreOpen(true)}
                >
                  <span className={`status-dot ${syncDotClass}`} />
                  ⋯
                </button>
              </div>
            </>
          )}
        </header>

        {view !== 'flights' && (
          <div className="scope-strip">
            <div className="segmented" role="group" aria-label="Scope">
              {(['all', 'life', 'work'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`seg-btn${scope === s ? ' active' : ''}`}
                  onClick={() => setScopeForView(s)}
                >
                  {s === 'all' ? 'All' : s === 'life' ? 'Life' : 'Work'}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`btn btn-sm${activeFilterCount > 0 ? ' btn-primary' : ''}`}
              onClick={() => setFiltersOpen(true)}
            >
              Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </button>
          </div>
        )}

        {activeFilterCount > 0 && (
          <div className="active-filters-scroll">
            {inboxSurfaceFilterActive && (
              <button
                type="button"
                className="chip active"
                onClick={() => setSurfaceInboxInViews(true)}
              >
                inbox:hidden ×
              </button>
            )}
            {reviewSurfaceFilterActive && (
              <button
                type="button"
                className="chip active"
                onClick={() => setSurfaceReviewInViews(true)}
              >
                review:hidden ×
              </button>
            )}
            {areaFilter && (
              <button
                type="button"
                className="chip active"
                onClick={() => {
                  setAreaFilter(null);
                  setComponentFilter(null);
                }}
              >
                area:{areaFilter} ×
              </button>
            )}
            {componentFilter && (
              <button type="button" className="chip active" onClick={() => setComponentFilter(null)}>
                {componentFilter} ×
              </button>
            )}
            {tagFilter && (
              <button type="button" className="chip active" onClick={() => setTagFilter(null)}>
                #{tagFilter} ×
              </button>
            )}
            {ownerFilter !== 'all' && (
              <button type="button" className="chip active" onClick={() => setOwnerFilter('all')}>
                owner:{ownerFilter} ×
              </button>
            )}
            {sourceFilter !== 'all' && (
              <button type="button" className="chip active" onClick={() => setSourceFilter('all')}>
                source:{sourceFilter} ×
              </button>
            )}
          </div>
        )}

        <div className="content">
          {snap.status === 'auth_required' && (
            <div className="banner danger">
              <span>{snap.errorMessage}</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setSettingsOpen(true)}>
                Set Token
              </button>
            </div>
          )}
          {snap.errorMessage && snap.status !== 'auth_required' && (
            <div className="banner warn">
              <span>{snap.errorMessage}</span>
              <button type="button" className="btn btn-sm" onClick={() => void engine.syncNow()}>
                Retry
              </button>
            </div>
          )}
          {snap.extPush.failed > 0 && (
            <div className="banner warn">
              <span>
                GitHub push retry queued ({snap.extPush.failed}): {snap.extPush.last_error}
              </span>
              <button type="button" className="btn btn-sm" onClick={() => void engine.syncGitHub()}>
                Retry Push
              </button>
            </div>
          )}

          {view === 'today' ? (
            <>
              <CalendarStrip
                events={calendarEvents}
                flights={flightsSummary}
                todayKey={todayKey}
                syncing={calendarSyncing}
                onSync={() => void handleSyncCalendar()}
                onOpenEmail={(link) => setEmailLink(link)}
                onOpenFlight={() => setView('flights')}
              />
              <section>
                <div className="section-header">
                  <h2 className="section-title">Daytime ({daytimeToday.length})</h2>
                </div>
                {daytimeToday.length > 0 ? (
                  <div className="task-list">{daytimeToday.map(renderTaskRow)}</div>
                ) : (
                  <div className="empty-state">Nothing scheduled for Daytime today.</div>
                )}
              </section>
              {eveningToday.length > 0 && (
                <section>
                  <div className="section-header">
                    <h2 className="section-title">This Evening ({eveningToday.length})</h2>
                  </div>
                  <div className="task-list">{eveningToday.map(renderTaskRow)}</div>
                </section>
              )}
              {completedTodayTasks.length > 0 && (
                <section className="completed-today-section">
                  <div className="section-header">
                    <button
                      type="button"
                      className="completed-toggle-btn"
                      onClick={() => setShowCompletedToday((v) => !v)}
                    >
                      <span>Completed Today ({completedTodayTasks.length})</span>
                      <span>{showCompletedToday ? '▾' : '▸'}</span>
                    </button>
                  </div>
                  {showCompletedToday && (
                    <div className="task-list">{completedTodayTasks.map(renderTaskRow)}</div>
                  )}
                </section>
              )}
            </>
          ) : view === 'errands' ? (
            <>
              <div className="banner">
                <div className="chip-wrap">
                  <button
                    type="button"
                    className={`chip${hideDoneSteps ? ' active' : ''}`}
                    onClick={() => setHideDoneSteps((v) => !v)}
                  >
                    {hideDoneSteps ? 'Hiding checked steps' : 'Showing all steps'}
                  </button>
                  {'wakeLock' in navigator && (
                    <button
                      type="button"
                      className={`chip${wakeLockActive ? ' active' : ''}`}
                      onClick={() => void toggleWakeLock()}
                    >
                      {wakeLockActive ? 'Screen Awake On' : 'Keep Screen Awake'}
                    </button>
                  )}
                </div>
              </div>
              {visibleTasks.length > 0 ? (
                visibleTasks.map((task) => {
                  const steps = hideDoneSteps
                    ? task.checklist.filter((c) => !c.checked)
                    : task.checklist;
                  return (
                    <div
                      key={task.id}
                      className={`errand-card${
                        task.status === 'in_review'
                          ? ' tentative-done'
                          : task.status === 'triage'
                            ? ' needs-approval'
                            : ''
                      }`}
                    >
                      {task.status === 'in_review' && (
                        <div className="inbox-approval-row">
                          <span className="review-badge">
                            <svg viewBox="0 0 16 16" aria-hidden="true" className="inbox-badge-icon">
                              <path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm3.03 4.97-3.65 3.65a.75.75 0 0 1-1.06 0L4.7 8.5a.75.75 0 1 1 1.06-1.06l1.09 1.09 3.12-3.12a.75.75 0 1 1 1.06 1.06z" />
                            </svg>
                            <span>Tentatively done · Confirm?</span>
                          </span>
                          <div className="inbox-quick-actions">
                            <button
                              type="button"
                              className="inbox-act-btn approve"
                              onClick={() => handleCompleteInPlace(task)}
                            >
                              Confirm Done
                            </button>
                            <button
                              type="button"
                              className="inbox-act-btn dismiss"
                              onClick={() => handleDismissReview(task)}
                            >
                              Keep Open
                            </button>
                          </div>
                        </div>
                      )}
                      {task.status === 'triage' && (
                        <div className="inbox-approval-row">
                          <span className="inbox-badge">
                            <svg viewBox="0 0 16 16" aria-hidden="true" className="inbox-badge-icon">
                              <path d="M2.5 3h11l1.2 6v3.5a1 1 0 0 1-1 1H2.3a1 1 0 0 1-1-1V9L2.5 3zm.7 6H5.8a2.2 2.2 0 0 0 4.4 0h2.6l-.8-4.5H4L3.2 9z" />
                            </svg>
                            <span>In Inbox · Needs approval</span>
                          </span>
                          <div className="inbox-quick-actions">
                            <button
                              type="button"
                              className="inbox-act-btn approve"
                              onClick={() => handleApproveTask(task)}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              className="inbox-act-btn dismiss"
                              onClick={() => handleSkipRequest(task)}
                            >
                              Skip
                            </button>
                          </div>
                        </div>
                      )}
                      <div className="dialog-header">
                        <button
                          type="button"
                          className={`errand-title-btn${task.status === 'in_review' ? ' tentative-text' : ''}`}
                          onClick={() => setSelectedTaskId(task.id)}
                        >
                          #{task.num} {task.title}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleCompleteInPlace(task)}
                        >
                          Done
                        </button>
                      </div>
                      {steps.length > 0 ? (
                        <div className="task-list">
                          {steps.map((item) => (
                            <div
                              key={item.id}
                              className={`errand-item${item.checked ? ' checked' : ''}${item.links?.length ? ' has-links' : ''}`}
                              onClick={(e) => {
                                if ((e.target as HTMLElement).closest('a, button')) return;
                                void engine.toggleChecklistItem(task.id, item);
                              }}
                            >
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={item.checked}
                                aria-label={item.label}
                                className="errand-check-btn"
                                onClick={() => void engine.toggleChecklistItem(task.id, item)}
                              >
                                <span className="errand-box" aria-hidden="true">
                                  {item.checked ? '✓' : ''}
                                </span>
                              </button>
                              <StepRichLabel
                                label={item.label}
                                links={item.links}
                                onOpenEmail={(link) => setEmailLink(link)}
                                className="errand-label"
                              />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div style={{ color: 'var(--text-muted)', fontSize: '0.86rem' }}>
                          {task.checklist.length === 0
                            ? 'Tap title to add items or mark done.'
                            : 'All checklist items checked.'}
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="empty-state">No active errands or lists.</div>
              )}
            </>
          ) : view === 'flights' ? (
            <FlightsView bearerToken={snap.bearerToken} />
          ) : view === 'projects' ? (
            projects.length > 0 ? (
              projects.map(({ parent, children, doneCount }) => {
                const isCollapsed = Boolean(collapsedProjects[parent.id]);
                const pct = children.length > 0 ? Math.round((doneCount / children.length) * 100) : 0;
                const activeChildren = children.filter((c) => !TERMINAL_STATUSES.has(c.status));
                const closedChildren = children.filter((c) => TERMINAL_STATUSES.has(c.status));
                return (
                  <div key={parent.id} className="project-card">
                    <div className="dialog-header">
                      <div>
                        <button
                          type="button"
                          className="errand-title-btn"
                          onClick={() => setSelectedTaskId(parent.id)}
                        >
                          #{parent.num} {parent.title}
                        </button>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          {doneCount}/{children.length} done ({pct}%) · {activeChildren.length} open
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          setCollapsedProjects((prev) => ({ ...prev, [parent.id]: !isCollapsed }))
                        }
                      >
                        {isCollapsed ? 'Expand' : 'Collapse'}
                      </button>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ inlineSize: `${pct}%` }} />
                    </div>
                    {!isCollapsed && (
                      <div className="task-list">
                        {activeChildren.map(renderTaskRow)}
                        {closedChildren.length > 0 && (
                          <details>
                            <summary style={{ cursor: 'pointer', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                              Completed ({closedChildren.length})
                            </summary>
                            <div className="task-list" style={{ marginBlockStart: '0.5rem' }}>
                              {closedChildren.map(renderTaskRow)}
                            </div>
                          </details>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="empty-state">No active parent projects match filters.</div>
            )
          ) : view === 'waiting' ? (
            <>
              {(
                [
                  ['waiting_on_human', 'Waiting on Me'],
                  ['in_review', 'Needs Verification / In Review'],
                  ['soft_finished', 'Snoozed · Waiting for Auto-Confirm'],
                  ['waiting_on_agent', 'Waiting on Agent'],
                ] as const
              ).map(([st, label]) => {
                const group = visibleTasks.filter((t) =>
                  st === 'soft_finished' ? isTaskSoftFinished(t) : t.status === st,
                );
                return (
                  <section key={st}>
                    <div className="section-header">
                      <h2 className="section-title">
                        {label} ({group.length})
                      </h2>
                    </div>
                    {group.length > 0 ? (
                      <div className="task-list">{group.map(renderTaskRow)}</div>
                    ) : (
                      <div className="empty-state">None in {label}.</div>
                    )}
                  </section>
                );
              })}
            </>
          ) : visibleTasks.length > 0 ? (
            <>
              <div className="task-list">{visibleTasks.map(renderTaskRow)}</div>
              {view !== 'closed' && completedTodayTasks.length > 0 && (
                <section className="completed-today-section">
                  <div className="section-header">
                    <button
                      type="button"
                      className="completed-toggle-btn"
                      onClick={() => setShowCompletedToday((v) => !v)}
                    >
                      <span>Completed Today ({completedTodayTasks.length})</span>
                      <span>{showCompletedToday ? '▾' : '▸'}</span>
                    </button>
                  </div>
                  {showCompletedToday && (
                    <div className="task-list">{completedTodayTasks.map(renderTaskRow)}</div>
                  )}
                </section>
              )}
            </>
          ) : (
            <>
              <div className="empty-state">No tasks match in this view.</div>
              {view !== 'closed' && completedTodayTasks.length > 0 && (
                <section className="completed-today-section">
                  <div className="section-header">
                    <button
                      type="button"
                      className="completed-toggle-btn"
                      onClick={() => setShowCompletedToday((v) => !v)}
                    >
                      <span>Completed Today ({completedTodayTasks.length})</span>
                      <span>{showCompletedToday ? '▾' : '▸'}</span>
                    </button>
                  </div>
                  {showCompletedToday && (
                    <div className="task-list">{completedTodayTasks.map(renderTaskRow)}</div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </main>

      {pendingUndo && (
        <div className="undo-toast" role="status" aria-live="polite">
          <span>{pendingUndo.label}</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={triggerUndo}>
            Undo
          </button>
        </div>
      )}

      <nav className="mobile-nav" aria-label="Mobile navigation">
        <button
          type="button"
          className={`mobile-nav-btn${view === 'inbox' ? ' active' : ''}`}
          onClick={() => setView('inbox')}
        >
          <span>Inbox</span>
          {counts.inbox > 0 && <span className="nav-count">{counts.inbox}</span>}
        </button>
        <button
          type="button"
          className={`mobile-nav-btn${view === 'today' ? ' active' : ''}`}
          onClick={() => setView('today')}
        >
          <span>Today</span>
          <span className="nav-count">{counts.today}</span>
        </button>
        <button
          type="button"
          className="mobile-capture-btn"
          aria-label="New task"
          onClick={() => setCaptureOpen(true)}
        >
          +
        </button>
        <button
          type="button"
          className={`mobile-nav-btn${view === 'errands' ? ' active' : ''}`}
          onClick={() => setView('errands')}
        >
          <span>Lists</span>
          {counts.errands > 0 && <span className="nav-count">{counts.errands}</span>}
        </button>
        <button
          type="button"
          className={`mobile-nav-btn${
            view === 'ready' ||
            view === 'waiting' ||
            view === 'projects' ||
            view === 'flights' ||
            view === 'closed'
              ? ' active'
              : ''
          }`}
          onClick={() => setMoreOpen(true)}
        >
          <span>More</span>
          {counts.waitingNeedsHuman > 0 && (
            <span className="nav-count">{counts.waitingNeedsHuman}</span>
          )}
        </button>
      </nav>

      <CaptureModal
        open={captureOpen}
        areas={snap.areas}
        defaultArea={areaFilter}
        engine={engine}
        onClose={() => setCaptureOpen(false)}
        onQuickCapture={async (text, url, discord) => {
          const created = await engine.captureQuick(text, url);
          await applyCaptureDiscordChoice(created.id, discord);
        }}
        onCreateStructured={async (input, discord) => {
          const created = await engine.createTask(input);
          await applyCaptureDiscordChoice(created.id, discord);
        }}
      />

      <TaskModal
        task={selectedTask}
        areas={snap.areas}
        parentTask={selectedTask?.parent_id ? tasksById.get(selectedTask.parent_id) ?? null : null}
        childTasksById={tasksById}
        onClose={() => setSelectedTaskId(null)}
        onSelectTask={(id) => setSelectedTaskId(id)}
        onOpenEmail={(link) => setEmailLink(link)}
        onOpenDiscord={(t) => setDiscordModal({ taskId: t.id, mode: 'manage' })}
        onSave={(id, patch) => engine.updateTask(id, patch)}
        onComplete={(id, st) => {
          const target = snap.tasks.find((t) => t.id === id);
          if (target && st === 'done') {
            handleCompleteInPlace(target);
            return Promise.resolve();
          }
          if (target && st === 'wont_do') {
            handleSkipRequest(target);
            return Promise.resolve();
          }
          return engine.completeTask(id, { status: st });
        }}
        onReopen={(id) => {
          const target = snap.tasks.find((t) => t.id === id);
          if (target) {
            handleReopenTask(target);
            return Promise.resolve();
          }
          return engine.reopenTask(id);
        }}
        onHandoff={(id, to, reason) => engine.handoffTask(id, { to, reason })}
        onToggleChecklist={(id, item) => engine.toggleChecklistItem(id, item)}
        onSelectDecision={(id, item, optionKey) =>
          engine.selectDecisionOption(id, item, optionKey)
        }
        onPlanToday={handlePlanToday}
        onFoldFromToday={handleFoldFromToday}
        onUnpackStep={handleUnpackStep}
        onReplan={handleReplanTask}
        onFoldBack={handleFoldBackTask}
        onSoftFinish={handleSoftFinish}
        onWakeSoftFinish={handleWakeSoftFinish}
        onVerifyAutoCheck={handleVerifyAutoCheck}
        onAddChecklist={(id, label) => engine.addChecklistItem(id, label)}
      />

      <CommandPalette
        open={paletteOpen}
        tasks={snap.tasks}
        actions={paletteActions}
        onClose={() => setPaletteOpen(false)}
        onOpenTask={(t) => setSelectedTaskId(t.id)}
      />

      <SettingsModal
        open={settingsOpen}
        areas={snap.areas}
        extPush={snap.extPush}
        syncStatus={snap.status}
        lastSeq={snap.lastSeq}
        outboxCount={snap.outboxCount}
        bearerToken={snap.bearerToken}
        onClose={() => setSettingsOpen(false)}
        onSaveToken={(tok) => engine.setBearerToken(tok)}
        onCreateShortcutToken={(label) => engine.createShortcutToken(label)}
        onCreateArea={(input) => engine.upsertArea(input)}
        onSyncNow={() => engine.syncNow()}
        onSyncGitHub={() => engine.syncGitHub()}
        onVerifyGmail={() => engine.verifyGmail()}
      />

      <TemplatesModal
        open={templatesOpen}
        bearerToken={snap.bearerToken}
        onClose={() => setTemplatesOpen(false)}
        onInstantiated={() => engine.syncNow()}
      />

      <EmailReaderModal
        link={emailLink}
        bearerToken={snap.bearerToken}
        onClose={() => setEmailLink(null)}
      />

      <FiltersModal
        open={filtersOpen}
        scope={scope}
        surfaceInboxInViews={surfaceInboxInViews}
        inboxCount={counts.inbox}
        surfaceReviewInViews={surfaceReviewInViews}
        reviewCount={counts.review}
        areaFilter={areaFilter}
        componentFilter={componentFilter}
        tagFilter={tagFilter}
        ownerFilter={ownerFilter}
        sourceFilter={sourceFilter}
        areas={snap.areas}
        openCountsByArea={openCountsByArea}
        components={componentCounts}
        tags={tagCounts}
        onChangeScope={setScopeForView}
        onChangeSurfaceInbox={setSurfaceInboxInViews}
        onChangeSurfaceReview={setSurfaceReviewInViews}
        onChangeArea={setAreaFilter}
        onChangeComponent={setComponentFilter}
        onChangeTag={setTagFilter}
        onChangeOwner={setOwnerFilter}
        onChangeSource={setSourceFilter}
        onReset={() => {
          setScopeForView('all');
          setSurfaceInboxInViews(true);
          setSurfaceReviewInViews(true);
          setAreaFilter(null);
          setComponentFilter(null);
          setTagFilter(null);
          setOwnerFilter('all');
          setSourceFilter('all');
        }}
        onClose={() => setFiltersOpen(false)}
      />

      <MoreModal
        open={moreOpen}
        waitingBadge={counts.waitingNeedsHuman}
        projectsCount={counts.projects}
        syncStatus={snap.status}
        lastSeq={snap.lastSeq}
        outboxCount={snap.outboxCount}
        extPush={snap.extPush}
        onSelectView={(v) => setView(v)}
        onOpenTemplates={() => setTemplatesOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenPalette={() => setPaletteOpen(true)}
        onSyncNow={() => void engine.syncNow()}
        onSyncGitHub={() => void engine.syncGitHub()}
        onClose={() => setMoreOpen(false)}
      />

      <SkipModal
        task={skipTarget}
        onConfirm={(task, reason) =>
          scheduleUndoAction(task, `Closing ${task.external_ref ?? `#${task.num}`} (${reason})`, () =>
            engine.completeTask(task.id, { status: 'wont_do', close_reason: reason }),
          )
        }
        onClose={() => setSkipTarget(null)}
      />

      <ParentCloseModal
        task={parentCloseTarget}
        openChildren={parentCloseTarget ? openChildrenByParent.get(parentCloseTarget.id) ?? [] : []}
        onConfirm={(task, cascade) => commitCompleteInPlace(task, cascade)}
        onClose={() => setParentCloseTarget(null)}
      />

      <DiscordModal
        task={discordTask}
        engine={engine}
        initialTab={discordModal?.mode === 'new' ? 'new' : 'auto'}
        onClose={() => setDiscordModal(null)}
      />
    </div>
  );
}
