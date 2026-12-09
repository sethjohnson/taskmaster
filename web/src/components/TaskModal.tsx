import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_AUTO_CHECK_TIMEOUT_HOURS,
  getPendingAutoCheckItem,
  isItemAutoArmed,
  isItemAutoMatched,
  isItemAutoTimedOut,
  isTaskSoftFinished,
} from '../../../src/shared/autoCheck.ts';
import {
  resolveApprovedStatus,
  resolveKeepOpenStatus,
  toLocalDateKey,
} from '../../../src/shared/dates.ts';
import {
  countVisibleChecklist,
  getVisibleChecklist,
  isDecisionItem,
  resolveEffectiveTaskFields,
} from '../../../src/shared/decisions.ts';
import { compactWebLinkLabel } from '../../../src/shared/linkLabels.ts';
import {
  TERMINAL_STATUSES,
  type AreaRecord,
  type ChecklistItem,
  type DaySlot,
  type OwnerType,
  type TaskLink,
  type TaskStatus,
  type TaskView,
  type UnpackDetailLevel,
  type UpdateTaskInput,
} from '../../../src/shared/types.ts';
import { externalLinkProps, useExternalBrowserTarget } from '../externalLinks.ts';
import { AutoCheckStepControls } from './AutoCheckStepControls.tsx';
import { DecisionStepCard } from './DecisionStepCard.tsx';
import { isDiscordLink } from './DiscordModal.tsx';
import { StepRichLabel } from './StepLinkPills.tsx';
import { UnpackStepPopover } from './UnpackStepPopover.tsx';

interface TaskModalProps {
  task: TaskView | null;
  areas: AreaRecord[];
  parentTask?: TaskView | null;
  childTasksById?: ReadonlyMap<string, TaskView>;
  onClose: () => void;
  onSelectTask?: (taskId: string) => void;
  onOpenEmail: (link: TaskLink) => void;
  onOpenDiscord: (task: TaskView) => void;
  onSave: (taskId: string, patch: UpdateTaskInput) => Promise<void>;
  onComplete: (taskId: string, status: 'done' | 'wont_do') => Promise<void>;
  onReopen: (taskId: string) => Promise<void>;
  onHandoff: (taskId: string, to: 'human' | 'agent', reason: string) => Promise<void>;
  onToggleChecklist: (taskId: string, item: ChecklistItem) => Promise<void>;
  onSelectDecision: (
    taskId: string,
    item: ChecklistItem,
    optionKey: string | null,
  ) => Promise<void>;
  onPlanToday?: (task: TaskView) => void;
  onFoldFromToday?: (task: TaskView) => void;
  onUnpackStep?: (
    item: ChecklistItem,
    options: { mode: 'empty' | 'ollama'; detail_level: UnpackDetailLevel; openDiscord?: boolean },
  ) => Promise<TaskView>;
  onReplan?: (taskId: string, detailLevel: UnpackDetailLevel) => Promise<void>;
  onFoldBack?: (childId: string, preserveNotes: boolean) => Promise<TaskView>;
  onSoftFinish: (task: TaskView, item?: ChecklistItem) => void;
  onWakeSoftFinish: (task: TaskView) => void;
  onVerifyAutoCheck: (task: TaskView) => Promise<void>;
  onAddChecklist: (taskId: string, label: string) => Promise<void>;
}

