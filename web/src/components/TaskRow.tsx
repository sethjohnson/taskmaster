import { useRef, useState } from 'react';
import { toLocalDateKey } from '../../../src/shared/dates.ts';
import type { TaskLink, TaskView } from '../../../src/shared/types.ts';
import { isDiscordLink } from './DiscordModal.tsx';

interface TaskRowProps {
  task: TaskView;
  activeView: string;
  filteredArea: string | null;
  focused?: boolean;
  justCompleted?: boolean;
  closingRemotePending?: boolean;
  onOpen: (task: TaskView) => void;
  onOpenEmail: (link: TaskLink) => void;
  onOpenDiscord: (task: TaskView) => void;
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

export function TaskRow({
  task,
  activeView,
  filteredArea,
  focused = false,
  justCompleted = false,
  closingRemotePending = false,
  onOpen,
  onOpenEmail,
  onOpenDiscord,
  onComplete,
  onReopen,
  onPlanToday,
  onDeferTomorrow,
  onWontDo,
}: TaskRowProps) {
  const [offsetX, setOffsetX] = useState(0);
  const [showAllLinks, setShowAllLinks] = useState(false);
  const startX = useRef<number | null>(null);
  const startY = useRef<number | null>(null);
  const swiping = useRef(false);

  const isClosed = task.status === 'done' || task.status === 'wont_do';
  const checkedCount = task.checklist.filter((c) => c.checked).length;
  const todayKey = toLocalDateKey();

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

  // Put Discord links first so an attached thread pill is always visible without expanding +N
  const orderedLinks = [...task.links].sort(
    (a, b) => Number(isDiscordLink(b)) - Number(isDiscordLink(a)),
  );
  const hasDiscordLink = orderedLinks.some(isDiscordLink);
  const visibleLinks = showAllLinks ? orderedLinks : orderedLinks.slice(0, 2);
  const hiddenLinkCount = Math.max(0, orderedLinks.length - 2);

  // Build plain-text dot-separated metadata segments
  const metaSegments: Array<{ text: string; tone?: 'danger' | 'warn' }> = [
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

  if (task.status === 'waiting_on_human' && activeView !== 'waiting') {
    metaSegments.push({ text: 'waiting on me', tone: 'warn' });
  } else if (task.status === 'waiting_on_agent' && activeView !== 'waiting') {
    metaSegments.push({ text: 'waiting on agent' });
  } else if (task.status === 'in_review' && activeView !== 'waiting') {
    metaSegments.push({ text: 'in review', tone: 'warn' });
  }

  if (task.lease) {
    metaSegments.push({ text: `leased:${task.lease.agent_id}` });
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

  if (task.checklist.length > 0) {
    metaSegments.push({ text: `${checkedCount}/${task.checklist.length} steps` });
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
    task.source_kind === 'local' && task.notes ? cleanLocalNotePreview(task.notes) : '';

  const swipeDir = offsetX > 18 ? 'right' : offsetX < -18 ? 'left' : null;
  const swipeReady = Math.abs(offsetX) > 72;

  return (
    <div
      className={`task-row-wrap${focused ? ' row-focused' : ''}${isClosed ? ' row-closed' : ''}${justCompleted ? ' just-completed' : ''}`}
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
        className={`task-row${task.is_overdue ? ' overdue' : ''}`}
        style={offsetX !== 0 ? { transform: `translateX(${offsetX}px)` } : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={resetGesture}
      >
        <button
          type="button"
          className={`check-circle${isClosed ? ' done' : ''}${justCompleted ? ' pop' : ''}`}
          aria-label={isClosed ? `Reopen ${task.title}` : `Mark ${task.title} done`}
          onClick={() => (isClosed ? onReopen(task) : onComplete(task))}
        >
          {isClosed ? (
            <svg className="check-svg" viewBox="0 0 24 24" aria-hidden="true">
              <polyline points="5 12.5 10 17.5 19 7" />
            </svg>
          ) : null}
        </button>

        <div className="task-body" onClick={() => onOpen(task)}>
          <div className={`task-title${isClosed ? ' done-text' : ''}`}>{task.title}</div>

          {localNote && <div className="task-notes-preview">{localNote}</div>}

          {task.links.length > 0 && (
            <div className="link-pills">
              {visibleLinks.map((link, idx) => {
                const isGmail = link.kind === 'gmail' || link.url.includes('mail.google.com');
                if (isGmail) {
                  return (
                    <button
                      key={`${link.url}-${idx}`}
                      type="button"
                      className="link-pill gmail"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenEmail(link);
                      }}
                    >
                      {link.label}
                    </button>
                  );
                }
                const isDiscord = isDiscordLink(link);
                return (
                  <a
                    key={`${link.url}-${idx}`}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className={`link-pill${isDiscord ? ' discord' : ''}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {link.label}
                  </a>
                );
              })}
              {hiddenLinkCount > 0 && !showAllLinks && (
                <button
                  type="button"
                  className="link-pill link-more"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAllLinks(true);
                  }}
                >
                  +{hiddenLinkCount}
                </button>
              )}
              {showAllLinks && task.links.length > 2 && (
                <button
                  type="button"
                  className="link-pill link-more"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAllLinks(false);
                  }}
                >
                  Less
                </button>
              )}
            </div>
          )}

          <div className="task-meta-line">
            {metaSegments.map((seg, idx) => (
              <span key={`${seg.text}-${idx}`}>
                {idx > 0 ? <span className="meta-dot"> · </span> : null}
                <span className={seg.tone ? `meta-${seg.tone}` : undefined}>{seg.text}</span>
              </span>
            ))}
          </div>
        </div>

        {!isClosed && (
          <button
            type="button"
            className={`row-discord-btn${hasDiscordLink ? ' linked' : ''}`}
            aria-label={
              hasDiscordLink
                ? `Manage Discord conversation for ${task.title}`
                : `Start or link Discord conversation for ${task.title}`
            }
            title={hasDiscordLink ? 'Manage Discord thread' : 'Start or link Discord thread'}
            onClick={(e) => {
              e.stopPropagation();
              onOpenDiscord(task);
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H9.5L5 20v-4.2A2.5 2.5 0 0 1 4 13.5v-8A2.5 2.5 0 0 1 6.5 3z" />
            </svg>
          </button>
        )}

        {!isClosed && (
          <div className="task-actions">
            {task.status === 'triage' || task.planned_for !== todayKey ? (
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
          </div>
        )}
      </div>
    </div>
  );
}
