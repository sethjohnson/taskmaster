import { useEffect, useMemo, useRef, useState } from 'react';
import { isTaskForToday, toLocalDateKey } from '../../src/shared/dates.ts';
import { TERMINAL_STATUSES, type TaskLink, type TaskView } from '../../src/shared/types.ts';
import { CaptureModal } from './components/CaptureModal.tsx';
import { CommandPalette, type PaletteAction } from './components/CommandPalette.tsx';
import { EmailReaderModal } from './components/EmailReaderModal.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { TaskModal } from './components/TaskModal.tsx';
import { TaskRow } from './components/TaskRow.tsx';
import { TemplatesModal } from './components/TemplatesModal.tsx';
import { SyncEngine, type EngineSnapshot } from './sync/engine.ts';

type PrimaryViewKey = 'inbox' | 'today' | 'ready' | 'waiting' | 'errands' | 'projects';
type ViewKey = PrimaryViewKey | 'closed';

const NAV_ITEMS: Array<{ key: PrimaryViewKey; label: string; short: string; chord: string }> = [
  { key: 'inbox', label: 'Inbox', short: 'Inbox', chord: 'G I' },
  { key: 'today', label: 'Today', short: 'Today', chord: 'G T' },
  { key: 'ready', label: 'Ready', short: 'Ready', chord: 'G R' },
  { key: 'waiting', label: 'Waiting & Review', short: 'Wait', chord: 'G W' },
  { key: 'errands', label: 'Errands & Lists', short: 'Lists', chord: 'G E' },
  { key: 'projects', label: 'Projects', short: 'Proj', chord: 'G P' },
];

