import type { TaskStore } from '../db/store.ts';
import { getOwnerActor } from '../server/config.ts';
import type { TaskLink, TaskStatus, TaskView } from '../shared/types.ts';

export interface ParsedChecklistRow {
  section: string;
  rawStatus: string;
  title: string;
  deadlineText: string;
  links: TaskLink[];
  notes: string;
  slug: string;
}

export interface ImportResult {
  project_task: TaskView;
  created: number;
  updated: number;
  skipped_done: number;
  unchanged: number;
}

function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function extractLinks(cell: string): TaskLink[] {
  const links: TaskLink[] = [];
  const regex = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cell)) !== null) {
    const label = match[1].trim();
    const url = match[2].trim();
    const kind: TaskLink['kind'] = url.includes('mail.google.com') ? 'gmail' : 'url';
    links.push({ label, url, kind });
  }
  return links;
}

export function parseMarkdownChecklistTable(markdown: string): {
  projectTitle: string;
  rows: ParsedChecklistRow[];
} {
  const lines = markdown.split('\n');
  let projectTitle = 'Imported Checklist';
  let currentSection = 'General';
  const rows: ParsedChecklistRow[] = [];

  for (const line of lines) {
    if (line.startsWith('# ') && projectTitle === 'Imported Checklist') {
      projectTitle = stripMarkdownFormatting(line.slice(2));
      continue;
    }
    if (line.startsWith('## ')) {
      currentSection = stripMarkdownFormatting(line.slice(3));
      continue;
    }
    if (!line.startsWith('|')) continue;
    if (line.startsWith('| Status') || line.startsWith('| :---')) continue;

    const parts = line
      .split('|')
      .slice(1, -1)
      .map((p) => p.trim());
    if (parts.length < 5) continue;

    const [rawStatusCell, accountCell, deadlineCell, linksCell, notesCell] = parts;
    const rawStatus = stripMarkdownFormatting(rawStatusCell);
    const title = stripMarkdownFormatting(accountCell);
    if (!title) continue;

    const deadlineText = stripMarkdownFormatting(deadlineCell);
    const links = extractLinks(linksCell);
    const notes = stripMarkdownFormatting(notesCell);
    const slug = slugify(title);

    rows.push({
      section: currentSection,
      rawStatus,
      title,
      deadlineText,
      links,
      notes: deadlineText ? `[${deadlineText}] ${notes}` : notes,
      slug,
    });
  }

  return { projectTitle, rows };
}

function mapRowSchedule(row: ParsedChecklistRow): {
  status: TaskStatus;
  defer_at: string | null;
  planned_for: string | null;
  deadline_at: string | null;
  priority: number;
} {
  const dl = row.deadlineText.toLowerCase();
  const st = row.rawStatus.toLowerCase();

  if (st === 'waiting') {
    return {
      status: 'waiting_on_human',
      defer_at: dl.includes('after dec 16') ? '2026-12-16' : null,
      planned_for: null,
      deadline_at: dl.includes('dec 16') ? '2026-12-16' : null,
      priority: 1,
    };
  }

  if (dl.includes('immediate') || dl.includes('check dec 1') || dl.includes('after dec 1')) {
    return {
      status: 'ready',
      defer_at: null,
      planned_for: '2026-12-01',
      deadline_at: dl.includes('dec 16') ? '2026-12-16' : null,
      priority: 2,
    };
  }

  if (dl.includes('check dec 2')) {
    return {
      status: 'ready',
      defer_at: null,
      planned_for: '2026-12-02',
      deadline_at: '2026-12-02',
      priority: 2,
    };
  }

  if (row.title.toLowerCase().includes('amazon') && dl.includes('move week')) {
    return {
      status: 'ready',
      defer_at: null,
      planned_for: '2026-12-01',
      deadline_at: null,
      priority: 2,
    };
  }

  if (dl.includes('dec 9')) {
    return {
      status: 'ready',
      defer_at: null,
      planned_for: null,
      deadline_at: '2026-12-09',
      priority: 1,
    };
  }

  if (dl.includes('on dec 16')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-16',
      planned_for: null,
      deadline_at: '2026-12-16',
      priority: 1,
    };
  }

  if (dl.includes('before dec 16')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-04',
      planned_for: null,
      deadline_at: '2026-12-16',
      priority: 1,
    };
  }

  if (dl.includes('before move-in')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-10',
      planned_for: null,
      deadline_at: '2026-12-16',
      priority: 1,
    };
  }

  if (dl.includes('before dec 20')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-10',
      planned_for: null,
      deadline_at: '2026-12-20',
      priority: 1,
    };
  }

  if (dl.includes('before dec 21')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-12',
      planned_for: null,
      deadline_at: '2026-12-21',
      priority: 1,
    };
  }

  if (dl.includes('dec 29')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-15',
      planned_for: null,
      deadline_at: '2026-12-29',
      priority: 1,
    };
  }

  if (dl.includes('dec 31')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-15',
      planned_for: null,
      deadline_at: '2026-12-31',
      priority: 1,
    };
  }

  if (dl.includes('within 10 days')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-16',
      planned_for: null,
      deadline_at: '2026-12-26',
      priority: 1,
    };
  }

  if (dl.includes('before mid-dec') || dl.includes('move week') || dl.includes('move day')) {
    return {
      status: 'deferred',
      defer_at: '2026-12-12',
      planned_for: null,
      deadline_at: null,
      priority: 0,
    };
  }

  return {
    status: 'deferred',
    defer_at: '2026-12-20',
    planned_for: null,
    deadline_at: dl.includes('within 30 days') ? '2027-01-15' : null,
    priority: 0,
  };
}

