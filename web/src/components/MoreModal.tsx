import { useEffect, useRef } from 'react';
import type { ExtPushSummary, SyncStatus } from '../sync/engine.ts';

interface MoreModalProps {
  open: boolean;
  waitingBadge: number;
  projectsCount: number;
  syncStatus: SyncStatus;
  lastSeq: number;
  outboxCount: number;
  extPush: ExtPushSummary;
  onSelectView: (view: 'ready' | 'waiting' | 'projects' | 'flights' | 'closed') => void;
  onOpenTemplates: () => void;
  onOpenSettings: () => void;
  onOpenPalette: () => void;
  onSyncNow: () => void;
  onSyncGitHub: () => void;
  onClose: () => void;
}

export function MoreModal({
  open,
  waitingBadge,
  projectsCount,
  syncStatus,
  lastSeq,
  outboxCount,
  extPush,
  onSelectView,
  onOpenTemplates,
  onOpenSettings,
  onOpenPalette,
  onSyncNow,
  onSyncGitHub,
  onClose,
}: MoreModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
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

  return (
    <dialog ref={dialogRef} closedby="any" className="sheet-dialog" aria-labelledby="more-title">
      <div className="dialog-inner">
        <div className="dialog-header">
          <h1 id="more-title" className="dialog-title">
            Views &amp; Tools
          </h1>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="banner">
          <span>
            Sync: <strong>{syncStatus}</strong> · #{lastSeq}
            {outboxCount > 0 ? ` · queued ${outboxCount}` : ''}
            {extPush.failed > 0 ? ` · GH push failed (${extPush.failed})` : ''}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              onSyncNow();
              onClose();
            }}
          >
            Sync
          </button>
        </div>

        <div className="nav-list">
          <button
            type="button"
            className="nav-btn"
            onClick={() => {
              onSelectView('ready');
              onClose();
            }}
          >
            <span>Ready Queue</span>
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => {
              onSelectView('waiting');
              onClose();
            }}
          >
            <span>Waiting &amp; Review</span>
            {waitingBadge > 0 && <span className="nav-count">{waitingBadge}</span>}
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => {
              onSelectView('projects');
              onClose();
            }}
          >
            <span>Projects</span>
            <span className="nav-count">{projectsCount}</span>
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => {
              onSelectView('flights');
              onClose();
            }}
          >
            <span>Flights</span>
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => {
              onSelectView('closed');
              onClose();
            }}
          >
            <span>Closed Tasks</span>
          </button>
        </div>

        <div className="field-grid">
          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose();
              onOpenTemplates();
            }}
          >
            Templates
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onSyncGitHub();
              onClose();
            }}
          >
            Sync GitHub
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose();
              onOpenPalette();
            }}
          >
            Command Palette
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void navigator.serviceWorker
                ?.getRegistration()
                .then((r) => r?.update())
                .finally(() => window.location.reload());
            }}
          >
            Reload App
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
          >
            Areas &amp; iPhone Setup
          </button>
        </div>
      </div>
    </dialog>
  );
}
