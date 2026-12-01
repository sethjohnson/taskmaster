import { useRef, useState } from 'react';
import { toLocalDateKey } from '../../../src/shared/dates.ts';
import type { TaskLink, TaskView } from '../../../src/shared/types.ts';

interface TaskRowProps {
  task: TaskView;
  onOpen: (task: TaskView) => void;
  onOpenEmail: (link: TaskLink) => void;
  onComplete: (task: TaskView) => void;
  onPlanToday: (task: TaskView) => void;
  onDeferTomorrow: (task: TaskView) => void;
  onWontDo: (task: TaskView) => void;
}

export function TaskRow({
  task,
  onOpen,
  onOpenEmail,
  onComplete,
  onPlanToday,
  onDeferTomorrow,
  onWontDo,
}: TaskRowProps) {
  const [offsetX, setOffsetX] = useState(0);
  const startX = useRef<number | null>(null);
  const startY = useRef<number | null>(null);
  const swiping = useRef(false);

  const isClosed = task.status === 'done' || task.status === 'wont_do';
  const checkedCount = task.checklist.filter((c) => c.checked).length;

  function handlePointerDown(e: React.PointerEvent) {
    if (e.pointerType !== 'touch') return;
    startX.current = e.clientX;
    startY.current = e.clientY;
    swiping.current = false;
  }

  function handlePointerMove(e: React.PointerEvent) {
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

  function handlePointerEnd() {
    if (swiping.current) {
      if (offsetX > 72 && !isClosed) {
        onComplete(task);
      } else if (offsetX < -72 && !isClosed) {
        onDeferTomorrow(task);
      }
    }
    startX.current = null;
    startY.current = null;
    swiping.current = false;
    setOffsetX(0);
  }

  const todayKey = toLocalDateKey();

  return (
    <div className="task-row-wrap">
      <div
        className={`task-row${task.is_overdue ? ' overdue' : ''}`}
        style={offsetX !== 0 ? { transform: `translateX(${offsetX}px)` } : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <button
          type="button"
          className={`check-circle${isClosed ? ' done' : ''}`}
          aria-label={`Mark ${task.title} done`}
          onClick={() => onComplete(task)}
        >
          {isClosed ? '✓' : ''}
        </button>

        <div className="task-body" onClick={() => onOpen(task)}>
          <div className="task-title-line">
            <span className="task-num">#{task.num}</span>
            <span className={`task-title${isClosed ? ' done-text' : ''}`}>{task.title}</span>
          </div>

          {task.notes && <div className="task-notes-preview">{task.notes}</div>}

          {task.links.length > 0 && (
            <div className="link-pills">
              {task.links.map((link, idx) => {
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
                return (
                  <a
                    key={`${link.url}-${idx}`}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="link-pill"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {link.label}
                  </a>
                );
              })}
            </div>
          )}

          <div className="badge-row">
            <span className="badge area">{task.area}</span>
            {task.source_kind === 'github' && task.external_ref && (
              <span className="badge">{task.external_ref}</span>
            )}
            {task.status === 'waiting_on_human' && <span className="badge waiting">waiting on me</span>}
            {task.status === 'waiting_on_agent' && <span className="badge agent">waiting on agent</span>}
            {task.status === 'in_review' && <span className="badge agent">in review</span>}
            {task.lease && <span className="badge agent">leased: {task.lease.agent_id}</span>}
            {task.planned_for && (
              <span className="badge planned">
                {task.planned_for === todayKey ? 'today' : `plan ${task.planned_for}`}
                {task.day_slot === 'evening' ? ' (eve)' : ''}
              </span>
            )}
            {task.deadline_at && (
              <span className={`badge${task.is_overdue ? ' overdue' : ''}`}>
                {task.is_overdue ? `overdue ${task.deadline_at.slice(0, 10)}` : `due ${task.deadline_at.slice(0, 10)}`}
              </span>
            )}
            {!task.is_available && task.defer_at && (
              <span className="badge">defer {task.defer_at.slice(0, 10)}</span>
            )}
            {task.checklist.length > 0 && (
              <span className="badge">
                {checkedCount}/{task.checklist.length} steps
              </span>
            )}
            {task.blocked_by.length > 0 && <span className="badge">blocked ({task.blocked_by.length})</span>}
          </div>
        </div>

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