export function importChecklistMarkdown(
  store: TaskStore,
  markdown: string,
  options?: {
    projectKey?: string;
    area?: string;
    includeDone?: boolean;
    sourceFile?: string;
    actor?: string;
  },
): ImportResult {
  const { projectTitle, rows } = parseMarkdownChecklistTable(markdown);
  const projectKey = options?.projectKey ?? slugify(projectTitle);
  const area = options?.area ?? 'admin';
  const actor = options?.actor ?? 'import:checklist';
  const rootRef = `${projectKey}:root`;

  const existingRoot = store.db
    .prepare('SELECT id FROM tasks WHERE external_ref = ?')
    .get(rootRef) as { id: string } | undefined;

  const projectTask = existingRoot
    ? store.getTask(existingRoot.id)
    : store.createTask({
        external_ref: rootRef,
        title: projectTitle,
        area,
        status: 'ready',
        owner_type: 'human',
        notes: options?.sourceFile ? `Imported from ${options.sourceFile}` : '',
        links: options?.sourceFile
          ? [{ label: 'Checklist File', url: `file://${options.sourceFile}`, kind: 'file' }]
          : [],
        actor,
      });

  let created = 0;
  let updated = 0;
  let skippedDone = 0;
  let unchanged = 0;

  for (const row of rows) {
    const isStrictlyDone = row.rawStatus.toLowerCase() === 'done';
    if (isStrictlyDone && !options?.includeDone) {
      skippedDone++;
      continue;
    }

    const externalRef = `${projectKey}:${row.slug}`;
    const schedule = isStrictlyDone
      ? { status: 'done' as const, defer_at: null, planned_for: null, deadline_at: null, priority: 0 }
      : mapRowSchedule(row);

    const existing = store.db
      .prepare('SELECT id FROM tasks WHERE external_ref = ?')
      .get(externalRef) as { id: string } | undefined;

    if (!existing) {
      store.createTask({
        external_ref: externalRef,
        parent_id: projectTask.id,
        title: row.title,
        notes: row.notes,
        area,
        tags: [row.section],
        status: schedule.status,
        owner_type: 'human',
        assignee: schedule.status === 'waiting_on_human' ? getOwnerActor() : null,
        priority: schedule.priority,
        defer_at: schedule.defer_at,
        planned_for: schedule.planned_for,
        deadline_at: schedule.deadline_at,
        links: row.links,
        actor,
      });
      created++;
    } else {
      const current = store.getTask(existing.id);
      const linksChanged = JSON.stringify(current.links) !== JSON.stringify(row.links);
      if (current.title !== row.title || current.notes !== row.notes || linksChanged) {
        store.updateTask(current.id, {
          title: row.title,
          notes: row.notes,
          links: row.links,
          tags: [row.section],
          actor,
          reason: 'Re-synced from checklist markdown',
        });
        updated++;
      } else {
        unchanged++;
      }
    }
  }

  return {
    project_task: store.getTask(projectTask.id),
    created,
    updated,
    skipped_done: skippedDone,
    unchanged,
  };
}
