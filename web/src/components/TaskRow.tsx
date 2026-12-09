import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_AUTO_CHECK_TIMEOUT_HOURS,
  formatRemainingAutoWindow,
  getActiveSoftFinishItem,
  getPendingAutoCheckItem,
  getTimedOutAutoCheckItem,
  isItemAutoArmed,
  isItemAutoMatched,
  isItemAutoTimedOut,
  isTaskSoftFinished,
} from '../../../src/shared/autoCheck.ts';
import { toLocalDateKey } from '../../../src/shared/dates.ts';
import {
  countVisibleChecklist,
  getVisibleChecklist,
  isDecisionItem,
  resolveEffectiveTaskFields,
} from '../../../src/shared/decisions.ts';
import { compactWebLinkLabel } from '../../../src/shared/linkLabels.ts';
import {
  TERMINAL_STATUSES,
  type ChecklistItem,
  type TaskLink,
  type TaskView,
  type UnpackDetailLevel,
} from '../../../src/shared/types.ts';
import { externalLinkProps, useExternalBrowserTarget } from '../externalLinks.ts';
import { AutoCheckStepControls } from './AutoCheckStepControls.tsx';
import { DecisionStepCard } from './DecisionStepCard.tsx';
import { isDiscordLink } from './DiscordModal.tsx';
import { StepRichLabel } from './StepLinkPills.tsx';
import { UnpackStepPopover } from './UnpackStepPopover.tsx';

interface TaskRowProps {
  task: TaskView;
  activeView: string;
  filteredArea: string | null;
  parentTask?: TaskView | null;
  childTasksById?: ReadonlyMap<string, TaskView>;
  focused?: boolean;
  justCompleted?: boolean;
  closingRemotePending?: boolean;
  onOpen: (task: TaskView) => void;
  onOpenTaskById?: (taskId: string) => void;
  onOpenEmail: (link: TaskLink) => void;
  onOpenDiscord: (task: TaskView, mode?: 'new' | 'manage') => void;
  onToggleChecklist: (taskId: string, item: ChecklistItem) => Promise<void>;
  onSelectDecision: (
    taskId: string,
    item: ChecklistItem,
    optionKey: string | null,
  ) => Promise<void>;
  onUnpackStep?: (
    item: ChecklistItem,
    options: { mode: 'empty' | 'ollama'; detail_level: UnpackDetailLevel; openDiscord?: boolean },
  ) => Promise<TaskView>;
  onFoldFromToday?: (task: TaskView) => void;
  onSoftFinish: (task: TaskView, item?: ChecklistItem) => void;
  onWakeSoftFinish: (task: TaskView) => void;
  onVerifyAutoCheck: (task: TaskView) => Promise<void>;
  onApprove: (task: TaskView) => void;
  onDismissReview: (task: TaskView) => void;
  onComplete: (task: TaskView) => void;
  onReopen: (task: TaskView) => void;
  onPlanToday: (task: TaskView) => void;
  onDeferTomorrow: (task: TaskView) => void;
  onWontDo: (task: TaskView) => void;
}

