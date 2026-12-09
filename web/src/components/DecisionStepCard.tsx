import { useState } from 'react';
import {
  countHiddenBranchSteps,
  getActiveDecisionOption,
} from '../../../src/shared/decisions.ts';
import type { ChecklistItem, TaskLink } from '../../../src/shared/types.ts';
import { StepLinkPills } from './StepLinkPills.tsx';

interface DecisionStepCardProps {
  item: ChecklistItem;
  allItems: ChecklistItem[];
  onSelectOption: (optionKey: string | null) => Promise<void>;
  onOpenEmail?: (link: TaskLink) => void;
}

export function DecisionStepCard({
  item,
  allItems,
  onSelectOption,
  onOpenEmail,
}: DecisionStepCardProps) {
  const [changing, setChanging] = useState(false);
  const options = item.options ?? [];
  const activeOption = getActiveDecisionOption(item);
  const hiddenCount = countHiddenBranchSteps(allItems, item.id);

  const handlePick = async (optionKey: string | null) => {
    setChanging(false);
    await onSelectOption(optionKey);
  };

  if (activeOption && !changing) {
    return (
      <div
        className="decision-step-decided"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="decision-decided-text" title={item.label}>
          Path: <strong>{activeOption.label}</strong>
        </div>
        <button
          type="button"
          className="decision-change-btn"
          onClick={(e) => {
            e.stopPropagation();
            setChanging(true);
          }}
        >
          Change
        </button>
      </div>
    );
  }

  return (
    <div
      className="decision-step-card"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="decision-card-header">
        <span className="decision-q-badge" aria-hidden="true">
          ✦
        </span>
        <div className="decision-card-titles">
          <div className="decision-card-label">{item.label}</div>
          <div className="decision-card-sub">
            {changing
              ? 'Switch path (shared & per-path checkmarks stay saved)'
              : hiddenCount > 0
                ? 'Pick a path to reveal its steps'
                : 'Pick an option'}
          </div>
        </div>
        {changing && (
          <button
            type="button"
            className="decision-cancel-btn"
            onClick={(e) => {
              e.stopPropagation();
              setChanging(false);
            }}
          >
            Done
          </button>
        )}
      </div>

      <div className="decision-option-pills" role="group" aria-label={item.label}>
        {options.map((opt) => {
          const isCurrent = activeOption?.key === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              className={`decision-option-pill${isCurrent ? ' active' : ''}`}
              aria-pressed={isCurrent}
              onClick={(e) => {
                e.stopPropagation();
                void handlePick(opt.key);
              }}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {onOpenEmail && item.links && item.links.length > 0 && (
        <StepLinkPills links={item.links} onOpenEmail={onOpenEmail} />
      )}

      {changing && activeOption && (
        <div className="decision-card-footer">
          <button
            type="button"
            className="decision-clear-btn"
            onClick={(e) => {
              e.stopPropagation();
              void handlePick(null);
            }}
          >
            Reset to undecided
          </button>
        </div>
      )}
    </div>
  );
}
