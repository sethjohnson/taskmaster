import { useEffect, useRef, useState } from 'react';
import type { AreaRecord, CreateTaskInput, DaySlot, OwnerType } from '../../../src/shared/types.ts';
import { useDraftState } from '../draft.ts';

interface CaptureModalProps {
  open: boolean;
  areas: AreaRecord[];
  defaultArea?: string | null;
  onClose: () => void;
  onQuickCapture: (text: string, url?: string) => Promise<void>;
  onCreateStructured: (input: CreateTaskInput) => Promise<void>;
}

export function CaptureModal({
  open,
  areas,
  defaultArea,
  onClose,
  onQuickCapture,
  onCreateStructured,
}: CaptureModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<'quick' | 'detailed'>('quick');
  const [quickText, setQuickText, clearQuickText] = useDraftState('capture:quickText', '');
  const [title, setTitle, clearTitle] = useDraftState('capture:title', '');
  const [area, setArea] = useState(defaultArea ?? '');
  const [tagsText, setTagsText] = useState('');
  const [isList, setIsList] = useState(false);
  const [ownerType, setOwnerType] = useState<OwnerType>('human');
  const [plannedFor, setPlannedFor] = useState('');
  const [daySlot, setDaySlot] = useState<DaySlot>('day');
  const [deferAt, setDeferAt] = useState('');
  const [deadlineAt, setDeadlineAt] = useState('');
  const [rrule, setRrule] = useState('');
  const [checklistText, setChecklistText] = useState('');
  const [url, setUrl, clearUrl] = useDraftState('capture:url', '');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setArea(defaultArea ?? '');
      setIsList(defaultArea === 'errands');
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, defaultArea]);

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === 'quick') {
      if (!quickText.trim()) return;
      await onQuickCapture(quickText.trim(), url.trim() || undefined);
      clearQuickText();
      clearUrl();
      onClose();
      return;
    }

    if (!title.trim()) return;
    const checklist = checklistText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const tags = tagsText
      .split(',')
      .map((s) => s.trim().toLowerCase().replace(/^#/, ''))
      .filter(Boolean);
    const cleanArea = area.trim() || null;

    await onCreateStructured({
      title: title.trim(),
      area: cleanArea,
      tags,
      is_list: isList || cleanArea === 'errands',
      owner_type: ownerType,
      status: cleanArea || plannedFor ? 'ready' : 'triage',
      planned_for: plannedFor || null,
      day_slot: plannedFor ? daySlot : null,
      defer_at: deferAt || null,
      deadline_at: deadlineAt || null,
      rrule: rrule || null,
      checklist,
      links: url.trim() ? [{ label: 'Reference', url: url.trim(), kind: 'url' }] : [],
    });
    clearTitle();
    setTagsText('');
    setChecklistText('');
    setPlannedFor('');
    setDeferAt('');
    setDeadlineAt('');
    setRrule('');
    clearUrl();
    onClose();
  }

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="capture-title">
      <form className="dialog-inner" onSubmit={handleSubmit}>
        <div className="dialog-header">
          <h1 id="capture-title" className="dialog-title">
            New Task
          </h1>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <button
              type="button"
              className={`chip${mode === 'quick' ? ' active' : ''}`}
              onClick={() => setMode('quick')}
            >
              Quick NLP
            </button>
            <button
              type="button"
              className={`chip${mode === 'detailed' ? ' active' : ''}`}
              onClick={() => setMode('detailed')}
            >
              Structured
            </button>
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        {mode === 'quick' ? (
          <>
            <div className="field">
              <label htmlFor="quick-input">
                Type naturally (`#area` or `#tag`, `@today`, `@tomorrow`, `@agent`, `@list`, `!YYYY-MM-DD`)
              </label>
              <input
                id="quick-input"
                autoFocus
                placeholder="Pick up packing tape #house @today !2026-12-04"
                value={quickText}
                onChange={(e) => setQuickText(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="quick-url">Optional URL or backlink</label>
              <input
                id="quick-url"
                placeholder="https://..."
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>
          </>
        ) : (
          <>
            <div className="field">
              <label htmlFor="task-title-input">Title</label>
              <input
                id="task-title-input"
                autoFocus
                required
                placeholder="Forward mail with USPS"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="field-grid">
              <div className="field">
                <label htmlFor="cap-area">Area</label>
                <select id="cap-area" value={area} onChange={(e) => setArea(e.target.value)}>
                  <option value="">(Inbox / Unassigned)</option>
                  {areas.map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.label} ({a.kind})
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cap-owner">Owner</label>
                <select
                  id="cap-owner"
                  value={ownerType}
                  onChange={(e) => setOwnerType(e.target.value as OwnerType)}
                >
                  <option value="human">Human</option>
                  <option value="shared">Shared (Human + Agent)</option>
                  <option value="agent">Agent</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="cap-tags">Tags (comma-separated)</label>
                <input
                  id="cap-tags"
                  placeholder="urgent, phone"
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="cap-defer">Defer until</label>
                <input
                  id="cap-defer"
                  type="date"
                  value={deferAt}
                  onChange={(e) => setDeferAt(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="cap-plan">Planned for</label>
                <input
                  id="cap-plan"
                  type="date"
                  value={plannedFor}
                  onChange={(e) => setPlannedFor(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="cap-slot">Day slot</label>
                <select
                  id="cap-slot"
                  value={daySlot}
                  onChange={(e) => setDaySlot(e.target.value as DaySlot)}
                >
                  <option value="day">Daytime</option>
                  <option value="evening">This Evening</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="cap-deadline">Hard deadline</label>
                <input
                  id="cap-deadline"
                  type="date"
                  value={deadlineAt}
                  onChange={(e) => setDeadlineAt(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="cap-rrule">Recurrence</label>
                <input
                  id="cap-rrule"
                  placeholder="weekly or every:2w"
                  value={rrule}
                  onChange={(e) => setRrule(e.target.value)}
                />
              </div>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.86rem' }}>
              <input
                type="checkbox"
                checked={isList}
                onChange={(e) => setIsList(e.target.checked)}
              />
              Show in Errands &amp; Lists view
            </label>
            <div className="field">
              <label htmlFor="cap-chk">Checklist steps (one per line)</label>
              <textarea
                id="cap-chk"
                rows={3}
                placeholder={'Oat milk\nCoffee beans\nPacking tape'}
                value={checklistText}
                onChange={(e) => setChecklistText(e.target.value)}
              />
            </div>
          </>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Save Task
          </button>
        </div>
      </form>
    </dialog>
  );
}
