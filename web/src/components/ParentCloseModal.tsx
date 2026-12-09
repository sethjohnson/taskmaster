import { useEffect, useRef } from 'react';
import type { TaskView } from '../../../src/shared/types.ts';

interface ParentCloseModalProps {
  task: TaskView | null;
  openChildren: TaskView[];
  onConfirm: (task: TaskView, cascade: 'close' | 'detach') => void;
  onClose: () => void;
}

export function ParentCloseModal({
  task,
  openChildren,
  onConfirm,
  onClose,
}: ParentCloseModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (task && !dlg.open) dlg.showModal();
    else if (!task && dlg.open) dlg.close();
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
    return <dialog ref={dialogRef} closedby="any" aria-label="Close parent task" />;
  }

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="parent-close-title">
      <div className="dialog-inner">
        <div className="dialog-header">
          <h1 id="parent-close-title" className="dialog-title">
            Complete #{task.num} with {openChildren.length} open sub-task
            {openChildren.length === 1 ? '' : 's'}?
          </h1>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Cancel
          </button>
        </div>
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>
          <strong>{task.title}</strong> still has open unpacked sub-tasks:
        </p>
        <ul className="parent-close-list">
          {openChildren.slice(0, 6).map((c) => (
            <li key={c.id}>
              #{c.num} {c.title}
            </li>
          ))}
        </ul>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn"
            autoFocus
            onClick={() => {
              onConfirm(task, 'detach');
              onClose();
            }}
          >
            Keep Sub-Tasks Open (Detach)
          </button>
          <button
            type="button"
            className="btn btn-ok"
            onClick={() => {
              onConfirm(task, 'close');
              onClose();
            }}
          >
            Mark All Done
          </button>
        </div>
      </div>
    </dialog>
  );
}
