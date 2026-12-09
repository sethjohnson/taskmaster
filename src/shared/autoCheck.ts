import { getVisibleChecklist } from './decisions.ts';
import type {
  ChecklistAutoCheck,
  ChecklistAutoCheckProof,
  ChecklistItem,
  TaskLink,
  TaskView,
} from './types.ts';

export const DEFAULT_AUTO_CHECK_TIMEOUT_HOURS = 72;

const VALID_LINK_KINDS = new Set<NonNullable<TaskLink['kind']>>([
  'url',
  'file',
  'discord',
  'gmail',
  'github',
  'commit',
  'mailto',
]);

function normalizeLinksList(raw: unknown): TaskLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TaskLink[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : url;
    const rawKind = typeof rec.kind === 'string' ? rec.kind.trim().toLowerCase() : '';
    const kind = VALID_LINK_KINDS.has(rawKind as NonNullable<TaskLink['kind']>)
      ? (rawKind as NonNullable<TaskLink['kind']>)
      : /^mailto:/i.test(url)
        ? 'mailto'
        : url.includes('mail.google.com')
          ? 'gmail'
          : undefined;
    out.push(kind ? { label, url, kind } : { label, url });
  }
  return out.length > 0 ? out : undefined;
}

function normalizeProof(raw: unknown): ChecklistAutoCheckProof | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const out: ChecklistAutoCheckProof = {};
  if (typeof rec.gmail_msg_id === 'string' && rec.gmail_msg_id.trim()) {
    out.gmail_msg_id = rec.gmail_msg_id.trim();
  }
  if (typeof rec.subject === 'string' && rec.subject.trim()) {
    out.subject = rec.subject.trim();
  }
  if (typeof rec.from === 'string' && rec.from.trim()) {
    out.from = rec.from.trim();
  } else if (rec.from === null) {
    out.from = null;
  }
  if (typeof rec.gmail_url === 'string' && rec.gmail_url.trim()) {
    out.gmail_url = rec.gmail_url.trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function normalizeAutoCheck(raw: unknown): ChecklistAutoCheck | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const kind = rec.kind === 'gmail' ? 'gmail' : null;
  const query = typeof rec.query === 'string' ? rec.query.trim() : '';
  if (!kind || !query) return null;

  const out: ChecklistAutoCheck = { kind, query };
  if (typeof rec.subject_regex === 'string' && rec.subject_regex.trim()) {
    out.subject_regex = rec.subject_regex.trim();
  }
  if (typeof rec.body_regex === 'string' && rec.body_regex.trim()) {
    out.body_regex = rec.body_regex.trim();
  }
  if (typeof rec.timeout_hours === 'number' && Number.isFinite(rec.timeout_hours) && rec.timeout_hours > 0) {
    out.timeout_hours = Math.round(rec.timeout_hours * 100) / 100;
  }
  if (typeof rec.followup_label === 'string' && rec.followup_label.trim()) {
    out.followup_label = rec.followup_label.trim();
  }
  const followupLinks = normalizeLinksList(rec.followup_links);
  if (followupLinks) {
    out.followup_links = followupLinks;
  }
  if (rec.on_match === 'close' || rec.on_match === 'review') {
    out.on_match = rec.on_match;
  }
  if (typeof rec.armed_at === 'string' && rec.armed_at.trim()) {
    out.armed_at = rec.armed_at.trim();
  }
  if (typeof rec.expires_at === 'string' && rec.expires_at.trim()) {
    out.expires_at = rec.expires_at.trim();
  }
  if (typeof rec.matched_at === 'string' && rec.matched_at.trim()) {
    out.matched_at = rec.matched_at.trim();
  }
  const proof = normalizeProof(rec.matched_proof);
  if (proof) {
    out.matched_proof = proof;
  }
  if (typeof rec.timed_out_at === 'string' && rec.timed_out_at.trim()) {
    out.timed_out_at = rec.timed_out_at.trim();
  }
  return out;
}

/** Reset runtime state when cloning an auto-check step onto a recurring next occurrence. */
export function resetAutoCheckForRecurrence(ac: ChecklistAutoCheck): ChecklistAutoCheck {
  const out: ChecklistAutoCheck = {
    kind: ac.kind,
    query: ac.query,
  };
  if (ac.subject_regex) out.subject_regex = ac.subject_regex;
  if (ac.body_regex) out.body_regex = ac.body_regex;
  if (ac.timeout_hours) out.timeout_hours = ac.timeout_hours;
  if (ac.followup_label) out.followup_label = ac.followup_label;
  if (ac.followup_links) out.followup_links = ac.followup_links;
  if (ac.on_match) out.on_match = ac.on_match;
  return out;
}

export function getVisibleAutoCheckItems(checklist: ChecklistItem[]): ChecklistItem[] {
  return getVisibleChecklist(checklist).filter((item) => Boolean(item.auto_check));
}

export function isItemAutoArmed(item: ChecklistItem): boolean {
  return Boolean(
    !item.checked &&
      item.auto_check?.armed_at &&
      !item.auto_check?.matched_at &&
      !item.auto_check?.timed_out_at,
  );
}

export function isItemAutoTimedOut(item: ChecklistItem): boolean {
  return Boolean(
    !item.checked &&
      item.auto_check?.timed_out_at &&
      !item.auto_check?.armed_at &&
      !item.auto_check?.matched_at,
  );
}

export function isItemAutoMatched(item: ChecklistItem): boolean {
  return Boolean(item.checked && item.auto_check?.matched_at);
}

export function getActiveSoftFinishItem(
  task: Pick<TaskView, 'status' | 'checklist'>,
): ChecklistItem | null {
  if (task.status === 'done' || task.status === 'wont_do') return null;
  const visible = getVisibleChecklist(task.checklist);
  return visible.find((item) => isItemAutoArmed(item)) ?? null;
}

export function isTaskSoftFinished(task: Pick<TaskView, 'status' | 'checklist'>): boolean {
  return task.status === 'deferred' && Boolean(getActiveSoftFinishItem(task));
}

export function getTimedOutAutoCheckItem(
  task: Pick<TaskView, 'status' | 'checklist'>,
): ChecklistItem | null {
  if (task.status === 'done' || task.status === 'wont_do') return null;
  const visible = getVisibleChecklist(task.checklist);
  return visible.find((item) => isItemAutoTimedOut(item)) ?? null;
}

export function getPendingAutoCheckItem(
  task: Pick<TaskView, 'status' | 'checklist'>,
): ChecklistItem | null {
  if (task.status === 'done' || task.status === 'wont_do') return null;
  const visible = getVisibleChecklist(task.checklist);
  return visible.find((item) => !item.checked && Boolean(item.auto_check)) ?? null;
}

export function areAllManualStepsChecked(checklist: ChecklistItem[]): boolean {
  const visible = getVisibleChecklist(checklist);
  const manual = visible.filter((item) => !item.auto_check);
  return manual.every((item) => item.checked);
}

export function formatRemainingAutoWindow(
  expiresAt: string | null | undefined,
  nowIso = new Date().toISOString(),
): string {
  if (!expiresAt) return '';
  const diffMs = new Date(expiresAt).getTime() - new Date(nowIso).getTime();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'due now';
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours <= 72) return `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
}
