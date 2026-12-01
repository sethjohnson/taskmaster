import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import type { TaskStore } from '../db/store.ts';
import type { OwnerType, TaskSize, TaskStatus, TaskView } from '../shared/types.ts';

const execFileAsync = promisify(execFile);

export interface GhIssueItem {
  number: number;
  title: string;
  body: string;
  state: 'OPEN' | 'CLOSED';
  url: string;
  updatedAt: string;
  labels: Array<{ name: string }>;
}

export type GhRunner = (args: string[]) => Promise<string>;

function resolveGhBin(): string {
  if (process.env.GH_BIN) return process.env.GH_BIN;
  if (fs.existsSync('/home/linuxbrew/.linuxbrew/bin/gh')) {
    return '/home/linuxbrew/.linuxbrew/bin/gh';
  }
  return 'gh';
}

export function defaultGhRunner(ghBin = resolveGhBin()): GhRunner {
  return async (args: string[]) => {
    const { stdout } = await execFileAsync(ghBin, args, { maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  };
}

interface RepoRule {
  fixedArea: string | null;
  labelToComponent: boolean;
  defaultOwner: OwnerType;
}

const REPO_RULES: Record<string, RepoRule> = {
  'octocat/app': {
    fixedArea: 'projects',
    labelToComponent: true,
    defaultOwner: 'agent',
  },
  'octocat/tasks': {
    fixedArea: null,
    labelToComponent: false,
    defaultOwner: 'agent',
  },
};

interface MappedIssueFields {
  title: string;
  body: string;
  area: string | null;
  component: string | null;
  status: TaskStatus;
  owner_type: OwnerType;
  size: TaskSize | null;
  priority: number;
  tags: string[];
}

export function mapGitHubIssueToTaskFields(
  repo: string,
  issue: GhIssueItem,
  hasArea: (key: string) => boolean,
): MappedIssueFields {
  const rule = REPO_RULES[repo] ?? {
    fixedArea: null,
    labelToComponent: false,
    defaultOwner: 'agent' as OwnerType,
  };
  const labelNames = issue.labels.map((l) => l.name);
  const areaLabel = labelNames.find((n) => n.startsWith('area:'));
  const rawAreaVal = areaLabel ? areaLabel.slice('area:'.length).toLowerCase() : null;

  let area: string | null = rule.fixedArea;
  let component: string | null = null;
  const extraTags: string[] = [];

  if (rule.labelToComponent && rawAreaVal) {
    component = rawAreaVal === rule.fixedArea ? null : rawAreaVal;
  } else if (!area && rawAreaVal) {
    if (hasArea(rawAreaVal)) {
      area = rawAreaVal;
    } else {
      extraTags.push(`area:${rawAreaVal}`);
    }
  }

  const sizeLabel = labelNames.find((n) => n.startsWith('size:'));
  const sizeVal = sizeLabel?.slice('size:'.length);
  const size: TaskSize | null =
    sizeVal === 's' || sizeVal === 'm' || sizeVal === 'l' ? sizeVal : null;

  let priority = 0;
  if (labelNames.includes('priority:high')) priority = 2;
  else if (labelNames.includes('priority:low')) priority = -1;

  let status: TaskStatus = 'ready';
  if (issue.state === 'CLOSED') {
    status = 'done';
  } else if (labelNames.includes('in-progress')) {
    status = 'claimed';
  } else if (labelNames.includes('blocked')) {
    status = 'waiting_on_human';
  } else if (labelNames.includes('deferred')) {
    status = 'deferred';
  }

  const owner_type: OwnerType = labelNames.includes('owner:human') ? 'human' : rule.defaultOwner;

  const tags = [
    ...extraTags,
    ...labelNames.filter(
      (n) =>
        !n.startsWith('area:') &&
        !n.startsWith('size:') &&
        n !== 'in-progress' &&
        n !== 'blocked' &&
        n !== 'deferred' &&
        n !== 'priority:high' &&
        n !== 'priority:low' &&
        n !== 'owner:human',
    ),
  ];

  return {
    title: issue.title,
    body: issue.body ?? '',
    area,
    component,
    status,
    owner_type,
    size,
    priority,
    tags,
  };
}

export interface GitHubSyncResult {
  repos: string[];
  created: number;
  updated: number;
  unchanged: number;
  skipped_pending_push: number;
}

function getRepoCursor(store: TaskStore, repo: string): string | null {
  const row = store.db
    .prepare('SELECT last_synced_at FROM github_sync_cursor WHERE repo = ?')
    .get(repo) as { last_synced_at: string } | undefined;
  return row?.last_synced_at ?? null;
}

function setRepoCursor(store: TaskStore, repo: string, nowIso: string): void {
  store.db
    .prepare('INSERT OR REPLACE INTO github_sync_cursor (repo, last_synced_at) VALUES (?, ?)')
    .run(repo, nowIso);
}

export async function syncGitHubRepos(
  store: TaskStore,
  repos: string[],
  runner: GhRunner = defaultGhRunner(),
): Promise<GitHubSyncResult> {
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  let skippedPendingPush = 0;
  const pendingPushTaskIds = store.listPendingExtPushTaskIds();
  const hasArea = (k: string) => store.hasArea(k);

  for (const repo of repos) {
    const syncStartedAt = new Date().toISOString();
    const cursor = getRepoCursor(store, repo);

    const openRaw = await runner([
      'issue',
      'list',
      '-R',
      repo,
      '--state',
      'open',
      '--limit',
      '1000',
      '--json',
      'number,title,body,state,labels,url,updatedAt',
    ]);
    const openIssues = JSON.parse(openRaw) as GhIssueItem[];

    let closedIssues: GhIssueItem[] = [];
    if (cursor) {
      const cursorDate = cursor.slice(0, 10);
      const closedRaw = await runner([
        'issue',
        'list',
        '-R',
        repo,
        '--state',
        'closed',
        '--search',
        `updated:>=${cursorDate}`,
        '--limit',
        '200',
        '--json',
        'number,title,body,state,labels,url,updatedAt',
      ]);
      closedIssues = JSON.parse(closedRaw) as GhIssueItem[];
    }

    const issueMap = new Map<number, GhIssueItem>();
    for (const iss of openIssues) issueMap.set(iss.number, iss);
    for (const iss of closedIssues) {
      if (!issueMap.has(iss.number)) issueMap.set(iss.number, iss);
    }

    // Reconcile locally-open GitHub tasks for this repo that weren't returned by open/recent-closed
    const localOpenForRepo = store.db
      .prepare(
        "SELECT id, external_ref FROM tasks WHERE source_kind = 'github' AND external_ref LIKE ? AND status NOT IN ('done', 'wont_do')",
      )
      .all(`${repo}#%`) as unknown as Array<{ id: string; external_ref: string }>;

    for (const localRow of localOpenForRepo) {
      const m = /#(\d+)$/.exec(localRow.external_ref);
      if (!m) continue;
      const issueNum = Number.parseInt(m[1], 10);
      if (issueMap.has(issueNum)) continue;
      try {
        const viewRaw = await runner([
          'issue',
          'view',
          String(issueNum),
          '-R',
          repo,
          '--json',
          'number,title,body,state,labels,url,updatedAt',
        ]);
        const single = JSON.parse(viewRaw) as GhIssueItem;
        issueMap.set(single.number, single);
      } catch {
        // Issue may have been transferred/deleted
      }
    }

    for (const issue of issueMap.values()) {
      const externalRef = `${repo}#${issue.number}`;
      const existingRow = store.db
        .prepare('SELECT id FROM tasks WHERE external_ref = ?')
        .get(externalRef) as { id: string } | undefined;

      if (!existingRow) {
        // Never import brand-new already-closed historical issues on initial sync
        if (issue.state === 'CLOSED') {
          unchanged++;
          continue;
        }
        const mapped = mapGitHubIssueToTaskFields(repo, issue, hasArea);
        store.createTask({
          source_kind: 'github',
          external_ref: externalRef,
          ext_updated_at: issue.updatedAt,
          ext_snapshot_json: JSON.stringify(mapped),
          title: mapped.title,
          notes: mapped.body,
          area: mapped.area,
          component: mapped.component,
          status: mapped.status,
          owner_type: mapped.owner_type,
          size: mapped.size,
          priority: mapped.priority,
          tags: mapped.tags,
          links: [{ label: externalRef, url: issue.url, kind: 'github' }],
          actor: 'sync:github',
        });
        created++;
        continue;
      }

      if (pendingPushTaskIds.has(existingRow.id)) {
        skippedPendingPush++;
        continue;
      }

      const existing = store.getTask(existingRow.id);
      if (existing.ext_updated_at && existing.ext_updated_at === issue.updatedAt) {
        unchanged++;
        continue;
      }

      const mapped = mapGitHubIssueToTaskFields(repo, issue, hasArea);
      const prevSnapshot: Partial<MappedIssueFields> = existing.ext_snapshot_json
        ? (JSON.parse(existing.ext_snapshot_json) as Partial<MappedIssueFields>)
        : {};

      const patch: Record<string, unknown> = {
        ext_updated_at: issue.updatedAt,
        ext_snapshot_json: JSON.stringify(mapped),
        actor: 'sync:github',
        reason: `Synced from ${externalRef}`,
      };

      let meaningfulDiff = false;
      if (mapped.title !== prevSnapshot.title && existing.title !== mapped.title) {
        patch.title = mapped.title;
        meaningfulDiff = true;
      }
      if (mapped.status !== prevSnapshot.status && existing.status !== mapped.status) {
        patch.status = mapped.status;
        meaningfulDiff = true;
      }
      if (mapped.area !== prevSnapshot.area && existing.area !== mapped.area) {
        patch.area = mapped.area;
        meaningfulDiff = true;
      }
      if (mapped.component !== prevSnapshot.component && existing.component !== mapped.component) {
        patch.component = mapped.component;
        meaningfulDiff = true;
      }
      if (mapped.priority !== prevSnapshot.priority && existing.priority !== mapped.priority) {
        patch.priority = mapped.priority;
        meaningfulDiff = true;
      }
      if (mapped.size !== prevSnapshot.size && existing.size !== mapped.size) {
        patch.size = mapped.size;
        meaningfulDiff = true;
      }
      if (mapped.body !== prevSnapshot.body && existing.notes !== mapped.body) {
        patch.notes = mapped.body;
        meaningfulDiff = true;
      }
      if (JSON.stringify(mapped.tags) !== JSON.stringify(prevSnapshot.tags)) {
        patch.tags = mapped.tags;
        meaningfulDiff = true;
      }

      if (meaningfulDiff || !existing.ext_snapshot_json) {
        store.updateTask(existing.id, patch);
        updated++;
      } else {
        // Only update sync cursor timestamp without touching local user state
        store.db
          .prepare('UPDATE tasks SET ext_updated_at = ?, ext_snapshot_json = ? WHERE id = ?')
          .run(issue.updatedAt, JSON.stringify(mapped), existing.id);
        unchanged++;
      }
    }

    setRepoCursor(store, repo, syncStartedAt);
  }

  return { repos, created, updated, unchanged, skipped_pending_push: skippedPendingPush };
}

export async function processExtPushQueue(
  store: TaskStore,
  runner: GhRunner = defaultGhRunner(),
): Promise<{ processed: number; failed: number }> {
  const due = store.getDueExtPushes();
  let processed = 0;
  let failed = 0;

  for (const item of due) {
    let task: TaskView;
    try {
      task = store.getTask(item.task_id);
    } catch {
      store.markExtPushDone(item.id);
      continue;
    }

    if (task.source_kind !== 'github' || !task.external_ref) {
      store.markExtPushDone(item.id);
      continue;
    }

    const match = /^([^#]+)#(\d+)$/.exec(task.external_ref);
    if (!match) {
      store.markExtPushDone(item.id);
      continue;
    }
    const [, repo, num] = match;

    try {
      if (item.op === 'close') {
        const rawReason = String(item.payload.reason ?? 'completed');
        const ghReason = rawReason === 'completed' ? 'completed' : 'not planned';
        const comment =
          rawReason === 'duplicate'
            ? 'Closed as duplicate via Taskmaster'
            : 'Closed via Taskmaster';
        await runner(['issue', 'close', num, '-R', repo, '--reason', ghReason, '-c', comment]);
      } else if (item.op === 'reopen') {
        await runner(['issue', 'reopen', num, '-R', repo, '-c', 'Reopened via Taskmaster']);
      } else if (item.op === 'sync_labels') {
        const viewRaw = await runner(['issue', 'view', num, '-R', repo, '--json', 'labels']);
        const currentLabels = (JSON.parse(viewRaw) as { labels: Array<{ name: string }> }).labels.map(
          (l) => l.name,
        );
        const targetStatus = String(item.payload.status ?? task.status);
        const wantLabels: string[] = [];
        if (targetStatus === 'deferred') wantLabels.push('deferred');
        if (targetStatus === 'waiting_on_human' || targetStatus === 'waiting_on_agent') {
          wantLabels.push('blocked');
        }
        if (targetStatus === 'claimed') wantLabels.push('in-progress');

        const managed = ['deferred', 'blocked', 'in-progress'];
        const toAdd = wantLabels.filter((l) => !currentLabels.includes(l));
        const toRemove = managed.filter((l) => !wantLabels.includes(l) && currentLabels.includes(l));

        if (toAdd.length > 0 || toRemove.length > 0) {
          const args = ['issue', 'edit', num, '-R', repo];
          for (const l of toAdd) args.push('--add-label', l);
          for (const l of toRemove) args.push('--remove-label', l);
          await runner(args);
        }
      }

      // Refresh snapshot status so subsequent pull sync does not revert this push
      if (task.ext_snapshot_json) {
        const snap = JSON.parse(task.ext_snapshot_json) as Record<string, unknown>;
        snap.status = task.status;
        store.db
          .prepare('UPDATE tasks SET ext_snapshot_json = ? WHERE id = ?')
          .run(JSON.stringify(snap), task.id);
      }

      store.markExtPushDone(item.id);
      processed++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const backoffSec = Math.min(3600, 15 * 2 ** item.attempts);
      const retryAt = new Date(Date.now() + backoffSec * 1000).toISOString();
      store.markExtPushFailed(item.id, msg, retryAt);
      failed++;
    }
  }

  return { processed, failed };
}
