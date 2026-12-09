import type { ChecklistItem, DecisionOption, TaskView } from './types.ts';

export function normalizeDecisionOptions(raw: unknown): DecisionOption[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: DecisionOption[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const rawKey = typeof obj.key === 'string' ? obj.key.trim() : '';
    const rawLabel = typeof obj.label === 'string' ? obj.label.trim() : '';
    if (!rawKey || !rawLabel || rawKey === '*' || seen.has(rawKey)) continue;
    seen.add(rawKey);
    const opt: DecisionOption = { key: rawKey, label: rawLabel };
    if (typeof obj.title === 'string' && obj.title.trim()) opt.title = obj.title.trim();
    if (typeof obj.done_when === 'string' && obj.done_when.trim()) opt.done_when = obj.done_when.trim();
    if (typeof obj.note === 'string' && obj.note.trim()) opt.note = obj.note.trim();
    out.push(opt);
  }
  return out.length > 0 ? out : null;
}

export function isDecisionItem(
  item: Pick<ChecklistItem, 'kind' | 'options'>,
): boolean {
  return item.kind === 'decision' && Array.isArray(item.options) && item.options.length > 0;
}

export function getActiveDecisionOption(
  item: Pick<ChecklistItem, 'kind' | 'options' | 'selected_option'>,
): DecisionOption | null {
  if (!isDecisionItem(item) || !item.selected_option) return null;
  return item.options!.find((o) => o.key === item.selected_option) ?? null;
}

export function getVisibleChecklist(items: ChecklistItem[]): ChecklistItem[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const byId = new Map<string, ChecklistItem>(sorted.map((item) => [item.id, item]));
  const visibilityMemo = new Map<string, boolean>();
  const visiting = new Set<string>();

  function isVisible(item: ChecklistItem): boolean {
    const cached = visibilityMemo.get(item.id);
    if (cached !== undefined) return cached;
    if (!item.when_decision_id) {
      visibilityMemo.set(item.id, true);
      return true;
    }
    if (visiting.has(item.id)) return false;
    visiting.add(item.id);
    const parent = byId.get(item.when_decision_id);
    let visible = false;
    if (parent && isDecisionItem(parent) && isVisible(parent)) {
      const selected = parent.selected_option ?? null;
      if (item.when_option === '*') {
        visible = Boolean(selected);
      } else if (item.when_option) {
        visible = selected === item.when_option;
      }
    }
    visiting.delete(item.id);
    visibilityMemo.set(item.id, visible);
    return visible;
  }

  return sorted.filter(isVisible);
}

export interface ActiveBranchInfo {
  decisionId: string;
  decisionLabel: string;
  option: DecisionOption;
}

export interface EffectiveTaskFields {
  title: string;
  done_when: string | null;
  activeBranches: ActiveBranchInfo[];
  hasPendingDecision: boolean;
}

export function resolveEffectiveTaskFields(
  task: Pick<TaskView, 'title' | 'done_when' | 'checklist'>,
): EffectiveTaskFields {
  const visible = getVisibleChecklist(task.checklist);
  let title = task.title;
  let done_when = task.done_when;
  const activeBranches: ActiveBranchInfo[] = [];
  let hasPendingDecision = false;

  for (const item of visible) {
    if (!isDecisionItem(item)) continue;
    const active = getActiveDecisionOption(item);
    if (!active) {
      hasPendingDecision = true;
      continue;
    }
    activeBranches.push({
      decisionId: item.id,
      decisionLabel: item.label,
      option: active,
    });
    if (active.title) title = active.title;
    if (active.done_when) done_when = active.done_when;
  }

  return { title, done_when, activeBranches, hasPendingDecision };
}

export function countVisibleChecklist(items: ChecklistItem[]): {
  checked: number;
  total: number;
  pendingDecisions: number;
  hasDecisions: boolean;
} {
  const visible = getVisibleChecklist(items);
  let checked = 0;
  let pendingDecisions = 0;
  let hasDecisions = false;
  for (const item of visible) {
    if (isDecisionItem(item)) {
      hasDecisions = true;
      if (item.selected_option) {
        checked += 1;
      } else {
        pendingDecisions += 1;
      }
    } else if (item.checked) {
      checked += 1;
    }
  }
  return { checked, total: visible.length, pendingDecisions, hasDecisions };
}

export function countHiddenBranchSteps(items: ChecklistItem[], decisionId: string): number {
  return items.filter((item) => item.when_decision_id === decisionId && item.when_option !== '*').length;
}
