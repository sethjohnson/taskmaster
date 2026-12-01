import { useEffect, useRef, useState } from 'react';
import { toLocalDateKey } from '../../../src/shared/dates.ts';
import type { TaskTemplate, TemplateItemSpec } from '../../../src/shared/types.ts';

interface TemplatesModalProps {
  open: boolean;
  bearerToken: string;
  onClose: () => void;
  onInstantiated: () => Promise<void>;
}

const STARTER_PRESETS: Array<{ name: string; area: string; items: TemplateItemSpec[] }> = [
  {
    name: 'Travel Prep Checklist',
    area: 'travel',
    items: [
      {
        title: 'Confirm transit, lodging, and hold mail',
        defer_offset_days: -7,
        planned_offset_days: -5,
        deadline_offset_days: -2,
        checklist: ['Check passport / IDs', 'Download offline maps', 'Set USPS mail hold'],
      },
      {
        title: 'Pack luggage and electronics',
        defer_offset_days: -2,
        planned_offset_days: -1,
        deadline_offset_days: 0,
        checklist: ['Chargers & adapters', 'Medications & toiletries', 'Boarding passes'],
      },
    ],
  },
  {
    name: 'Address & Utilities Move',
    area: 'house',
    items: [
      {
        title: 'Submit USPS mail forwarding & bank addresses',
        planned_offset_days: -7,
        deadline_offset_days: -2,
        checklist: ['USPS forwarding', 'Primary bank & cards', 'Employer / payroll'],
      },
      {
        title: 'Transfer electric, water, and internet',
        planned_offset_days: -10,
        deadline_offset_days: -3,
        checklist: ['Schedule utility shutoff', 'Confirm new ISP activation'],
      },
    ],
  },
];

export function TemplatesModal({
  open,
  bearerToken,
  onClose,
  onInstantiated,
}: TemplatesModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [anchorDate, setAnchorDate] = useState(toLocalDateKey());
  const [newName, setNewName] = useState('');
  const [newArea, setNewArea] = useState('house');
  const [newTitle, setNewTitle] = useState('');
  const [newSteps, setNewSteps] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  function authHeaders(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (bearerToken) h.Authorization = `Bearer ${bearerToken}`;
    return h;
  }

  async function loadTemplates() {
    try {
      const res = await fetch('/api/templates', { headers: authHeaders() });
      if (res.ok) {
        const data = (await res.json()) as { templates: TaskTemplate[] };
        setTemplates(data.templates);
      }
    } catch {
      // ignore offline
    }
  }

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setStatusMsg(null);
      void loadTemplates();
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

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

  async function saveTemplate(name: string, area: string, items: TemplateItemSpec[]) {
    const res = await fetch('/api/templates', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ name, area, items }),
    });
    if (!res.ok) {
      setStatusMsg(`Failed to save template (${res.status})`);
      return;
    }
    await loadTemplates();
    setStatusMsg(`Saved template "${name}".`);
  }

  async function runInstantiate(id: string) {
    const res = await fetch(`/api/templates/${encodeURIComponent(id)}/instantiate`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ anchor_date: anchorDate }),
    });
    if (!res.ok) {
      setStatusMsg(`Instantiate failed (${res.status})`);
      return;
    }
    const data = (await res.json()) as { tasks: unknown[] };
    await onInstantiated();
    setStatusMsg(`Created ${data.tasks.length} task(s) anchored to ${anchorDate}.`);
  }

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="templates-title">
      <div className="dialog-inner">
        <div className="dialog-header">
          <h1 id="templates-title" className="dialog-title">
            Checklist Templates
          </h1>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="field">
          <label htmlFor="tpl-anchor">Anchor Date (e.g. move day or departure date)</label>
          <input
            id="tpl-anchor"
            type="date"
            value={anchorDate}
            onChange={(e) => setAnchorDate(e.target.value)}
          />
        </div>

        <div className="section-header">
          <h2 className="section-title">Saved Templates ({templates.length})</h2>
        </div>

        {templates.length > 0 ? (
          <div className="task-list">
            {templates.map((tpl) => (
              <div key={tpl.id} className="banner">
                <div>
                  <strong>{tpl.name}</strong> ({tpl.area}, {tpl.items.length} task(s))
                </div>
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void runInstantiate(tpl.id)}
                  >
                    Instantiate
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={async () => {
                      await fetch(`/api/templates/${encodeURIComponent(tpl.id)}`, {
                        method: 'DELETE',
                        headers: authHeaders(),
                      });
                      await loadTemplates();
                    }}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="banner">
            <span>No saved templates yet. Import a starter preset:</span>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              {STARTER_PRESETS.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void saveTemplate(p.name, p.area, p.items)}
                >
                  + {p.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <form
          className="dialog-inner"
          style={{ padding: 0 }}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newName.trim() || !newTitle.trim()) return;
            const steps = newSteps
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean);
            await saveTemplate(newName.trim(), newArea.trim() || 'inbox', [
              { title: newTitle.trim(), checklist: steps, planned_offset_days: 0 },
            ]);
            setNewName('');
            setNewTitle('');
            setNewSteps('');
          }}
        >
          <div className="section-header">
            <h2 className="section-title">Create New Template</h2>
          </div>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="tpl-name">Template name</label>
              <input
                id="tpl-name"
                placeholder="Quarterly Homelab Check"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="tpl-area">Area</label>
              <input
                id="tpl-area"
                value={newArea}
                onChange={(e) => setNewArea(e.target.value)}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="tpl-task-title">Task title</label>
            <input
              id="tpl-task-title"
              placeholder="Verify ZFS / Btrfs scrub & backups"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="tpl-steps">Checklist items (one per line)</label>
            <textarea
              id="tpl-steps"
              rows={2}
              value={newSteps}
              onChange={(e) => setNewSteps(e.target.value)}
            />
          </div>
          <button type="submit" className="btn">
            Save Template
          </button>
        </form>

        {statusMsg && <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--accent)' }}>{statusMsg}</p>}
      </div>
    </dialog>
  );
}
