import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AreaRecord,
  CreateTaskInput,
  DaySlot,
  OwnerType,
} from '../../../src/shared/types.ts';
import { useDraftState } from '../draft.ts';
import type {
  DiscordSessionOption,
  DiscordSessionsPayload,
  SyncEngine,
} from '../sync/engine.ts';

export type CaptureDiscordChoice =
  | { mode: 'none' }
  | { mode: 'start'; profile?: string; workspace?: string }
  | { mode: 'link'; session: DiscordSessionOption };

interface CaptureModalProps {
  open: boolean;
  areas: AreaRecord[];
  defaultArea?: string | null;
  engine: SyncEngine;
  onClose: () => void;
  onQuickCapture: (text: string, url?: string, discord?: CaptureDiscordChoice) => Promise<void>;
  onCreateStructured: (input: CreateTaskInput, discord?: CaptureDiscordChoice) => Promise<void>;
}

export function CaptureModal({
  open,
  areas,
  defaultArea,
  engine,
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

  const [discordMode, setDiscordMode] = useState<'none' | 'start' | 'link'>('none');
  const [discordData, setDiscordData] = useState<DiscordSessionsPayload | null>(null);
  const [discordLoading, setDiscordLoading] = useState(false);
  const [discordProfile, setDiscordProfile] = useState('');
  const [discordWorkspace, setDiscordWorkspace] = useState('');
  const [discordSearch, setDiscordSearch] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setArea(defaultArea ?? '');
      setIsList(defaultArea === 'errands');
      setDiscordMode('none');
      setSelectedSessionId('');
      setDiscordSearch('');
      setSaving(false);
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, defaultArea]);

  useEffect(() => {
    if (!open || discordMode === 'none') return;
    if (discordData) return;
    setDiscordLoading(true);
    void engine
      .getDiscordSessions()
      .then((res) => {
        setDiscordData(res);
        setDiscordProfile(res.defaultProfile || 'code');
        setDiscordWorkspace(res.workspaces[0]?.path ?? '');
      })
      .catch(() => undefined)
      .finally(() => setDiscordLoading(false));
  }, [open, discordMode, discordData, engine]);

  const filteredSessions = useMemo(() => {
    const list = discordData?.sessions ?? [];
    const q = discordSearch.trim().toLowerCase();
    if (!q) return list.slice(0, 18);
    return list
      .filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          s.project.toLowerCase().includes(q) ||
          s.agentLabel.toLowerCase().includes(q),
      )
      .slice(0, 18);
  }, [discordData, discordSearch]);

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

  function resolveDiscordChoice(nlpText?: string): CaptureDiscordChoice {
    if (discordMode === 'link') {
      const picked = discordData?.sessions.find((s) => s.sessionId === selectedSessionId);
      if (picked) return { mode: 'link', session: picked };
    }
    if (discordMode === 'start' || (nlpText && /(?:^|\s)@discord(?:\s|$)/i.test(nlpText))) {
      return {
        mode: 'start',
        profile: discordProfile || undefined,
        workspace: discordWorkspace || undefined,
      };
    }
    return { mode: 'none' };
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (mode === 'quick') {
      if (!quickText.trim()) return;
      setSaving(true);
      try {
        await onQuickCapture(
          quickText.trim(),
          url.trim() || undefined,
          resolveDiscordChoice(quickText.trim()),
        );
        clearQuickText();
        clearUrl();
        onClose();
      } finally {
        setSaving(false);
      }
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

    setSaving(true);
    try {
      await onCreateStructured(
        {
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
        },
        resolveDiscordChoice(),
      );
      clearTitle();
      setTagsText('');
      setChecklistText('');
      setPlannedFor('');
      setDeferAt('');
      setDeadlineAt('');
      setRrule('');
      clearUrl();
      onClose();
    } finally {
      setSaving(false);
    }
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
                Type naturally (`#area` or `#tag`, `@today`, `@tomorrow`, `@agent`, `@discord`, `@list`, `!YYYY-MM-DD`)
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

        <div className="field">
          <label>Discord Conversation (optional)</label>
          <div className="scope-segmented" style={{ alignSelf: 'stretch' }}>
            <button
              type="button"
              className={discordMode === 'none' ? 'active' : ''}
              style={{ flex: 1 }}
              onClick={() => setDiscordMode('none')}
            >
              None
            </button>
            <button
              type="button"
              className={discordMode === 'start' ? 'active' : ''}
              style={{ flex: 1 }}
              onClick={() => setDiscordMode('start')}
            >
              Start Thread
            </button>
            <button
              type="button"
              className={discordMode === 'link' ? 'active' : ''}
              style={{ flex: 1 }}
              onClick={() => setDiscordMode('link')}
            >
              Link Existing
            </button>
          </div>
          {discordMode === 'start' && (
            <div className="field-grid" style={{ marginBlockStart: '0.45rem' }}>
              <div className="field">
                <label htmlFor="cap-discord-ws">Workspace</label>
                <select
                  id="cap-discord-ws"
                  value={discordWorkspace}
                  onChange={(e) => setDiscordWorkspace(e.target.value)}
                >
                  <option value="">Auto from area</option>
                  {(discordData?.workspaces ?? []).map((w) => (
                    <option key={w.path} value={w.path}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="cap-discord-prof">Agent Profile</label>
                <select
                  id="cap-discord-prof"
                  value={discordProfile}
                  onChange={(e) => setDiscordProfile(e.target.value)}
                >
                  <option value="">Auto from area</option>
                  {(discordData?.profiles ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.shortLabel}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {discordMode === 'link' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginBlockStart: '0.45rem' }}>
              <input
                type="search"
                className="search-input"
                placeholder="Search OpenACP / Discord conversations…"
                value={discordSearch}
                onChange={(e) => setDiscordSearch(e.target.value)}
              />
              {discordLoading ? (
                <div className="badge">Loading conversations…</div>
              ) : (
                <select
                  aria-label="Choose existing conversation"
                  value={selectedSessionId}
                  onChange={(e) => setSelectedSessionId(e.target.value)}
                >
                  <option value="">Select a conversation…</option>
                  {filteredSessions.map((s) => (
                    <option key={s.sessionId} value={s.sessionId}>
                      {s.existingThreadId ? '● ' : '○ '}
                      {s.title} ({s.project})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Task'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