export function TaskModal({
  task,
  areas,
  parentTask = null,
  childTasksById,
  onClose,
  onSelectTask,
  onOpenEmail,
  onOpenDiscord,
  onSave,
  onComplete,
  onReopen,
  onHandoff,
  onToggleChecklist,
  onSelectDecision,
  onPlanToday,
  onFoldFromToday,
  onUnpackStep,
  onReplan,
  onFoldBack,
  onSoftFinish,
  onWakeSoftFinish,
  onVerifyAutoCheck,
  onAddChecklist,
}: TaskModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [area, setArea] = useState('');
  const [component, setComponent] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [isList, setIsList] = useState(false);
  const [status, setStatus] = useState<TaskStatus>('ready');
  const [ownerType, setOwnerType] = useState<OwnerType>('human');
  const [deferAt, setDeferAt] = useState('');
  const [plannedFor, setPlannedFor] = useState('');
  const [daySlot, setDaySlot] = useState<DaySlot>('day');
  const [deadlineAt, setDeadlineAt] = useState('');
  const [rrule, setRrule] = useState('');
  const [doneWhen, setDoneWhen] = useState('');
  const [newStep, setNewStep] = useState('');
  const [handoffReason, setHandoffReason] = useState('');
  const [editing, setEditing] = useState(false);
  const [unpackingItemId, setUnpackingItemId] = useState<string | null>(null);
  const [replanLevel, setReplanLevel] = useState<UnpackDetailLevel>('standard');
  const [replanning, setReplanning] = useState(false);
  const [replanError, setReplanError] = useState<string | null>(null);
  const [foldConfirmOpen, setFoldConfirmOpen] = useState(false);
  const [foldingBack, setFoldingBack] = useState(false);
  const [externalBrowser] = useExternalBrowserTarget();

  useEffect(() => {
    setEditing(false);
    setUnpackingItemId(null);
    setReplanError(null);
    setFoldConfirmOpen(false);
  }, [task?.id]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (task) {
      setTitle(task.title);
      setNotes(task.notes);
      setArea(task.area ?? '');
      setComponent(task.component ?? '');
      setTagsText(task.tags.join(', '));
      setIsList(task.is_list);
      setStatus(task.status);
      setOwnerType(task.owner_type);
      setDeferAt(task.defer_at ? task.defer_at.slice(0, 10) : '');
      setPlannedFor(task.planned_for ? task.planned_for.slice(0, 10) : '');
      setDaySlot(task.day_slot ?? 'day');
      setDeadlineAt(task.deadline_at ? task.deadline_at.slice(0, 10) : '');
      setRrule(task.rrule ?? '');
      setDoneWhen(task.done_when ?? '');
      setHandoffReason('');
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [task]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const handleClose = () => {
      dlg.returnValue = '';
      onClose();
    };
    dlg.addEventListener('close', handleClose);
    return () => dlg.removeEventListener('close', handleClose);
  }, [onClose]);

  if (!task) {
    return <dialog ref={dialogRef} closedby="any" aria-label="Task details" />;
  }

  async function saveWithStatus(targetStatus: TaskStatus) {
    if (!task) return;
    const tags = tagsText
      .split(',')
      .map((s) => s.trim().toLowerCase().replace(/^#/, ''))
      .filter(Boolean);
    await onSave(task.id, {
      title: title.trim() || task.title,
      notes,
      area: area.trim() || null,
      component: component.trim() || null,
      tags,
      is_list: isList,
      status: targetStatus,
      owner_type: ownerType,
      defer_at: deferAt || null,
      planned_for: plannedFor || null,
      day_slot: plannedFor ? daySlot : null,
      deadline_at: deadlineAt || null,
      rrule: rrule.trim() || null,
      done_when: doneWhen.trim() || null,
    });
    onClose();
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!task) return;
    const effectiveStatus =
      task.status === 'triage' && status === 'triage'
        ? resolveApprovedStatus({ defer_at: deferAt || null }, new Date().toISOString())
        : status;
    await saveWithStatus(effectiveStatus);
  }

  async function handleAddStep() {
    if (!task || !newStep.trim()) return;
    await onAddChecklist(task.id, newStep.trim());
    setNewStep('');
  }

  const areaLabel = task.area
    ? areas.find((a) => a.key === task.area)?.label ?? task.area
    : null;
  const infoMetaChips: string[] = [];
  if (areaLabel) infoMetaChips.push(task.component ? `${areaLabel} / ${task.component}` : areaLabel);
  else if (task.component) infoMetaChips.push(task.component);
  infoMetaChips.push(task.status.replace(/_/g, ' '));
  if (task.owner_type !== 'human') infoMetaChips.push(`owner: ${task.owner_type}`);
  if (task.planned_for) {
    infoMetaChips.push(`plan ${task.planned_for.slice(0, 10)}${task.day_slot === 'evening' ? ' eve' : ''}`);
  }
  if (task.deadline_at) infoMetaChips.push(`due ${task.deadline_at.slice(0, 10)}`);
  if (task.defer_at) infoMetaChips.push(`defer ${task.defer_at.slice(0, 10)}`);
  if (task.rrule) infoMetaChips.push(`repeat ${task.rrule}`);
  for (const tag of task.tags) infoMetaChips.push(`#${tag}`);

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="detail-title">
      <form className="dialog-inner" onSubmit={handleSave}>
        <div className="dialog-header">
          <div className="detail-header-id">
            <span className="badge">#{task.num}</span>
            {editing && <span className="detail-mode-pill">Editing</span>}
          </div>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            {editing ? (
              <button type="button" className="btn btn-sm" onClick={() => setEditing(false)}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>
                Edit
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        {task.status === 'in_review' && (
          <div className="review-modal-banner">
            <span className="review-badge">
              <svg viewBox="0 0 16 16" aria-hidden="true" className="inbox-badge-icon">
                <path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm3.03 4.97-3.65 3.65a.75.75 0 0 1-1.06 0L4.7 8.5a.75.75 0 1 1 1.06-1.06l1.09 1.09 3.12-3.12a.75.75 0 1 1 1.06 1.06z" />
              </svg>
              <span>Tentatively done · Confirm?</span>
            </span>
            <span className="inbox-modal-sub">
              {task.review_note || 'Confirmation email matched this task. Confirm done or keep open.'}
            </span>
          </div>
        )}

        {task.status === 'triage' && (
          <div className="inbox-modal-banner">
            <span className="inbox-badge">
              <svg viewBox="0 0 16 16" aria-hidden="true" className="inbox-badge-icon">
                <path d="M2.5 3h11l1.2 6v3.5a1 1 0 0 1-1 1H2.3a1 1 0 0 1-1-1V9L2.5 3zm.7 6H5.8a2.2 2.2 0 0 0 4.4 0h2.6l-.8-4.5H4L3.2 9z" />
              </svg>
              <span>In Inbox · Needs approval</span>
            </span>
            <span className="inbox-modal-sub">
              Fresh intake item. Approve, skip, or tap Edit to adjust fields.
            </span>
          </div>
        )}

        {!editing ? (
          (() => {
            const effective = resolveEffectiveTaskFields(task);
            const visibleChecklist = getVisibleChecklist(task.checklist);
            const todayKey = toLocalDateKey();
            const isChild = Boolean(parentTask);
            const isClosed = TERMINAL_STATUSES.has(task.status);
            const isInToday = Boolean(task.planned_for && task.planned_for <= todayKey);
            const hasFoldContent =
              Boolean(task.notes.trim()) ||
              Boolean(task.done_when?.trim()) ||
              task.checklist.some((c) => !c.checked);
            const linkedToParentStep = Boolean(
              parentTask?.checklist.some((c) => c.child_task_id === task.id),
            );
            return (
          <>
            {isChild && parentTask && (
              <div className="sheet-crumb-bar">
                <button
                  type="button"
                  className="sheet-crumb-back"
                  onClick={() => onSelectTask?.(parentTask.id)}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <polyline points="10 4 6 8 10 12" />
                  </svg>
                  <span>
                    #{parentTask.num} {parentTask.title}
                  </span>
                </button>
                {linkedToParentStep && onFoldBack && !isClosed && (
                  <button
                    type="button"
                    className="fold-back-btn"
                    disabled={foldingBack}
                    onClick={() => {
                      if (!hasFoldContent) {
                        setFoldingBack(true);
                        void onFoldBack(task.id, false)
                          .then((parent) => onSelectTask?.(parent.id))
                          .finally(() => setFoldingBack(false));
                      } else {
                        setFoldConfirmOpen((v) => !v);
                      }
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 14h6v6" />
                      <path d="M20 10h-6V4" />
                      <path d="M14 10l7-7" />
                      <path d="M3 21l7-7" />
                    </svg>
                    <span>Fold back</span>
                  </button>
                )}
              </div>
            )}

            {foldConfirmOpen && isChild && onFoldBack && (
              <div className="fold-confirm-box">
                <div className="fold-confirm-text">
                  Fold #{task.num} back into a checklist step on #{parentTask?.num}?
                </div>
                <div className="fold-confirm-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={foldingBack}
                    onClick={() => setFoldConfirmOpen(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={foldingBack}
                    onClick={() => {
                      setFoldingBack(true);
                      void onFoldBack(task.id, false)
                        .then((parent) => onSelectTask?.(parent.id))
                        .finally(() => setFoldingBack(false));
                    }}
                  >
                    Fold &amp; Discard Notes
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ok"
                    disabled={foldingBack}
                    onClick={() => {
                      setFoldingBack(true);
                      void onFoldBack(task.id, true)
                        .then((parent) => onSelectTask?.(parent.id))
                        .finally(() => setFoldingBack(false));
                    }}
                  >
                    {foldingBack ? 'Folding…' : 'Fold & Keep Notes'}
                  </button>
                </div>
              </div>
            )}

            <h1 id="detail-title" className="task-detail-title">
              {effective.title}
            </h1>

            {infoMetaChips.length > 0 && (
              <div className="detail-meta-chips">
                {infoMetaChips.map((chip, idx) => (
                  <span key={`${chip}-${idx}`} className="badge">
                    {chip}
                  </span>
                ))}
              </div>
            )}

            {isChild && !isClosed && (
              <div className="child-action-strip">
                {isInToday && onFoldFromToday ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onFoldFromToday(task)}
                  >
                    Fold out of Today
                  </button>
                ) : onPlanToday ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary-soft"
                    onClick={() => onPlanToday(task)}
                  >
                    + Add to Today
                  </button>
                ) : null}
                {onReplan && (
                  <div className="replan-inline-group">
                    <div className="unpack-spice-seg" role="group" aria-label="Ollama plan detail">
                      {(['light', 'standard', 'detailed'] as const).map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          className={`unpack-spice-opt${replanLevel === lvl ? ' active' : ''}`}
                          disabled={replanning}
                          onClick={() => setReplanLevel(lvl)}
                        >
                          {lvl[0].toUpperCase() + lvl.slice(1)}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm btn-ai-soft"
                      disabled={replanning}
                      onClick={() => {
                        setReplanning(true);
                        setReplanError(null);
                        void onReplan(task.id, replanLevel)
                          .catch((err) =>
                            setReplanError(err instanceof Error ? err.message : String(err)),
                          )
                          .finally(() => setReplanning(false));
                      }}
                    >
                      {replanning ? 'Drafting…' : '✦ Re-plan'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {replanError && (
              <div className="unpack-error" role="alert">
                <span>{replanError}</span>
              </div>
            )}

            {task.notes.trim() && (
              <div className={isChild ? 'detail-guidance-box' : 'detail-notes-box'}>
                {isChild && <div className="detail-guidance-head">Guidance</div>}
                <div>{task.notes.trim()}</div>
              </div>
            )}

            {effective.done_when?.trim() && (
              <div className="detail-done-when">
                <strong>Done when:</strong> {effective.done_when.trim()}
              </div>
            )}

            {task.links.length > 0 && (
              <div className="link-pills expanded">
                {task.links.map((l, idx) => {
                  const isGmail = l.kind === 'gmail' || l.url.includes('mail.google.com');
                  if (isGmail) {
                    return (
                      <button
                        key={`${l.url}-${idx}`}
                        type="button"
                        className="link-pill gmail"
                        onClick={() => onOpenEmail(l)}
                      >
                        <span className="link-pill-text">{l.label || l.url}</span>
                      </button>
                    );
                  }
                  const isDiscord = isDiscordLink(l);
                  const label = isDiscord ? l.label || 'Open in Discord' : compactWebLinkLabel(l.label || '', l.url);
                  return (
                    <a
                      key={`${l.url}-${idx}`}
                      {...externalLinkProps(l.url, { target: externalBrowser })}
                      className={`link-pill${isDiscord ? ' discord' : ''}`}
                    >
                      <span className="link-pill-text">{label || l.url}</span>
                    </a>
                  );
                })}
              </div>
            )}

            <div className="discord-modal-bar">
              {task.links.find(isDiscordLink) ? (
                <>
                  <a
                    {...externalLinkProps(task.links.find(isDiscordLink)!.url, { target: externalBrowser })}
                    className="btn btn-discord btn-sm"
                  >
                    ✦ Open AI Chat in Discord ↗
                  </a>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onOpenDiscord(task)}
                  >
                    Switch / New Thread…
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-discord btn-sm"
                  onClick={() => onOpenDiscord(task)}
                >
                  ✦ Link or Start AI Chat…
                </button>
              )}
            </div>

            <div>
              <div className="section-header">
                <h2 className="section-title">Checklist ({visibleChecklist.length})</h2>
              </div>
              <div className="task-list">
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
                          onSelectTask?.(linkedChild.id);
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
                            if (childDone) void onReopen(linkedChild.id);
                            else void onComplete(linkedChild.id, 'done');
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
                                  {onPlanToday && (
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
                                  )}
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
                            onSelectTask?.(linkedChild.id);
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
                      className={`errand-item${item.checked ? ' checked' : ''}${
                        item.links?.length ? ' has-links' : ''
                      }${hasAuto ? ' auto-step' : ''}${autoArmed ? ' auto-armed' : ''}${
                        autoTimedOut ? ' auto-timedout' : ''
                      }${autoMatched ? ' auto-matched' : ''}${isUnpacking ? ' unpacking' : ''}`}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('a, button, .unpack-drawer')) return;
                        void onToggleChecklist(task.id, item);
                      }}
                    >
                      <div className="errand-main">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={item.checked}
                          aria-label={item.label}
                          className="errand-check-btn"
                          onClick={() => void onToggleChecklist(task.id, item)}
                        >
                          <span
                            className={`errand-box${
                              hasAuto && !item.checked
                                ? autoTimedOut
                                  ? ' auto-warn-box'
                                  : ' auto-wait-box'
                                : ''
                            }`}
                            aria-hidden="true"
                          >
                            {item.checked ? '✓' : hasAuto ? (autoTimedOut ? '!' : '↻') : ''}
                          </span>
                        </button>
                        <StepRichLabel
                          label={item.label}
                          links={item.links}
                          onOpenEmail={onOpenEmail}
                          className="errand-label"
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
                          onUnpack={async (it, opts) => {
                            const child = await onUnpackStep(it, opts);
                            if (!opts.openDiscord) {
                              onSelectTask?.(child.id);
                            }
                            return child;
                          }}
                          onClose={() => setUnpackingItemId(null)}
                        />
                      )}
                      {hasAuto && (
                        <AutoCheckStepControls
                          task={task}
                          item={item}
                          onSoftFinish={(t, it) => {
                            onSoftFinish(t, it);
                            onClose();
                          }}
                          onWakeSoftFinish={(t) => {
                            onWakeSoftFinish(t);
                            onClose();
                          }}
                          onHardFinish={(t) => {
                            void onComplete(t.id, 'done');
                            onClose();
                          }}
                          onVerifyAutoCheck={onVerifyAutoCheck}
                          onOpenEmail={onOpenEmail}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <div style={{ display: 'flex', gap: '0.45rem', marginBlockStart: '0.5rem' }}>
                <input
                  className="search-input"
                  style={{ flex: '1 1 auto' }}
                  placeholder="Add checklist step..."
                  value={newStep}
                  onChange={(e) => setNewStep(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddStep();
                    }
                  }}
                />
                <button type="button" className="btn btn-sm" onClick={() => void handleAddStep()}>
                  Add Step
                </button>
              </div>
            </div>
          </>
            );
          })()
        ) : (
          <>
            <h1 id="detail-title" className="sr-only">
              Edit Task #{task.num}
            </h1>

            <div className="field">
              <label htmlFor="det-title">Title</label>
              <input id="det-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>

            <div className="field-grid">
              <div className="field">
                <label htmlFor="det-area">Area</label>
                <select id="det-area" value={area} onChange={(e) => setArea(e.target.value)}>
                  <option value="">(Unassigned)</option>
                  {areas.map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.label} ({a.kind})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="det-comp">Component</label>
                <input
                  id="det-comp"
                  placeholder="geometry, ui..."
                  value={component}
                  onChange={(e) => setComponent(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="det-tags">Tags (comma-separated)</label>
                <input
                  id="det-tags"
                  placeholder="phone, urgent"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="det-status">Status</label>
                <select
                  id="det-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as TaskStatus)}
                >
                  <option value="triage">triage</option>
                  <option value="ready">ready</option>
                  <option value="deferred">deferred</option>
                  <option value="claimed">claimed</option>
                  <option value="waiting_on_human">waiting_on_human</option>
                  <option value="waiting_on_agent">waiting_on_agent</option>
                  <option value="in_review">in_review</option>
                  <option value="done">done</option>
                  <option value="wont_do">wont_do</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="det-owner">Owner</label>
                <select
                  id="det-owner"
                  value={ownerType}
                  onChange={(e) => setOwnerType(e.target.value as OwnerType)}
                >
                  <option value="human">Human</option>
                  <option value="shared">Shared</option>
                  <option value="agent">Agent</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="det-defer">Defer until</label>
                <input id="det-defer" type="date" value={deferAt} onChange={(e) => setDeferAt(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="det-plan">Planned for</label>
                <input
                  id="det-plan"
                  type="date"
                  value={plannedFor}
                  onChange={(e) => setPlannedFor(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="det-slot">Day slot</label>
                <select
                  id="det-slot"
                  value={daySlot}
                  onChange={(e) => setDaySlot(e.target.value as DaySlot)}
                >
                  <option value="day">Daytime</option>
                  <option value="evening">This Evening</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="det-deadline">Hard deadline</label>
                <input
                  id="det-deadline"
                  type="date"
                  value={deadlineAt}
                  onChange={(e) => setDeadlineAt(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="det-rrule">Recurrence</label>
                <input
                  id="det-rrule"
                  placeholder="weekly / every:2w"
                  value={rrule}
                  onChange={(e) => setRrule(e.target.value)}
                />
              </div>
            </div>

            <div className="field">
              <label htmlFor="det-notes">Notes</label>
              <textarea
                id="det-notes"
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="det-done-when">Done when (verification check)</label>
              <input
                id="det-done-when"
                value={doneWhen}
                onChange={(e) => setDoneWhen(e.target.value)}
              />
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.86rem' }}>
              <input type="checkbox" checked={isList} onChange={(e) => setIsList(e.target.checked)} />
              Show in Errands &amp; Lists view
            </label>

            <div className="field">
              <label htmlFor="det-handoff">Hand off with reason</label>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                <input
                  id="det-handoff"
                  className="search-input"
                  style={{ flex: '1 1 180px' }}
                  placeholder="Reason for human or agent handoff..."
                  value={handoffReason}
                  onChange={(e) => setHandoffReason(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    if (!handoffReason.trim()) return;
                    await onHandoff(task.id, 'agent', handoffReason.trim());
                    onClose();
                  }}
                >
                  Hand off to Agent
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={async () => {
                    if (!handoffReason.trim()) return;
                    await onHandoff(task.id, 'human', handoffReason.trim());
                    onClose();
                  }}
                >
                  Waiting on Me
                </button>
              </div>
            </div>
          </>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            {task.status === 'done' || task.status === 'wont_do' ? (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  await onReopen(task.id);
                  onClose();
                }}
              >
                Reopen
              </button>
            ) : (
              <>
                {(() => {
                  const pendingAuto = getPendingAutoCheckItem(task);
                  const softFinished = isTaskSoftFinished(task);
                  if (!pendingAuto || softFinished) return null;
                  const hrs =
                    pendingAuto.auto_check?.timeout_hours ?? DEFAULT_AUTO_CHECK_TIMEOUT_HOURS;
                  return (
                    <button
                      type="button"
                      className="btn btn-soft-finish"
                      onClick={() => {
                        onSoftFinish(task, pendingAuto);
                        onClose();
                      }}
                    >
                      ✦ Soft Finish ({hrs}h)
                    </button>
                  );
                })()}
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    await onComplete(task.id, 'done');
                    onClose();
                  }}
                >
                  {getPendingAutoCheckItem(task) ? 'Hard Finish' : 'Mark Done'}
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={async () => {
                    await onComplete(task.id, 'wont_do');
                    onClose();
                  }}
                >
                  Skip
                </button>
              </>
            )}
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {editing ? (
              <button type="submit" className="btn btn-primary">
                Save Changes
              </button>
            ) : task.status === 'in_review' ? (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void saveWithStatus(
                      resolveKeepOpenStatus(
                        {
                          defer_at: deferAt || null,
                          review_previous_status: task.review_previous_status,
                        },
                        new Date().toISOString(),
                      ),
                    )
                  }
                >
                  Keep Open
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={async () => {
                    await onComplete(task.id, 'done');
                    onClose();
                  }}
                >
                  Confirm Done
                </button>
              </>
            ) : task.status === 'triage' ? (
              <>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void saveWithStatus('triage')}
                >
                  Keep in Inbox
                </button>
                <button type="submit" className="btn btn-primary">
                  Approve
                </button>
              </>
            ) : null}
          </div>
        </div>
      </form>
    </dialog>
  );
}