function cleanLocalNotePreview(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactEmailLabel(label: string): string {
  const cleaned = label
    .trim()
    .replace(/^open\s+/i, '')
    .replace(/\s*(?:e-?mail|gmail)$/i, '')
    .trim();
  return /^(?:e-?mail|gmail)$/i.test(cleaned) ? '' : cleaned;
}

function compactGithubLabel(label: string): string {
  const trimmed = label.trim();
  const match = trimmed.match(/#(\d+)$/);
  return match ? `#${match[1]}` : trimmed;
}

function isGenericUrlLabel(label: string): boolean {
  return /^(?:source|reference|link|open link|url)$/i.test(label.trim());
}

function isGenericFileLabel(label: string): boolean {
  return /^(?:checklist file|file|source file)$/i.test(label.trim());
}

export function TaskRow({
  task,
  activeView,
  filteredArea,
  parentTask = null,
  childTasksById,
  focused = false,
  justCompleted = false,
  closingRemotePending = false,
  onOpen,
  onOpenTaskById,
  onOpenEmail,
  onOpenDiscord,
  onToggleChecklist,
  onSelectDecision,
  onUnpackStep,
  onFoldFromToday,
  onSoftFinish,
  onWakeSoftFinish,
  onVerifyAutoCheck,
  onApprove,
  onDismissReview,
  onComplete,
  onReopen,
  onPlanToday,
  onDeferTomorrow,
  onWontDo,
}: TaskRowProps) {
  const [offsetX, setOffsetX] = useState(0);
  const [stepsExpanded, setStepsExpanded] = useState(false);
  const [unpackingItemId, setUnpackingItemId] = useState<string | null>(null);
  const [checkingAuto, setCheckingAuto] = useState(false);
  const [externalBrowser] = useExternalBrowserTarget();
  const startX = useRef<number | null>(null);
  const startY = useRef<number | null>(null);
  const swiping = useRef(false);
  const discordHoldTimer = useRef<number | null>(null);
  const discordHoldOrigin = useRef<{ x: number; y: number } | null>(null);
  const discordLongPressFired = useRef(false);

  useEffect(() => {
    return () => {
      if (discordHoldTimer.current !== null) {
        window.clearTimeout(discordHoldTimer.current);
      }
    };
  }, []);

  function clearDiscordHold() {
    if (discordHoldTimer.current !== null) {
      window.clearTimeout(discordHoldTimer.current);
      discordHoldTimer.current = null;
    }
    discordHoldOrigin.current = null;
  }

  function handleDiscordPointerDown(e: React.PointerEvent<HTMLElement>) {
    e.stopPropagation();
    if (e.button !== 0) return;
    discordLongPressFired.current = false;
    clearDiscordHold();
    discordHoldOrigin.current = { x: e.clientX, y: e.clientY };
    discordHoldTimer.current = window.setTimeout(() => {
      discordHoldTimer.current = null;
      discordHoldOrigin.current = null;
      discordLongPressFired.current = true;
      onOpenDiscord(task, 'manage');
    }, 420);
  }

  function handleDiscordPointerMove(e: React.PointerEvent<HTMLElement>) {
    const origin = discordHoldOrigin.current;
    if (!origin) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 10) {
      clearDiscordHold();
    }
  }

  function handleDiscordPointerEnd(e: React.PointerEvent<HTMLElement>) {
    e.stopPropagation();
    clearDiscordHold();
  }

  function handleDiscordContextMenu(e: React.MouseEvent<HTMLElement>) {
    e.preventDefault();
    e.stopPropagation();
    clearDiscordHold();
    if (discordLongPressFired.current) return;
    onOpenDiscord(task, 'manage');
  }

  const isClosed = task.status === 'done' || task.status === 'wont_do';
  const isTentative = task.status === 'in_review';
  const isSoftFinished = isTaskSoftFinished(task);
  const softFinishItem = getActiveSoftFinishItem(task);
  const timedOutAutoItem = getTimedOutAutoCheckItem(task);
  const pendingAutoItem = getPendingAutoCheckItem(task);
  const effective = resolveEffectiveTaskFields(task);
  const visibleChecklist = getVisibleChecklist(task.checklist);
  const checklistCounts = countVisibleChecklist(task.checklist);
  const todayKey = toLocalDateKey();

  const linkedChildren: TaskView[] = [];
  for (const item of visibleChecklist) {
    if (item.child_task_id && childTasksById) {
      const child = childTasksById.get(item.child_task_id);
      if (child) linkedChildren.push(child);
    }
  }
  const unpackedCount = linkedChildren.length;
  const unpackedInTodayCount = linkedChildren.filter(
    (c) => !TERMINAL_STATUSES.has(c.status) && Boolean(c.planned_for && c.planned_for <= todayKey),
  ).length;
  const checkedCount = visibleChecklist.reduce((acc, item) => {
    if (item.child_task_id && childTasksById) {
      const child = childTasksById.get(item.child_task_id);
      if (child) return acc + (TERMINAL_STATUSES.has(child.status) ? 1 : 0);
    }
    return acc + (item.checked ? 1 : 0);
  }, 0);
  const allStepsComplete =
    !isClosed &&
    unpackedCount > 0 &&
    visibleChecklist.length > 0 &&
    checkedCount === visibleChecklist.length;
  const showParentBreadcrumb = Boolean(parentTask) && activeView !== 'projects';
  const canFoldOutOfToday =
    Boolean(parentTask) &&
    activeView === 'today' &&
    Boolean(task.planned_for) &&
    !isClosed &&
    Boolean(onFoldFromToday);

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.pointerType !== 'touch' || isClosed) return;
    startX.current = e.clientX;
    startY.current = e.clientY;
    swiping.current = false;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture unavailable
    }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (startX.current === null || startY.current === null) return;
    const dx = e.clientX - startX.current;
    const dy = e.clientY - startY.current;
    if (!swiping.current && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      swiping.current = true;
    }
    if (swiping.current) {
      setOffsetX(Math.max(-110, Math.min(110, dx)));
    }
  }

  function resetGesture(e: React.PointerEvent<HTMLDivElement>) {
    startX.current = null;
    startY.current = null;
    swiping.current = false;
    setOffsetX(0);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const wasSwiping = swiping.current;
    const finalOffset = offsetX;
    resetGesture(e);
    if (!wasSwiping || isClosed) return;
    if (finalOffset > 72) {
      onComplete(task);
    } else if (finalOffset < -72) {
      if (activeView === 'inbox') {
        onPlanToday(task);
      } else {
        onDeferTomorrow(task);
      }
    }
  }

  // Keep Proof Email and email links first; hide Discord links in open rows since the right-side chat button handles them
  const linkPriority = (l: TaskLink) =>
    isDiscordLink(l) ? 2 : l.label.toLowerCase().includes('proof') ? 1 : 0;
  const orderedLinks = [...task.links].sort((a, b) => linkPriority(b) - linkPriority(a));
  const primaryDiscordLink = orderedLinks.find(isDiscordLink) ?? null;
  const pillLinks = isClosed ? orderedLinks : orderedLinks.filter((l) => !isDiscordLink(l));

  // Build plain-text dot-separated metadata segments
  const metaSegments: Array<{ text: string; tone?: 'danger' | 'warn' | 'ok' | 'accent' }> = [
    { text: `#${task.num}` },
  ];

  if (task.area && task.area !== filteredArea) {
    metaSegments.push({ text: task.component ? `${task.area}/${task.component}` : task.area });
  } else if (task.component) {
    metaSegments.push({ text: task.component });
  }

  if (task.source_kind === 'github') {
    metaSegments.push({ text: 'GH' });
  }

  if (task.status === 'triage') {
    metaSegments.push({ text: 'Triage', tone: 'warn' });
  } else if (isTentative) {
    metaSegments.push({
      text: task.review_note ? `In review · ${task.review_note}` : 'In review',
      tone: 'ok',
    });
  } else if (task.status === 'waiting_on_human' && activeView !== 'waiting') {
    metaSegments.push({ text: 'Waiting on me', tone: 'warn' });
  } else if (task.status === 'waiting_on_agent') {
    metaSegments.push({
      text: task.lease ? `@${task.lease.agent_id}` : 'Waiting on agent',
      tone: 'accent',
    });
  } else if (task.lease) {
    metaSegments.push({ text: `@${task.lease.agent_id}`, tone: 'accent' });
  }

  if (task.planned_for && !(activeView === 'today' && task.planned_for <= todayKey)) {
    metaSegments.push({
      text: `${task.planned_for === todayKey ? 'today' : `plan ${task.planned_for}`}${task.day_slot === 'evening' ? ' eve' : ''}`,
    });
  }

  if (task.deadline_at) {
    metaSegments.push({
      text: task.is_overdue
        ? `overdue ${task.deadline_at.slice(0, 10)}`
        : `due ${task.deadline_at.slice(0, 10)}`,
      tone: task.is_overdue ? 'danger' : undefined,
    });
  }

  if (!task.is_available && task.defer_at) {
    metaSegments.push({ text: `defer ${task.defer_at.slice(0, 10)}` });
  }

  if (task.blocked_by.length > 0) {
    metaSegments.push({ text: `blocked (${task.blocked_by.length})` });
  }

  if (closingRemotePending) {
    metaSegments.push({ text: 'closing on GitHub… (tap ✓ to cancel)', tone: 'warn' });
  }

  for (const tag of task.tags.slice(0, 2)) {
    metaSegments.push({ text: `#${tag}` });
  }

  const localNote =
    !isTentative && task.source_kind === 'local' && task.notes
      ? cleanLocalNotePreview(task.notes)
      : '';

  const swipeDir = offsetX > 18 ? 'right' : offsetX < -18 ? 'left' : null;
  const swipeReady = Math.abs(offsetX) > 72;
  const checkStateClass = isClosed
    ? ' done'
    : isTentative
      ? ' tentative'
      : isSoftFinished
        ? ' state-soft-finished'
        : task.status === 'triage'
          ? ' state-triage'
          : task.status === 'waiting_on_agent' || Boolean(task.lease)
            ? ' state-agent'
            : task.status === 'waiting_on_human'
              ? ' state-human'
              : '';

  return (
    <div
      className={`task-row-wrap${focused ? ' row-focused' : ''}${isClosed ? ' row-closed' : isTentative ? ' row-tentative' : ''}${justCompleted ? ' just-completed' : ''}`}
      data-task-id={task.id}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          onOpen(task);
        }
      }}
    >
      {swipeDir && (
        <div
          className={`swipe-reveal ${swipeDir}${swipeReady ? ' armed' : ''}`}
          aria-hidden="true"
        >
          {swipeDir === 'right'
            ? 'Done'
            : activeView === 'inbox'
              ? 'Today'
              : 'Tomorrow'}
        </div>
      )}

      <div
        className={`task-row${
          task.status === 'in_review'
            ? ' tentative-done'
            : isSoftFinished
              ? ' soft-finished'
              : timedOutAutoItem
                ? ' auto-timed-out'
                : ''
        }${showParentBreadcrumb ? ' child-surfaced' : ''}`}
        style={offsetX !== 0 ? { transform: `translateX(${offsetX}px)` } : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={resetGesture}
      >
        <button
          type="button"
          className={`check-circle${checkStateClass}${showParentBreadcrumb ? ' child-ring' : ''}${justCompleted ? ' pop' : ''}`}
          aria-label={
            isClosed
              ? `Reopen ${task.title}`
              : isTentative
                ? `Confirm ${task.title} done`
                : isSoftFinished
                  ? `Hard finish ${task.title}`
                  : `Mark ${task.title} done`
          }
          title={isSoftFinished ? 'Tap to hard-finish now (stops watching Gmail)' : undefined}
          onClick={() => (isClosed ? onReopen(task) : onComplete(task))}
        >
          {isClosed ? (
            <svg className="check-svg" viewBox="0 0 24 24" aria-hidden="true">
              <polyline points="5 12.5 10 17.5 19 7" />
            </svg>
          ) : isTentative ? (
            <svg className="check-state-svg" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7.2" strokeWidth="1.6" strokeDasharray="3 2.4" />
              <polyline points="5.6 9.3 8 11.6 12.6 6.8" strokeWidth="1.8" />
            </svg>
          ) : isSoftFinished ? (
            <svg className="check-state-svg" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7.2" strokeWidth="1.6" strokeDasharray="3 2.2" />
              <path d="M9 5.3v3.9l2.6 1.5" strokeWidth="1.6" />
            </svg>
          ) : task.status === 'triage' ? (
            <svg className="check-state-svg" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7.2" strokeWidth="1.6" strokeDasharray="2.8 2.4" />
            </svg>
          ) : task.status === 'waiting_on_agent' || Boolean(task.lease) ? (
            <svg className="check-state-svg" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7.2" strokeWidth="1.5" opacity="0.28" />
              <path d="M9 1.8A7.2 7.2 0 1 1 3.9 14.1" strokeWidth="1.75" />
              <circle cx="9" cy="9" r="2.2" fill="currentColor" stroke="none" />
            </svg>
          ) : task.status === 'waiting_on_human' ? (
            <svg className="check-state-svg" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7.2" strokeWidth="1.55" />
              <line x1="7.2" y1="6.3" x2="7.2" y2="11.7" strokeWidth="1.65" />
              <line x1="10.8" y1="6.3" x2="10.8" y2="11.7" strokeWidth="1.65" />
            </svg>
          ) : (
            <svg className="check-state-svg" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="7.2" strokeWidth="1.55" />
            </svg>
          )}
        </button>

        <div className="task-body" onClick={() => onOpen(task)}>
          {showParentBreadcrumb && parentTask && (
            <button
              type="button"
              className="parent-crumb-pill"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onOpenTaskById?.(parentTask.id);
              }}
            >
              <svg className="parent-crumb-icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 3v6h8" />
                <polyline points="9 6 12 9 9 12" />
              </svg>
              <span className="parent-crumb-text">
                #{parentTask.num} {parentTask.title}
              </span>
            </button>
          )}
          <div
            className={`task-title${
              isClosed ? ' done-text' : isTentative ? ' tentative-text' : ''
            }`}
          >
            {effective.title}
          </div>

          {isSoftFinished && softFinishItem?.auto_check && (
            <div
              className="auto-status-banner snoozed"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <span>
                Snoozed · waiting for Gmail confirm
                {softFinishItem.auto_check.expires_at
                  ? ` · wakes in ${formatRemainingAutoWindow(softFinishItem.auto_check.expires_at)}`
                  : ''}
              </span>
              <div className="auto-step-actions">
                <button
                  type="button"
                  className="auto-mini-btn"
                  disabled={checkingAuto}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setCheckingAuto(true);
                    try {
                      await onVerifyAutoCheck(task);
                    } finally {
                      setCheckingAuto(false);
                    }
                  }}
                >
                  {checkingAuto ? 'Checking…' : 'Check now'}
                </button>
                <button
                  type="button"
                  className="auto-mini-btn hard"
                  onClick={(e) => {
                    e.stopPropagation();
                    onComplete(task);
                  }}
                >
                  Hard finish
                </button>
                <button
                  type="button"
                  className="auto-mini-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onWakeSoftFinish(task);
                  }}
                >
                  Wake
                </button>
              </div>
            </div>
          )}

          {!isSoftFinished && timedOutAutoItem?.auto_check && (
            <div className="auto-status-banner timedout">
              <span>
                Reawakened · no confirmation after{' '}
                {timedOutAutoItem.auto_check.timeout_hours ?? DEFAULT_AUTO_CHECK_TIMEOUT_HOURS}h
              </span>
            </div>
          )}

          {localNote && <div className="task-notes-preview">{localNote}</div>}

          {pillLinks.length > 0 && (
            <div className="link-pills" onPointerDown={(e) => e.stopPropagation()}>
              {pillLinks.map((link, idx) => {
                const isGmail = link.kind === 'gmail' || link.url.includes('mail.google.com');
                if (isGmail) {
                  const shortLabel = compactEmailLabel(link.label);
                  return (
                    <button
                      key={`${link.url}-${idx}`}
                      type="button"
                      className={`link-pill gmail${shortLabel ? '' : ' icon-only'}`}
                      aria-label={link.label}
                      title={link.label}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenEmail(link);
                      }}
                    >
                      <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <rect x="3" y="5" width="18" height="14" rx="2.5" />
                        <path d="M4 7l8 6 8-6" />
                      </svg>
                      {shortLabel ? <span className="link-pill-text">{shortLabel}</span> : null}
                    </button>
                  );
                }
                const isDiscord = isDiscordLink(link);
                if (isDiscord) {
                  return (
                    <a
                      key={`${link.url}-${idx}`}
                      {...externalLinkProps(link.url, { target: externalBrowser })}
                      className="link-pill discord icon-only"
                      aria-label={link.label}
                      title={link.label}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9.5L5 20v-4.2A2.5 2.5 0 0 1 4 13.5v-8A2.5 2.5 0 0 1 6.5 3z" />
                      </svg>
                    </a>
                  );
                }
                const isGithub = link.kind === 'github' || /github\.com\//i.test(link.url);
                if (isGithub) {
                  const shortLabel = compactGithubLabel(link.label);
                  return (
                    <a
                      key={`${link.url}-${idx}`}
                      {...externalLinkProps(link.url, { target: externalBrowser })}
                      className="link-pill github"
                      aria-label={link.label}
                      title={link.label}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <svg className="link-pill-icon fill" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M8 0.5a7.5 7.5 0 0 0-2.37 14.62c.38.07.52-.16.52-.36v-1.3c-2.1.46-2.55-.89-2.55-.89-.34-.88-.84-1.11-.84-1.11-.69-.47.05-.46.05-.46.76.05 1.16.78 1.16.78.68 1.16 1.77.82 2.2.63.07-.49.26-.82.48-1.01-1.68-.19-3.44-.84-3.44-3.73 0-.82.3-1.5.78-2.02-.08-.19-.34-.96.07-2 0 0 .64-.2 2.08.78a7.2 7.2 0 0 1 3.78 0c1.44-.98 2.08-.78 2.08-.78.41 1.04.15 1.81.07 2 .49.52.78 1.2.78 2.02 0 2.9-1.77 3.54-3.45 3.72.27.23.51.7.51 1.41v2.09c0 .2.14.43.52.36A7.5 7.5 0 0 0 8 0.5z" />
                      </svg>
                      <span className="link-pill-text">{shortLabel}</span>
                    </a>
                  );
                }
                const isFile = link.kind === 'file';
                if (isFile) {
                  const iconOnly = isGenericFileLabel(link.label);
                  return (
                    <a
                      key={`${link.url}-${idx}`}
                      {...externalLinkProps(link.url, { target: externalBrowser })}
                      className={`link-pill file${iconOnly ? ' icon-only' : ''}`}
                      aria-label={link.label}
                      title={link.label}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 3h8l4 4v14H6z" />
                        <path d="M14 3v4h4" />
                      </svg>
                      {iconOnly ? null : <span className="link-pill-text">{link.label}</span>}
                    </a>
                  );
                }
                const displayLabel = compactWebLinkLabel(link.label, link.url);
                const iconOnly = isGenericUrlLabel(displayLabel);
                return (
                  <a
                    key={`${link.url}-${idx}`}
                    {...externalLinkProps(link.url, { target: externalBrowser })}
                    className={`link-pill${iconOnly ? ' icon-only' : ''}`}
                    aria-label={displayLabel}
                    title={link.label !== displayLabel ? `${displayLabel} — ${link.label}` : link.label}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {iconOnly ? (
                      <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M14 4h6v6" />
                        <path d="M10 14L20 4" />
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                      </svg>
                    ) : (
                      <span className="link-pill-text">{displayLabel}</span>
                    )}
                  </a>
                );
              })}
            </div>
          )}

          <div className="task-meta-line">
            {metaSegments.map((seg, idx) => (
              <span key={`${seg.text}-${idx}`}>
                {idx > 0 ? <span className="meta-dot"> · </span> : null}
                <span className={seg.tone ? `meta-${seg.tone}` : undefined}>{seg.text}</span>
              </span>
            ))}
            {task.checklist.length > 0 && (
              <span>
                <span className="meta-dot"> · </span>
                <button
                  type="button"
                  className={`steps-toggle-btn${stepsExpanded ? ' open' : ''}${checklistCounts.pendingDecisions > 0 ? ' decision-pending' : ''}`}
                  aria-expanded={stepsExpanded}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setStepsExpanded((v) => !v);
                  }}
                >
                  <span>
                    {checklistCounts.pendingDecisions > 0
                      ? `Decide · ${checkedCount}/${visibleChecklist.length}`
                      : isSoftFinished
                        ? `${checkedCount}/${visibleChecklist.length} steps · snoozed`
                        : pendingAutoItem
                          ? `${checkedCount}/${visibleChecklist.length} steps · auto`
                          : stepsExpanded && unpackedCount > 0
                            ? `${checkedCount}/${visibleChecklist.length} steps · ${unpackedCount} unpacked`
                            : `${checkedCount}/${visibleChecklist.length} steps`}
                  </span>
                  <svg className="steps-chevron" viewBox="0 0 16 16" aria-hidden="true">
                    <polyline points="4.5 6 8 9.5 11.5 6" />
                  </svg>
                </button>
                {!stepsExpanded && unpackedCount > 0 && (
                  <button
                    type="button"
                    className="unpacked-summary-chip"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setStepsExpanded(true);
                    }}
                  >
                    {unpackedCount} unpacked
                    {unpackedInTodayCount > 0 ? ` · ${unpackedInTodayCount} in Today` : ''}
                  </button>
                )}
              </span>
            )}
          </div>

          {canFoldOutOfToday && (
            <div
              className="today-child-mobile-actions"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="mini-fold-btn"
                onClick={() => onFoldFromToday?.(task)}
              >
                Fold out of Today
              </button>
            </div>
          )}

          {allStepsComplete && (
            <div
              className="all-steps-done-bar"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <span>All {visibleChecklist.length} steps done</span>
              <button
                type="button"
                className="btn btn-sm btn-ok"
                onClick={() => onComplete(task)}
              >
                Mark #{task.num} done
              </button>
            </div>
          )}

          {stepsExpanded && visibleChecklist.length > 0 && (
            <div
              className="inline-steps"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {visibleChecklist.map((item) => {
                if (isDecisionItem(item)) {
                  return (
                    <DecisionStepCard
                      key={item.id}
                      item={item}
                      allItems={task.checklist}
                      onSelectOption={(optionKey) => onSelectDecision(task.id, item, optionKey)}
                      onOpenEmail={onOpenEmail}
                    />
                  );
                }

                const linkedChild =
                  item.child_task_id && childTasksById
                    ? childTasksById.get(item.child_task_id) ?? null
                    : null;
                if (linkedChild) {
                  const childDone = TERMINAL_STATUSES.has(linkedChild.status);
                  const childVisible = getVisibleChecklist(linkedChild.checklist);
                  const childCounts = countVisibleChecklist(linkedChild.checklist);
                  const childInToday =
                    !childDone &&
                    Boolean(linkedChild.planned_for && linkedChild.planned_for <= todayKey);
                  return (
                    <div
                      key={item.id}
                      className={`linked-child-row${childDone ? ' done' : ''}`}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('button, a')) return;
                        e.stopPropagation();
                        onOpen(linkedChild);
                      }}
                    >
                      <button
                        type="button"
                        className={`linked-child-check${childDone ? ' done' : ''}`}
                        aria-label={
                          childDone
                            ? `Reopen sub-task #${linkedChild.num}`
                            : `Complete sub-task #${linkedChild.num}`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          if (childDone) onReopen(linkedChild);
                          else onComplete(linkedChild);
                        }}
                      >
                        {childDone ? (
                          <svg className="inline-step-svg" viewBox="0 0 24 24" aria-hidden="true">
                            <polyline points="5 12.5 10 17.5 19 7" />
                          </svg>
                        ) : null}
                      </button>
                      <div className="linked-child-body">
                        <div className="linked-child-title">{linkedChild.title}</div>
                        <div className="linked-child-meta">
                          <span>#{linkedChild.num}</span>
                          {childVisible.length > 0 && (
                            <span
                              className={`linked-child-badge${childCounts.pendingDecisions > 0 ? ' warn' : ''}`}
                            >
                              {childCounts.pendingDecisions > 0
                                ? `Decide · ${childCounts.checked}/${childVisible.length}`
                                : `${childCounts.checked}/${childVisible.length} steps`}
                            </span>
                          )}
                          {!childDone &&
                            (childInToday ? (
                              <span className="linked-child-badge in-today">In Today</span>
                            ) : (
                              <>
                                <span className="linked-child-badge">
                                  {linkedChild.planned_for
                                    ? `plan ${linkedChild.planned_for.slice(0, 10)}`
                                    : 'Folded'}
                                </span>
                                <button
                                  type="button"
                                  className="linked-child-pull-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onPlanToday(linkedChild);
                                  }}
                                >
                                  + Today
                                </button>
                              </>
                            ))}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="linked-child-open-btn"
                        aria-label={`Open sub-task #${linkedChild.num}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(linkedChild);
                        }}
                      >
                        <svg viewBox="0 0 16 16" aria-hidden="true">
                          <polyline points="6 4 10 8 6 12" />
                        </svg>
                      </button>
                    </div>
                  );
                }

                const hasAuto = Boolean(item.auto_check);
                const autoArmed = isItemAutoArmed(item);
                const autoTimedOut = isItemAutoTimedOut(item);
                const autoMatched = isItemAutoMatched(item);
                const canUnpack = !isClosed && !task.parent_id && Boolean(onUnpackStep);
                const isUnpacking = unpackingItemId === item.id;
                return (
                  <div
                    key={item.id}
                    className={`inline-step-item${item.checked ? ' checked' : ''}${
                      item.links?.length ? ' has-links' : ''
                    }${hasAuto ? ' auto-step' : ''}${autoArmed ? ' auto-armed' : ''}${
                      autoTimedOut ? ' auto-timedout' : ''
                    }${autoMatched ? ' auto-matched' : ''}${isUnpacking ? ' unpacking' : ''}`}
                    onClick={(e) => {
                      if ((e.target as HTMLElement).closest('a, button, .unpack-drawer')) return;
                      e.stopPropagation();
                      void onToggleChecklist(task.id, item);
                    }}
                  >
                    <div className="inline-step-main">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={item.checked}
                        aria-label={item.label}
                        className="inline-step-check-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onToggleChecklist(task.id, item);
                        }}
                      >
                        <span
                          className={`inline-step-box${
                            hasAuto && !item.checked
                              ? autoTimedOut
                                ? ' auto-warn-box'
                                : ' auto-wait-box'
                              : ''
                          }`}
                          aria-hidden="true"
                        >
                          {item.checked ? (
                            <svg className="inline-step-svg" viewBox="0 0 24 24">
                              <polyline points="5 12.5 10 17.5 19 7" />
                            </svg>
                          ) : hasAuto ? (
                            autoTimedOut ? (
                              <span className="inline-step-glyph">!</span>
                            ) : (
                              <svg className="inline-step-svg" viewBox="0 0 24 24">
                                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                                <polyline points="21 4 21 10 15 10" />
                              </svg>
                            )
                          ) : null}
                        </span>
                      </button>
                      <StepRichLabel
                        label={item.label}
                        links={item.links}
                        onOpenEmail={onOpenEmail}
                        className="inline-step-label"
                      />
                      {canUnpack && !item.checked && (
                        <button
                          type="button"
                          className={`step-unpack-btn${isUnpacking ? ' active' : ''}`}
                          aria-expanded={isUnpacking}
                          aria-label={`Unpack step "${item.label}" into a sub-task`}
                          title="Unpack step into a full sub-task"
                          onClick={(e) => {
                            e.stopPropagation();
                            setUnpackingItemId((cur) => (cur === item.id ? null : item.id));
                          }}
                        >
                          {isUnpacking ? (
                            'Unpack'
                          ) : (
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M14 4h6v6" />
                              <path d="M10 14L20 4" />
                              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                            </svg>
                          )}
                        </button>
                      )}
                    </div>
                    {isUnpacking && onUnpackStep && (
                      <UnpackStepPopover
                        item={item}
                        onUnpack={onUnpackStep}
                        onClose={() => setUnpackingItemId(null)}
                      />
                    )}
                    {hasAuto && (
                      <AutoCheckStepControls
                        task={task}
                        item={item}
                        onSoftFinish={onSoftFinish}
                        onWakeSoftFinish={onWakeSoftFinish}
                        onHardFinish={onComplete}
                        onVerifyAutoCheck={onVerifyAutoCheck}
                        onOpenEmail={onOpenEmail}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {!isClosed &&
          (primaryDiscordLink ? (
            <a
              {...externalLinkProps(primaryDiscordLink.url, { target: externalBrowser })}
              className={`row-discord-btn linked${task.lease ? ' leased' : ''}`}
              aria-label={`Open AI agent Discord thread for ${task.title} (hold for options)`}
              title="Tap to open AI agent Discord thread · Hold or right-click for menu"
              onPointerDown={handleDiscordPointerDown}
              onPointerMove={handleDiscordPointerMove}
              onPointerUp={handleDiscordPointerEnd}
              onPointerCancel={handleDiscordPointerEnd}
              onPointerLeave={handleDiscordPointerEnd}
              onContextMenu={handleDiscordContextMenu}
              onClick={(e) => {
                e.stopPropagation();
                if (discordLongPressFired.current) {
                  e.preventDefault();
                  discordLongPressFired.current = false;
                }
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9.5L5 20v-4.2A2.5 2.5 0 0 1 4 13.5v-8A2.5 2.5 0 0 1 6.5 3z" />
              </svg>
              <span className="row-discord-sparkle" aria-hidden="true">
                <svg viewBox="0 0 16 16">
                  <path d="M8 0.5 9.9 6.1 15.5 8 9.9 9.9 8 15.5 6.1 9.9 0.5 8 6.1 6.1Z" />
                </svg>
              </span>
            </a>
          ) : (
            <button
              type="button"
              className="row-discord-btn"
              aria-label={`Start AI agent Discord thread for ${task.title} (hold for options)`}
              title="Tap to start AI agent Discord thread · Hold or right-click for menu"
              onPointerDown={handleDiscordPointerDown}
              onPointerMove={handleDiscordPointerMove}
              onPointerUp={handleDiscordPointerEnd}
              onPointerCancel={handleDiscordPointerEnd}
              onPointerLeave={handleDiscordPointerEnd}
              onContextMenu={handleDiscordContextMenu}
              onClick={(e) => {
                e.stopPropagation();
                if (discordLongPressFired.current) {
                  discordLongPressFired.current = false;
                  return;
                }
                onOpenDiscord(task, 'new');
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9.5L5 20v-4.2A2.5 2.5 0 0 1 4 13.5v-8A2.5 2.5 0 0 1 6.5 3z" />
              </svg>
              <span className="row-discord-sparkle" aria-hidden="true">
                <svg viewBox="0 0 16 16">
                  <path d="M8 0.5 9.9 6.1 15.5 8 9.9 9.9 8 15.5 6.1 9.9 0.5 8 6.1 6.1Z" />
                </svg>
              </span>
            </button>
          ))}

        {!isClosed && (
          <div className="task-actions">
            {task.status === 'triage' ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-ok"
                  onClick={() => onApprove(task)}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => onWontDo(task)}
                >
                  Skip
                </button>
              </>
            ) : isTentative ? (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-ok"
                  onClick={() => onComplete(task)}
                >
                  Confirm
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onDismissReview(task)}
                >
                  Keep
                </button>
              </>
            ) : (
              <>
                {canFoldOutOfToday ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    title="Fold back under parent task"
                    onClick={() => onFoldFromToday?.(task)}
                  >
                    Fold
                  </button>
                ) : null}
                {task.planned_for !== todayKey ? (
                  <button type="button" className="btn btn-sm" onClick={() => onPlanToday(task)}>
                    Today
                  </button>
                ) : null}
                <button type="button" className="btn btn-sm" onClick={() => onDeferTomorrow(task)}>
                  +1d
                </button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => onWontDo(task)}>
                  Skip
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
