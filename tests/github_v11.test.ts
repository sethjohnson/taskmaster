import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { processExtPushQueue, syncGitHubRepos } from '../src/adapters/github.ts';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-v11-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  return {
    store,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('3-way GitHub merge preserves local workflow states and separates configured repo component', async () => {
  const { store, cleanup } = makeStore();
  const prevRules = process.env.TASKMASTER_GITHUB_REPO_RULES;
  process.env.TASKMASTER_GITHUB_REPO_RULES = JSON.stringify({
    'octocat/app': { fixedArea: 'projects', labelToComponent: true, defaultOwner: 'agent' },
  });
  try {
    let remoteTitle = 'Initial solver bug';
    let remoteUpdatedAt = '2026-12-01T01:00:00Z';

    const runner = async (args: string[]) => {
      if (args[0] === 'issue' && args[1] === 'list') {
        const state = args[args.indexOf('--state') + 1];
        if (state === 'open') {
          return JSON.stringify([
            {
              number: 174,
              title: remoteTitle,
              body: 'Remote body',
              state: 'OPEN',
              url: 'https://github.com/octocat/app/issues/174',
              updatedAt: remoteUpdatedAt,
              labels: [{ name: 'area:3d' }, { name: 'bug' }],
            },
            {
              number: 999,
              title: 'Historical closed',
              body: '',
              state: 'CLOSED',
              url: 'https://github.com/octocat/app/issues/999',
              updatedAt: '2025-01-01T00:00:00Z',
              labels: [],
            },
          ]);
        }
        return '[]';
      }
      return '';
    };

    const first = await syncGitHubRepos(store, ['octocat/app'], runner);
    assert.equal(first.created, 1); // CLOSED #999 skipped on initial sync

    const ghTask = store.listTasks({ source_kind: 'github' })[0];
    assert.equal(ghTask.area, 'projects');
    assert.equal(ghTask.component, '3d');
    assert.deepEqual(ghTask.tags, ['bug']);

    // Agent claims, submits for review, and owner adds local notes
    store.claimTask(ghTask.id, { agent_id: 'agent:claude' });
    store.submitForReview(ghTask.id, { actor: 'agent:claude', proof: { exit_code: 0 } });
    store.updateTask(ghTask.id, { notes: 'Owner local review note' });

    // Remote title changes on GitHub (remote status unchanged -> local in_review must survive!)
    remoteTitle = 'Updated solver bug title';
    remoteUpdatedAt = '2026-12-01T02:00:00Z';
    const second = await syncGitHubRepos(store, ['octocat/app'], runner);
    assert.equal(second.updated, 1);

    const after = store.getTask(ghTask.id);
    assert.equal(after.title, 'Updated solver bug title');
    assert.equal(after.status, 'in_review');
    assert.equal(after.notes, 'Owner local review note');
  } finally {
    if (prevRules === undefined) delete process.env.TASKMASTER_GITHUB_REPO_RULES;
    else process.env.TASKMASTER_GITHUB_REPO_RULES = prevRules;
    cleanup();
  }
});

test('durable ext_push_queue handles close reason, reopen, backoff, and pull protection', async () => {
  const { store, cleanup } = makeStore();
  try {
    const task = store.createTask({
      source_kind: 'github',
      external_ref: 'octocat/tasks#12',
      ext_updated_at: '2026-12-01T00:00:00Z',
      ext_snapshot_json: JSON.stringify({ status: 'ready', title: 'Test issue', body: '' }),
      title: 'Test issue',
      area: 'servers',
      status: 'ready',
      owner_type: 'agent',
    });

    // Skip with not_planned enqueues close push
    store.completeTask(task.id, { status: 'wont_do', close_reason: 'not_planned' });
    assert.equal(store.getExtPushStatus().pending, 1);

    // Pull sync skips tasks with pending push queue entries
    const syncRes = await syncGitHubRepos(store, ['octocat/tasks'], async (args) => {
      if (args[1] === 'list' && args.includes('open')) {
        return JSON.stringify([
          {
            number: 12,
            title: 'Test issue',
            body: '',
            state: 'OPEN',
            url: 'https://github.com/octocat/tasks/issues/12',
            updatedAt: '2026-12-01T05:00:00Z',
            labels: [],
          },
        ]);
      }
      return '[]';
    });
    assert.equal(syncRes.skipped_pending_push, 1);
    assert.equal(store.getTask(task.id).status, 'wont_do');

    // Simulated push failure increments attempts and keeps item queued
    const failRes = await processExtPushQueue(store, async () => {
      throw new Error('rate limit');
    });
    assert.equal(failRes.failed, 1);
    assert.equal(store.getExtPushStatus().failed, 1);

    // Force retry window ready and succeed
    store.db.prepare("UPDATE ext_push_queue SET next_attempt_at = '2000-01-01T00:00:00Z'").run();
    const ghCmds: string[][] = [];
    const okRes = await processExtPushQueue(store, async (args) => {
      ghCmds.push(args);
      return '';
    });
    assert.equal(okRes.processed, 1);
    assert.equal(store.getExtPushStatus().pending, 0);
    assert.ok(ghCmds[0].includes('--reason'));
    assert.ok(ghCmds[0].includes('not planned'));

    // Reopen enqueues gh issue reopen
    store.updateTask(task.id, { status: 'ready' });
    await processExtPushQueue(store, async (args) => {
      ghCmds.push(args);
      return '';
    });
    assert.ok(ghCmds[1][1] === 'reopen');
  } finally {
    cleanup();
  }
});

test('taxonomy separates areas, tags, and explicit is_list from checklists', () => {
  const { store, cleanup } = makeStore();
  try {
    // Unknown #hashtag becomes a tag instead of creating an area
    const cap = store.parseQuickCapture('Test capture #nonexistentarea @today');
    assert.equal(cap.area, null);
    assert.deepEqual(cap.tags, ['nonexistentarea']);

    // Known #area sets area
    const capKnown = store.parseQuickCapture('Call plumber #house @today');
    assert.equal(capKnown.area, 'house');
    assert.deepEqual(capKnown.tags, []);

    // Multi-step task without is_list stays out of errands/lists view
    const codingTask = store.createTask({
      title: 'Refactor solver',
      area: 'projects',
      status: 'ready',
      checklist: ['Step 1', 'Step 2'],
    });
    const listTask = store.createTask({
      title: 'Costco run',
      area: 'errands',
      status: 'ready',
      checklist: ['Coffee'],
    });

    const errandsIds = store.listTasks({ view: 'errands' }).map((t) => t.id);
    assert.ok(!errandsIds.includes(codingTask.id));
    assert.ok(errandsIds.includes(listTask.id));
  } finally {
    cleanup();
  }
});
