import { useEffect, useRef, useState } from 'react';
import type { AreaKind, AreaRecord } from '../../../src/shared/types.ts';
import {
  COLOR_MODE_OPTIONS,
  useColorMode,
  type ColorMode,
} from '../colorMode.ts';
import {
  EXTERNAL_BROWSER_OPTIONS,
  useExternalBrowserTarget,
  type ExternalBrowserTarget,
} from '../externalLinks.ts';
import { useSurfaceInboxInViews, useSurfaceReviewInViews } from '../inboxSurface.ts';
import type { ExtPushSummary, SyncStatus } from '../sync/engine.ts';

interface SettingsModalProps {
  open: boolean;
  areas: AreaRecord[];
  extPush: ExtPushSummary;
  syncStatus: SyncStatus;
  lastSeq: number;
  outboxCount: number;
  bearerToken: string;
  onClose: () => void;
  onSaveToken: (token: string) => Promise<void>;
  onCreateShortcutToken: (label: string) => Promise<{ id: string; token: string }>;
  onCreateArea: (input: { key: string; label: string; kind: AreaKind }) => Promise<AreaRecord>;
  onSyncNow: () => Promise<void>;
  onSyncGitHub: () => Promise<{ created: number; updated: number; unchanged: number }>;
  onVerifyGmail: () => Promise<{ checked_rules: number; matched: number }>;
}

export function SettingsModal({
  open,
  areas,
  extPush,
  syncStatus,
  lastSeq,
  outboxCount,
  bearerToken,
  onClose,
  onSaveToken,
  onCreateShortcutToken,
  onCreateArea,
  onSyncNow,
  onSyncGitHub,
  onVerifyGmail,
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tokenInput, setTokenInput] = useState(bearerToken);
  const [shortcutToken, setShortcutToken] = useState<string | null>(null);
  const [newAreaKey, setNewAreaKey] = useState('');
  const [newAreaLabel, setNewAreaLabel] = useState('');
  const [newAreaKind, setNewAreaKind] = useState<AreaKind>('life');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [externalBrowser, setExternalBrowser] = useExternalBrowserTarget();
  const [colorMode, setColorMode] = useColorMode();
  const [surfaceInboxInViews, setSurfaceInboxInViews] = useSurfaceInboxInViews();
  const [surfaceReviewInViews, setSurfaceReviewInViews] = useSurfaceReviewInViews();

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
            {extPush.pending > 0 ? ` · GH push queued: ${extPush.pending}` : ''}
            {extPush.failed > 0 ? ` · GH failed: ${extPush.failed}` : ''}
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
          <label>Inbox &amp; Auto-Intake Surfacing</label>
          <label className="settings-check-row">
            <input
              type="checkbox"
              checked={surfaceInboxInViews}
              onChange={(e) => {
                setSurfaceInboxInViews(e.target.checked);
                setStatusMsg(
                  e.target.checked
                    ? 'Inbox items will appear in normal task views with a Needs approval badge.'
                    : 'Unapproved Inbox items are hidden from normal views (visible in Inbox tab).',
                );
              }}
            />
            <span>Show unapproved Inbox items in Today, Ready &amp; Lists (default on)</span>
          </label>
          <label className="settings-check-row">
            <input
              type="checkbox"
              checked={surfaceReviewInViews}
              onChange={(e) => {
                setSurfaceReviewInViews(e.target.checked);
                setStatusMsg(
                  e.target.checked
                    ? 'Tentatively completed items will appear inline with a Confirm? badge.'
                    : 'Tentatively completed items appear in Waiting & Review only.',
                );
              }}
            />
            <span>Show tentatively completed items inline for 1-tap confirmation (default on)</span>
          </label>
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Displays fresh auto-captured Inbox items and email-verified tentative completions inline in Today, Ready, and Lists so you can approve, confirm done, or keep open in place.
          </p>
        </div>

        <div className="field">
          <label htmlFor="appearance-select">Appearance</label>
          <select
            id="appearance-select"
            value={colorMode}
            onChange={(e) => {
              setColorMode(e.target.value as ColorMode);
              setStatusMsg('Appearance preference saved.');
            }}
          >
            {COLOR_MODE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Follows system dark/light by default using Native OLED Dark (#000000) and Light (#f2f2f7) surfaces.
          </p>
        </div>

        <div className="field">
          <label htmlFor="ios-browser-select">iOS External Browser (Home Screen PWA)</label>
          <select
            id="ios-browser-select"
            value={externalBrowser}
            onChange={(e) => {
              setExternalBrowser(e.target.value as ExternalBrowserTarget);
              setStatusMsg('External browser preference saved.');
            }}
          >
            {EXTERNAL_BROWSER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            Rewrites web and email links in the iOS Home Screen PWA to open in your chosen browser, and opens Discord links in the Discord app.
          </p>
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

        <div className="field">
          <label>Controlled Areas ({areas.length})</label>
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {areas.map((a) => (
              <span key={a.key} className="badge">
                {a.label} ({a.kind})
              </span>
            ))}
          </div>
          <div style={{ display: 'flex', gap: '0.4rem', marginBlockStart: '0.4rem', flexWrap: 'wrap' }}>
            <input
              placeholder="key (e.g. boat)"
              value={newAreaKey}
              onChange={(e) => setNewAreaKey(e.target.value)}
              style={{ flex: '1 1 110px' }}
            />
            <input
              placeholder="Label (e.g. Boat)"
              value={newAreaLabel}
              onChange={(e) => setNewAreaLabel(e.target.value)}
              style={{ flex: '1 1 130px' }}
            />
            <select
              value={newAreaKind}
              onChange={(e) => setNewAreaKind(e.target.value as AreaKind)}
              style={{ flex: '0 0 90px' }}
            >
              <option value="life">life</option>
              <option value="work">work</option>
            </select>
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                if (!newAreaKey.trim() || !newAreaLabel.trim()) return;
                try {
                  await onCreateArea({
                    key: newAreaKey.trim(),
                    label: newAreaLabel.trim(),
                    kind: newAreaKind,
                  });
                  setNewAreaKey('');
                  setNewAreaLabel('');
                  setStatusMsg('Area added.');
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Add Area
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
