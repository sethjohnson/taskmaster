import { useEffect, useRef, useState } from 'react';
import type {
  AreaRecord,
  ChecklistItem,
  DaySlot,
  OwnerType,
  TaskLink,
  TaskStatus,
  TaskView,
  UpdateTaskInput,
} from '../../../src/shared/types.ts';
import { isDiscordLink } from './DiscordModal.tsx';

interface TaskModalProps {
  task: TaskView | null;
  areas: AreaRecord[];
  onClose: () => void;
  onOpenEmail: (link: TaskLink) => void;
  onOpenDiscord: (task: TaskView) => void;
  onSave: (taskId: string, patch: UpdateTaskInput) => Promise<void>;
  onComplete: (taskId: string, status: 'done' | 'wont_do') => Promise<void>;
  onReopen: (taskId: string) => Promise<void>;
  onHandoff: (taskId: string, to: 'human' | 'agent', reason: string) => Promise<void>;
  onToggleChecklist: (taskId: string, item: ChecklistItem) => Promise<void>;
  onAddChecklist: (taskId: string, label: string) => Promise<void>;
}

export function TaskModal({
  task,
  areas,
  onClose,
  onOpenEmail,
  onOpenDiscord,
  onSave,
  onComplete,
  onReopen,
  onHandoff,
  onToggleChecklist,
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

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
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
      status,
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

  async function handleAddStep() {
    if (!task || !newStep.trim()) return;
    await onAddChecklist(task.id, newStep.trim());
    setNewStep('');
  }

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="detail-title">
      <form className="dialog-inner" onSubmit={handleSave}>
        <div className="dialog-header">
          <h1 id="detail-title" className="dialog-title">
            Task #{task.num}
          </h1>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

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
            rows={3}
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

        {task.links.length > 0 && (
          <div className="link-pills">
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
                    {l.label || l.url}
                  </button>
                );
              }
              const isDiscord = isDiscordLink(l);
              return (
                <a
                  key={`${l.url}-${idx}`}
                  href={l.url}
                  target="_blank"
                  rel="noreferrer"
                  className={`link-pill${isDiscord ? ' discord' : ''}`}
                >
                  {l.label || l.url}
                </a>
              );
            })}
          </div>
        )}

        <div className="discord-modal-bar">
          {task.links.find(isDiscordLink) ? (
            <>
              <a
                href={task.links.find(isDiscordLink)!.url}
                target="_blank"
                rel="noreferrer"
                className="btn btn-discord btn-sm"
              >
                Open in Discord ↗
              </a>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onOpenDiscord(task)}
              >
                Switch / New Discord Thread…
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-discord btn-sm"
              onClick={() => onOpenDiscord(task)}
            >
              Link or Start Discord Conversation…
            </button>
          )}
        </div>

        <div>
          <div className="section-header">
            <h2 className="section-title">Checklist ({task.checklist.length})</h2>
          </div>
          <div className="task-list">
            {task.checklist.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`errand-item${item.checked ? ' checked' : ''}`}
                onClick={() => void onToggleChecklist(task.id, item)}
              >
                <span className="errand-box">{item.checked ? '✓' : ''}</span>
                <span>{item.label}</span>
              </button>
            ))}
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
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    await onComplete(task.id, 'done');
                    onClose();
                  }}
                >
                  Mark Done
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
          <button type="submit" className="btn btn-primary">
            Save Changes
          </button>
        </div>
      </form>
    </dialog>
  );
}
