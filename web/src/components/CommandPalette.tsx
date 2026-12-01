import { useEffect, useMemo, useRef, useState } from 'react';
import type { TaskView } from '../../../src/shared/types.ts';

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  tasks: TaskView[];
  actions: PaletteAction[];
  onClose: () => void;
  onOpenTask: (task: TaskView) => void;
}

export function CommandPalette({
  open,
  tasks,
  actions,
  onClose,
  onOpenTask,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setQuery('');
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

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchedActions = actions
      .filter((a) => !q || a.label.toLowerCase().includes(q))
      .map((a) => ({ id: a.id, title: a.label, hint: a.hint ?? 'Action', run: a.run }));

    const matchedTasks = q
      ? tasks
          .filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              (t.area ?? '').toLowerCase().includes(q) ||
              (t.component ?? '').toLowerCase().includes(q) ||
              `#${t.num}`.includes(q),
          )
          .slice(0, 8)
          .map((t) => ({
            id: t.id,
            title: `#${t.num} ${t.title}`,
            hint: `${t.area ?? 'inbox'} · ${t.status}`,
            run: () => onOpenTask(t),
          }))
      : [];

    return [...matchedActions, ...matchedTasks];
  }, [actions, tasks, query, onOpenTask]);

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="palette-title">
      <div className="dialog-inner">
        <div className="dialog-header">
          <h1 id="palette-title" className="dialog-title">
            Command Palette
          </h1>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Esc
          </button>
        </div>

        <div className="field">
          <input
            autoFocus
            placeholder="Jump to view, search #task, or run action..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && items[0]) {
                e.preventDefault();
                items[0].run();
                onClose();
              }
            }}
          />
        </div>

        <div className="task-list">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="nav-btn"
              onClick={() => {
                item.run();
                onClose();
              }}
            >
              <span>{item.title}</span>
              <span className="nav-count">{item.hint}</span>
            </button>
          ))}
        </div>
      </div>
    </dialog>
  );
}