export function App() {
  const engineRef = useRef<SyncEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SyncEngine();
  }
  const engine = engineRef.current;

  const [snap, setSnap] = useState<EngineSnapshot>(() => engine.getSnapshot());
  const [view, setView] = useState<ViewKey>('today');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'local' | 'github'>('all');
  const [search, setSearch] = useState('');
  const [hideDoneSteps, setHideDoneSteps] = useState(true);
  const [wakeLockActive, setWakeLockActive] = useState(false);

  const [captureOpen, setCaptureOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [emailLink, setEmailLink] = useState<TaskLink | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});

  const searchRef = useRef<HTMLInputElement>(null);
  const pendingChord = useRef<string | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    const unsub = engine.subscribe(setSnap);
    void engine.init();
    return unsub;
  }, [engine]);

  // Keyboard shortcuts: Cmd/Ctrl+K, C capture, / search, G+{I,T,R,W,E}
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
      if (inInput || captureOpen || paletteOpen || settingsOpen || selectedTaskId) {
        return;
      }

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
      } else if (key === 'c') {
        e.preventDefault();
        setCaptureOpen(true);
      } else if (key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [captureOpen, paletteOpen, settingsOpen, selectedTaskId]);

  const nowIso = new Date().toISOString();
  const openSet = useMemo(
    () => new Set(snap.tasks.filter((t) => !TERMINAL_STATUSES.has(t.status)).map((t) => t.id)),
    [snap.tasks],
  );
  const hasOpenBlocker = (t: TaskView) => t.blocked_by.some((id) => openSet.has(id));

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
      .filter((t) => childrenByParent.has(t.id))
      .map((parent) => {
        const children = childrenByParent.get(parent.id) ?? [];
        const doneCount = children.filter((c) => TERMINAL_STATUSES.has(c.status)).length;
        return { parent, children, doneCount };
      });
  }, [snap.tasks]);

  const counts = useMemo(() => {
    const inbox = snap.tasks.filter((t) => t.status === 'triage').length;
    const today = snap.tasks.filter((t) => isTaskForToday(t, nowIso) && !hasOpenBlocker(t)).length;
    const ready = snap.tasks.filter(
      (t) => (t.status === 'ready' || t.status === 'deferred') && t.is_available && !hasOpenBlocker(t),
    ).length;
    const waiting = snap.tasks.filter(
      (t) => t.status === 'waiting_on_human' || t.status === 'waiting_on_agent' || t.status === 'in_review',
    ).length;
    const errands = snap.tasks.filter(
      (t) =>
        !TERMINAL_STATUSES.has(t.status) &&
        (t.area === 'errands' || t.area === 'shopping' || t.checklist.length > 0),
    ).length;
    return { inbox, today, ready, waiting, errands, projects: projects.length };
  }, [snap.tasks, nowIso, openSet, projects.length]);

  const areas = useMemo(() => {
    const set = new Set<string>();
    for (const t of snap.tasks) set.add(t.area);
    return Array.from(set).sort();
  }, [snap.tasks]);

  const visibleTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snap.tasks.filter((t) => {
      if (areaFilter !== 'all' && t.area !== areaFilter) return false;
      if (sourceFilter !== 'all' && t.source_kind !== sourceFilter) return false;
      if (
        q &&
        !t.title.toLowerCase().includes(q) &&
        !t.area.toLowerCase().includes(q) &&
        !t.notes.toLowerCase().includes(q)
      ) {
        return false;
      }

      if (view === 'inbox') return t.status === 'triage';
      if (view === 'today') return isTaskForToday(t, nowIso) && !hasOpenBlocker(t);
      if (view === 'ready') {
        return (t.status === 'ready' || t.status === 'deferred') && t.is_available && !hasOpenBlocker(t);
      }
      if (view === 'waiting') {
        return t.status === 'waiting_on_human' || t.status === 'waiting_on_agent' || t.status === 'in_review';
      }
      if (view === 'errands') {
        return (
          !TERMINAL_STATUSES.has(t.status) &&
          (t.area === 'errands' || t.area === 'shopping' || t.checklist.length > 0)
        );
      }
      if (view === 'projects') {
        return Boolean(t.parent_id);
      }
      return TERMINAL_STATUSES.has(t.status);
    });
  }, [snap.tasks, view, areaFilter, sourceFilter, search, nowIso, openSet]);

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
    { id: 'sync', label: 'Sync Now', run: () => void engine.syncNow() },
    { id: 'sync-gh', label: 'Sync GitHub Issues', run: () => void engine.syncGitHub() },
    { id: 'templates', label: 'Open Checklist Templates', run: () => setTemplatesOpen(true) },
    { id: 'settings', label: 'Open Sync & iPhone Setup', run: () => setSettingsOpen(true) },
  ];

  const todayKey = toLocalDateKey();
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrowKey = toLocalDateKey(tomorrowDate);

  const renderTaskRow = (task: TaskView) => (
    <TaskRow
      key={task.id}
      task={task}
      onOpen={(t) => setSelectedTaskId(t.id)}
      onOpenEmail={(link) => setEmailLink(link)}
      onComplete={(t) => void engine.completeTask(t.id, { status: 'done' })}
      onPlanToday={(t) =>
        void engine.updateTask(t.id, {
          status: t.status === 'triage' ? 'ready' : t.status,
          planned_for: todayKey,
          day_slot: 'day',
        })
      }
      onDeferTomorrow={(t) =>
        void engine.updateTask(t.id, {
          status: 'deferred',
          defer_at: tomorrowKey,
          planned_for: tomorrowKey,
        })
      }
      onWontDo={(t) => void engine.completeTask(t.id, { status: 'wont_do' })}
    />
  );

  const daytimeToday = visibleTasks.filter((t) => t.day_slot !== 'evening');
  const eveningToday = visibleTasks.filter((t) => t.day_slot === 'evening');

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
                : snap.outboxCount > 0
                  ? `queued (${snap.outboxCount})`
                  : `#${snap.lastSeq}`}
          </button>
        </div>

        <button type="button" className="btn btn-primary" onClick={() => setCaptureOpen(true)}>
          + New Task (C)
        </button>

        <nav className="nav-list" aria-label="Task views">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`nav-btn${view === item.key ? ' active' : ''}`}
              onClick={() => setView(item.key)}
            >
              <span>{item.label}</span>
              <span className="nav-count">{counts[item.key]}</span>
            </button>
          ))}
          <button
            type="button"
            className={`nav-btn${view === 'closed' ? ' active' : ''}`}
            onClick={() => setView('closed')}
          >
            <span>Closed</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <button type="button" className="btn btn-sm" onClick={() => setTemplatesOpen(true)}>
            Templates
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setPaletteOpen(true)}>
            Command Palette (⌘K)
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>
            iPhone & Token Setup
          </button>
        </div>
      </aside>

      <main className="main-pane">
        <header className="topbar">
          <h1 className="topbar-title">
            {NAV_ITEMS.find((n) => n.key === view)?.label ?? 'Closed Tasks'}
          </h1>
          <div className="topbar-actions">
            <input
              ref={searchRef}
              className="search-input"
              type="search"
              placeholder="Filter (/)"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button type="button" className="btn btn-sm" onClick={() => setTemplatesOpen(true)}>
              Templates
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setPaletteOpen(true)}>
              ⌘K
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>
              Sync
            </button>
          </div>
        </header>

        <div className="filter-strip">
          <button
            type="button"
            className={`chip${areaFilter === 'all' ? ' active' : ''}`}
            onClick={() => setAreaFilter('all')}
          >
            All areas
          </button>
          {areas.map((a) => (
            <button
              key={a}
              type="button"
              className={`chip${areaFilter === a ? ' active' : ''}`}
              onClick={() => setAreaFilter(a)}
            >
              {a}
            </button>
          ))}
          <button
            type="button"
            className={`chip${sourceFilter === 'github' ? ' active' : ''}`}
            onClick={() => setSourceFilter(sourceFilter === 'github' ? 'all' : 'github')}
          >
            GitHub only
          </button>
        </div>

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

          {view === 'today' ? (
            <>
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
            </>
          ) : view === 'errands' ? (
            <>
              <div className="banner">
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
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
                    <div key={task.id} className="errand-card">
                      <div className="dialog-header">
                        <strong style={{ cursor: 'pointer' }} onClick={() => setSelectedTaskId(task.id)}>
                          #{task.num} {task.title}
                        </strong>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void engine.completeTask(task.id, { status: 'done' })}
                        >
                          Done
                        </button>
                      </div>
                      {steps.length > 0 ? (
                        <div className="task-list">
                          {steps.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              className={`errand-item${item.checked ? ' checked' : ''}`}
                              onClick={() => void engine.toggleChecklistItem(task.id, item)}
                            >
                              <span className="errand-box">{item.checked ? '✓' : ''}</span>
                              <span>{item.label}</span>
                            </button>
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
                <div className="empty-state">No active errands or checklist tasks.</div>
              )}
            </>
          ) : view === 'projects' ? (
            projects.length > 0 ? (
              projects.map(({ parent, children, doneCount }) => {
                const q = search.trim().toLowerCase();
                const filteredChildren = children.filter((c) => {
                  if (areaFilter !== 'all' && c.area !== areaFilter) return false;
                  if (
                    q &&
                    !c.title.toLowerCase().includes(q) &&
                    !c.notes.toLowerCase().includes(q)
                  ) {
                    return false;
                  }
                  return true;
                });
                const isCollapsed = Boolean(collapsedProjects[parent.id]);
                const pct = children.length > 0 ? Math.round((doneCount / children.length) * 100) : 0;
                const activeChildren = filteredChildren.filter((c) => !TERMINAL_STATUSES.has(c.status));
                const closedChildren = filteredChildren.filter((c) => TERMINAL_STATUSES.has(c.status));
                return (
                  <div key={parent.id} className="project-card">
                    <div className="dialog-header">
                      <div>
                        <strong style={{ cursor: 'pointer' }} onClick={() => setSelectedTaskId(parent.id)}>
                          #{parent.num} {parent.title}
                        </strong>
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
              <div className="empty-state">No parent projects with subtasks yet.</div>
            )
          ) : view === 'waiting' ? (
            <>
              {(
                [
                  ['waiting_on_human', 'Waiting on Me'],
                  ['in_review', 'Needs Verification / In Review'],
                  ['waiting_on_agent', 'Waiting on Agent'],
                ] as const
              ).map(([st, label]) => {
                const group = visibleTasks.filter((t) => t.status === st);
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
            <div className="task-list">{visibleTasks.map(renderTaskRow)}</div>
          ) : (
            <div className="empty-state">No tasks in this view.</div>
          )}
        </div>
      </main>

      <button
        type="button"
        className="fab"
        aria-label="New task"
        onClick={() => setCaptureOpen(true)}
      >
        +
      </button>

      <nav className="mobile-nav" aria-label="Mobile navigation">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`mobile-nav-btn${view === item.key ? ' active' : ''}`}
            onClick={() => setView(item.key)}
          >
            <span>{item.short}</span>
            <span className="nav-count">{counts[item.key]}</span>
          </button>
        ))}
      </nav>

      <CaptureModal
        open={captureOpen}
        defaultArea={areaFilter === 'all' ? 'inbox' : areaFilter}
        onClose={() => setCaptureOpen(false)}
        onQuickCapture={(text, url) => engine.captureQuick(text, url)}
        onCreateStructured={async (input) => {
          await engine.createTask(input);
        }}
      />

      <TaskModal
        task={selectedTask}
        onClose={() => setSelectedTaskId(null)}
        onOpenEmail={(link) => setEmailLink(link)}
        onSave={(id, patch) => engine.updateTask(id, patch)}
        onComplete={(id, st) => engine.completeTask(id, { status: st })}
        onHandoff={(id, to, reason) => engine.handoffTask(id, { to, reason })}
        onToggleChecklist={(id, item) => engine.toggleChecklistItem(id, item)}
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
        syncStatus={snap.status}
        lastSeq={snap.lastSeq}
        outboxCount={snap.outboxCount}
        bearerToken={snap.bearerToken}
        onClose={() => setSettingsOpen(false)}
        onSaveToken={(tok) => engine.setBearerToken(tok)}
        onCreateShortcutToken={(label) => engine.createShortcutToken(label)}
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
    </div>
  );
}
