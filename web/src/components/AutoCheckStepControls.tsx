import { useState } from 'react';
import {
  DEFAULT_AUTO_CHECK_TIMEOUT_HOURS,
  formatRemainingAutoWindow,
  isItemAutoArmed,
  isItemAutoMatched,
  isItemAutoTimedOut,
} from '../../../src/shared/autoCheck.ts';
import type { ChecklistItem, TaskLink, TaskView } from '../../../src/shared/types.ts';

interface AutoCheckStepControlsProps {
  task: TaskView;
  item: ChecklistItem;
  onSoftFinish: (task: TaskView, item: ChecklistItem) => void;
  onWakeSoftFinish: (task: TaskView) => void;
  onHardFinish: (task: TaskView) => void;
  onVerifyAutoCheck: (task: TaskView) => Promise<void>;
  onOpenEmail: (link: TaskLink) => void;
}

export function AutoCheckStepControls({
  task,
  item,
  onSoftFinish,
  onWakeSoftFinish,
  onHardFinish,
  onVerifyAutoCheck,
  onOpenEmail,
}: AutoCheckStepControlsProps) {
  const [checking, setChecking] = useState(false);
  const ac = item.auto_check;
  if (!ac) return null;

  const isClosed = task.status === 'done' || task.status === 'wont_do';
  const armed = isItemAutoArmed(item);
  const timedOut = isItemAutoTimedOut(item);
  const matched = isItemAutoMatched(item);
  const timeoutHours = ac.timeout_hours ?? DEFAULT_AUTO_CHECK_TIMEOUT_HOURS;

  async function handleCheckNow(e: React.MouseEvent) {
    e.stopPropagation();
    if (checking) return;
    setChecking(true);
    try {
      await onVerifyAutoCheck(task);
    } finally {
      setChecking(false);
    }
  }

  if (matched) {
    const proofUrl = ac.matched_proof?.gmail_url;
    return (
      <div
        className="auto-step-bar"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="auto-step-badge matched">✓ Auto-verified via Gmail</span>
        {proofUrl && (
          <button
            type="button"
            className="link-pill step-link-pill inline-chip gmail"
            onClick={(e) => {
              e.stopPropagation();
              onOpenEmail({
                label: ac.matched_proof?.subject || 'Proof Email',
                url: proofUrl,
                kind: 'gmail',
              });
            }}
          >
            <svg className="link-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2.5" />
              <path d="M4 7l8 6 8-6" />
            </svg>
            <span className="link-pill-text">Proof Email</span>
          </button>
        )}
      </div>
    );
  }

  if (isClosed) {
    return (
      <div className="auto-step-bar">
        <span className="auto-step-badge muted">Auto · Gmail (stopped)</span>
      </div>
    );
  }

  if (armed) {
    const rem = formatRemainingAutoWindow(ac.expires_at);
    return (
      <div
        className="auto-step-bar"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="auto-step-badge watching">
          <span className="auto-pulse-dot" aria-hidden="true" />
          <span>Snoozed · Gmail{rem ? ` · wakes in ${rem}` : ''}</span>
        </span>
        <div className="auto-step-actions">
          <button
            type="button"
            className="auto-mini-btn"
            disabled={checking}
            onClick={(e) => void handleCheckNow(e)}
          >
            {checking ? 'Checking…' : 'Check now'}
          </button>
          <button
            type="button"
            className="auto-mini-btn hard"
            onClick={(e) => {
              e.stopPropagation();
              onHardFinish(task);
            }}
          >
            Hard finish
          </button>
          <button
            type="button"
            className="auto-mini-btn"
            onClick={(e) => {
              e.stopPropagation();
              onWakeSoftFinish(task);
            }}
          >
            Wake
          </button>
        </div>
      </div>
    );
  }

  if (timedOut) {
    return (
      <div
        className="auto-step-bar"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="auto-step-badge timedout">Timed out after {timeoutHours}h</span>
        <div className="auto-step-actions">
          <button
            type="button"
            className="auto-mini-btn soft"
            onClick={(e) => {
              e.stopPropagation();
              onSoftFinish(task, item);
            }}
          >
            Snooze +{timeoutHours}h
          </button>
          <button
            type="button"
            className="auto-mini-btn"
            disabled={checking}
            onClick={(e) => void handleCheckNow(e)}
          >
            {checking ? 'Checking…' : 'Check now'}
          </button>
        </div>
      </div>
    );
  }

  // Armed-ready state (task open, auto_check available)
  return (
    <div
      className="auto-step-bar"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <span className="auto-step-badge">✦ Auto · Gmail</span>
      <div className="auto-step-actions">
        <button
          type="button"
          className="auto-mini-btn soft"
          onClick={(e) => {
            e.stopPropagation();
            onSoftFinish(task, item);
          }}
        >
          <span aria-hidden="true">✦</span>
          <span>Soft finish ({timeoutHours}h)</span>
        </button>
        <button
          type="button"
          className="auto-mini-btn hard"
          onClick={(e) => {
            e.stopPropagation();
            onHardFinish(task);
          }}
        >
          Hard finish
        </button>
      </div>
    </div>
  );
}
