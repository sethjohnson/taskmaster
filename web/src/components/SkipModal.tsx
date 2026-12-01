import { useEffect, useRef } from 'react';
import type { TaskView } from '../../../src/shared/types.ts';

interface SkipModalProps {
  task: TaskView | null;
  onConfirm: (task: TaskView, reason: 'not_planned' | 'duplicate') => void;
  onClose: () => void;
}

export function SkipModal({ task, onConfirm, onClose }: SkipModalProps) {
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
    return <dialog ref={dialogRef} closedby="any" aria-label="Skip issue" />;
  }

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="skip-title">
      <div className="dialog-inner">
        <div className="dialog-header">
          <h1 id="skip-title" className="dialog-title">
            Close {task.external_ref ?? `#${task.num}`}?
          </h1>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Cancel
          </button>
        </div>
        <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>
          Skipping <strong>{task.title}</strong> will close the linked GitHub issue. Choose a close reason:
        </p>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button type="button" className="btn" autoFocus onClick={onClose}>
            Keep Open
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onConfirm(task, 'duplicate');
              onClose();
            }}
          >
            Close as Duplicate
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              onConfirm(task, 'not_planned');
              onClose();
            }}
          >
            Not Planned
          </button>
        </div>
      </div>
    </dialog>
  );
}
