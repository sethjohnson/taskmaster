import { useState } from 'react';
import type { ChecklistItem, TaskView, UnpackDetailLevel } from '../../../src/shared/types.ts';

interface UnpackStepPopoverProps {
  item: ChecklistItem;
  onUnpack: (
    item: ChecklistItem,
    options: { mode: 'empty' | 'ollama'; detail_level: UnpackDetailLevel; openDiscord?: boolean },
  ) => Promise<TaskView>;
  onClose: () => void;
}

const DETAIL_LEVELS: Array<{ key: UnpackDetailLevel; label: string }> = [
  { key: 'light', label: 'Light' },
  { key: 'standard', label: 'Standard' },
  { key: 'detailed', label: 'Detailed' },
];

export function UnpackStepPopover({ item, onUnpack, onClose }: UnpackStepPopoverProps) {
  const [detailLevel, setDetailLevel] = useState<UnpackDetailLevel>('standard');
  const [busyMode, setBusyMode] = useState<'ollama' | 'empty' | 'agent' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function runUnpack(mode: 'empty' | 'ollama', openDiscord = false) {
    setBusyMode(openDiscord ? 'agent' : mode);
    setError(null);
    try {
      await onUnpack(item, { mode, detail_level: detailLevel, openDiscord });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMode(null);
    }
  }

  return (
    <div
      className="unpack-drawer"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="unpack-drawer-row">
        <span className="unpack-drawer-label">Draft detail</span>
        <div className="unpack-spice-seg" role="group" aria-label="Draft detail level">
          {DETAIL_LEVELS.map((lvl) => (
            <button
              key={lvl.key}
              type="button"
              className={`unpack-spice-opt${detailLevel === lvl.key ? ' active' : ''}`}
              aria-pressed={detailLevel === lvl.key}
              disabled={busyMode !== null}
              onClick={() => setDetailLevel(lvl.key)}
            >
              {lvl.label}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        className="unpack-cta-primary"
        disabled={busyMode !== null}
        onClick={() => void runUnpack('ollama', false)}
      >
        <svg className="unpack-cta-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 1l1.7 5.3L15 8l-5.3 1.7L8 15l-1.7-5.3L1 8l5.3-1.7z" />
        </svg>
        <span>
          {busyMode === 'ollama' ? 'Drafting plan…' : 'Unpack & Draft Steps'}
        </span>
      </button>

      <div className="unpack-cta-sec-row">
        <button
          type="button"
          className="unpack-cta-sec"
          disabled={busyMode !== null}
          onClick={() => void runUnpack('empty', false)}
        >
          {busyMode === 'empty' ? 'Unpacking…' : 'Unpack Empty'}
        </button>
        <button
          type="button"
          className="unpack-cta-sec agent"
          disabled={busyMode !== null}
          onClick={() => void runUnpack('empty', true)}
        >
          {busyMode === 'agent' ? 'Opening…' : 'Ask AI Agent'}
        </button>
      </div>

      {error && (
        <div className="unpack-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyMode !== null}
            onClick={() => void runUnpack('empty', false)}
          >
            Unpack Empty Instead
          </button>
        </div>
      )}
    </div>
  );
}
