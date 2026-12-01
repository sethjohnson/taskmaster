import { useEffect, useRef, useState } from 'react';
import type { SyncStatus } from '../sync/engine.ts';

interface SettingsModalProps {
  open: boolean;
  syncStatus: SyncStatus;
  lastSeq: number;
  outboxCount: number;
  bearerToken: string;
  onClose: () => void;
  onSaveToken: (token: string) => Promise<void>;
  onCreateShortcutToken: (label: string) => Promise<{ id: string; token: string }>;
  onSyncNow: () => Promise<void>;
  onSyncGitHub: () => Promise<{ created: number; updated: number; unchanged: number }>;
  onVerifyGmail: () => Promise<{ checked_rules: number; matched: number }>;
}

export function SettingsModal({
  open,
  syncStatus,
  lastSeq,
  outboxCount,
  bearerToken,
  onClose,
  onSaveToken,
  onCreateShortcutToken,
  onSyncNow,
  onSyncGitHub,
  onVerifyGmail,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tokenInput, setTokenInput] = useState(bearerToken);
  const [shortcutToken, setShortcutToken] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setTokenInput(bearerToken);
      setStatusMsg(null);
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, bearerToken]);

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

  const captureUrl = `${window.location.origin}/api/capture`;

  return (
    <dialog ref={dialogRef} closedby="any" aria-labelledby="settings-title">
      <div className="dialog-inner">
        <div className="dialog-header">
          <h1 id="settings-title" className="dialog-title">
            Sync & iPhone Setup
          </h1>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="banner">
          <div>
            <strong>Status:</strong> {syncStatus} · Seq #{lastSeq} · Queued offline: {outboxCount}
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm" onClick={() => void onSyncNow()}>
              Sync Now
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                try {
                  const r = await onSyncGitHub();
                  setStatusMsg(`GitHub synced: +${r.created} new, ${r.updated} updated.`);
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Sync GitHub
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                try {
                  const r = await onVerifyGmail();
                  setStatusMsg(`Gmail checked ${r.checked_rules} rule(s), ${r.matched} matched.`);
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Verify Gmail
            </button>
          </div>
        </div>

        <div className="field">
          <label htmlFor="bearer-input">
            Optional Browser Bearer Token (leave blank on Tailscale Serve; paste local token on 127.0.0.1)
          </label>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            <input
              id="bearer-input"
              type="password"
              placeholder="tm_tok_..."
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                await onSaveToken(tokenInput);
                setStatusMsg('Token saved and synced.');
              }}
            >
              Save
            </button>
          </div>
        </div>

        <div className="field">
          <label>iPhone Action Button & Share Sheet Shortcut</label>
          <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-muted)' }}>
            Configure an Apple Shortcut with <strong>Get Contents of URL</strong> (POST JSON) to{' '}
            <code>{captureUrl}</code> using header <code>Authorization: Bearer &lt;token&gt;</code>{' '}
            and body <code>{`{"text": "<Ask for Input / Dictate Text>"}`}</code>.
          </p>
          <div style={{ display: 'flex', gap: '0.45rem', marginBlockStart: '0.4rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                try {
                  const res = await onCreateShortcutToken('iphone-shortcut');
                  setShortcutToken(res.token);
                  setStatusMsg('New iPhone Shortcut token generated below.');
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Mint iPhone Shortcut Token
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void navigator.clipboard.writeText(captureUrl);
                setStatusMsg('Copied capture URL.');
              }}
            >
              Copy Capture URL
            </button>
          </div>
          {shortcutToken && (
            <pre
              style={{
                padding: '0.6rem',
                borderRadius: '8px',
                background: 'var(--bg)',
                border: '1px solid var(--border)',
                overflowX: 'auto',
                fontSize: '0.8rem',
              }}
            >
              {shortcutToken}
            </pre>
          )}
          {statusMsg && <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--accent)' }}>{statusMsg}</p>}
        </div>
      </div>
    </dialog>
  );
}
