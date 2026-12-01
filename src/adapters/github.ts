import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { TaskStore } from '../db/store.ts';
import type { TaskSize, TaskStatus, TaskView } from '../shared/types.ts';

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

export function defaultGhRunner(ghBin = '/home/linuxbrew/.linuxbrew/bin/gh'): GhRunner {
  return async (args: string[]) => {
    const { stdout } = await execFileAsync(ghBin, args, { maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  };
}

function mapGitHubIssueToTaskFields(repo: string, issue: GhIssueItem): {
  area: string;
  status: TaskStatus;
  size: TaskSize | null;
  priority: number;
  tags: string[];
} {
  const labelNames = issue.labels.map((l) => l.name);
  const areaLabel = labelNames.find((n) => n.startsWith('area:'));
  const repoShort = repo.split('/').pop() ?? repo;
  const area = areaLabel ? areaLabel.slice('area:'.length) : repoShort;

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

  const tags = labelNames.filter(
    (n) =>
      !n.startsWith('area:') &&
      !n.startsWith('size:') &&
      n !== 'in-progress' &&
      n !== 'blocked' &&
      n !== 'deferred' &&
      n !== 'priority:high' &&
      n !== 'priority:low',
  );

  return { area, status, size, priority, tags };
}

export interface GitHubSyncResult {
  repos: string[];
  created: number;
  updated: number;
  unchanged: number;
}

export async function syncGitHubRepos(
  store: TaskStore,
  repos: string[],
  runner: GhRunner = defaultGhRunner(),
): Promise<GitHubSyncResult> {
  let created = 0;
  let updated = 0;
  let unchanged = 0;

  for (const repo of repos) {
    const raw = await runner([
      'issue',
      'list',
      '-R',
      repo,
      '--state',
      'all',
      '--limit',
      '50',
      '--json',
      'number,title,body,state,labels,url,updatedAt',
    ]);
    const issues = JSON.parse(raw) as GhIssueItem[];

    for (const issue of issues) {
      const externalRef = `${repo}#${issue.number}`;
      const mapped = mapGitHubIssueToTaskFields(repo, issue);
      const existingRow = store.db
        .prepare('SELECT id FROM tasks WHERE external_ref = ?')
        .get(externalRef) as { id: string } | undefined;

      if (!existingRow) {
        store.createTask({
          source_kind: 'github',
          external_ref: externalRef,
          title: issue.title,
          notes: issue.body ?? '',
          area: mapped.area,
          status: mapped.status,
          owner_type: 'agent',
          size: mapped.size,
          priority: mapped.priority,
          tags: mapped.tags,
          links: [{ label: externalRef, url: issue.url, kind: 'github' }],
          actor: 'sync:github',
        });
        created++;
        continue;
      }

      const existing = store.getTask(existingRow.id);
      const changed =
        existing.title !== issue.title ||
        existing.status !== mapped.status ||
        existing.area !== mapped.area ||
        existing.size !== mapped.size ||
        existing.priority !== mapped.priority;

      if (changed) {
        store.updateTask(existing.id, {
          title: issue.title,
          notes: issue.body ?? existing.notes,
          area: mapped.area,
          status: mapped.status,
          size: mapped.size,
          priority: mapped.priority,
          tags: mapped.tags,
          actor: 'sync:github',
          reason: `Synced from ${externalRef}`,
        });
        updated++;
      } else {
        unchanged++;
      }
    }
  }

  return { repos, created, updated, unchanged };
}

export async function pushTaskStatusToGitHub(
  task: TaskView,
  runner: GhRunner = defaultGhRunner(),
): Promise<boolean> {
  if (task.source_kind !== 'github' || !task.external_ref) return false;
  const match = /^([^#]+)#(\d+)$/.exec(task.external_ref);
  if (!match) return false;
  const [, repo, num] = match;

  if (task.status === 'done' || task.status === 'wont_do') {
    await runner(['issue', 'close', num, '-R', repo, '-c', 'Closed via Taskmaster']);
    return true;
  }

  const addLabels: string[] = [];
  const removeLabels: string[] = ['deferred', 'blocked', 'in-progress'];
  if (task.status === 'deferred') addLabels.push('deferred');
  if (task.status === 'waiting_on_human' || task.status === 'waiting_on_agent') addLabels.push('blocked');
  if (task.status === 'claimed') addLabels.push('in-progress');

  const toRemove = removeLabels.filter((l) => !addLabels.includes(l));
  const args = ['issue', 'edit', num, '-R', repo];
  for (const l of addLabels) args.push('--add-label', l);
  for (const l of toRemove) args.push('--remove-label', l);
  if (args.length > 5) {
    await runner(args);
  }
  return true;
}
