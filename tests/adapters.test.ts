import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pushTaskStatusToGitHub, syncGitHubRepos } from '../src/adapters/github.ts';
import { createTemplate, instantiateTemplate } from '../src/adapters/templates.ts';
import {
  createVerificationRule,
  handleWebhookIngress,
  runGmailVerification,
} from '../src/adapters/verifier.ts';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { AlertRouter } from '../src/server/alerts.ts';

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-adapters-test-'));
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

test('GitHub sync mirrors issues with area/state mapping and pushes closes back', async () => {
  const { store, cleanup } = makeStore();
  const ghCalls: string[][] = [];

  try {
    const fakeRunner = async (args: string[]) => {
      ghCalls.push(args);
      if (args[0] === 'issue' && args[1] === 'list') {
        const repoIdx = args.indexOf('-R');
        const repo = args[repoIdx + 1];
        if (repo === 'octocat/tasks') {
          return JSON.stringify([
            {
              number: 11,
              title: 'Backfill Gmail receipts',
              body: 'Context: receipt pipeline',
              state: 'OPEN',
              url: 'https://github.com/octocat/tasks/issues/11',
              updatedAt: '2026-12-01T00:00:00Z',
              labels: [{ name: 'area:admin' }, { name: 'deferred' }, { name: 'size:s' }],
            },
          ]);
        }
        return '[]';
      }
      return '';
    };

    const first = await syncGitHubRepos(store, ['octocat/tasks', 'octocat/app'], fakeRunner);
    assert.equal(first.created, 1);

    // Second sync is idempotent
    const second = await syncGitHubRepos(store, ['octocat/tasks'], fakeRunner);
    assert.equal(second.unchanged, 1);

    const tasks = store.listTasks({ source_kind: 'github' });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].area, 'admin');
    assert.equal(tasks[0].status, 'deferred');
    assert.equal(tasks[0].external_ref, 'octocat/tasks#11');

    const { task: closed } = store.completeTask(tasks[0].id, { status: 'done' });
    const pushed = await pushTaskStatusToGitHub(closed, fakeRunner);
    assert.equal(pushed, true);
    assert.ok(ghCalls.some((c) => c[0] === 'issue' && c[1] === 'close' && c[2] === '11'));
  } finally {
    cleanup();
  }
});

test('HMAC webhook verification closes tasks and deduplicates replays', async () => {
  const { store, cleanup } = makeStore();
  try {
    const task = store.createTask({
      title: 'Deploy homelab backup',
      area: 'servers',
      status: 'waiting_on_agent',
      done_when: 'Backup webhook ok',
    });
    const secret = 'super-secret-hmac-key';
    const rule = createVerificationRule(store, {
      task_ref: task.id,
      kind: 'webhook',
      matcher: { event_type: 'backup_ok' },
      action: 'close',
      secret,
    });

    const body = JSON.stringify({ event_id: 'evt-9001', event_type: 'backup_ok', bytes: 4096 });
    const sig = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;

    // Bad signature rejected
    await assert.rejects(
      () =>
        handleWebhookIngress(store, rule.id, {
          rawBody: body,
          signatureHeader: 'sha256=deadbeef',
        }),
      /Invalid webhook HMAC signature/,
    );

    // Valid signature closes task
    const ok = await handleWebhookIngress(store, rule.id, { rawBody: body, signatureHeader: sig });
    assert.equal(ok.duplicate, false);
    assert.equal(ok.matched, true);
    assert.equal(ok.task?.status, 'done');

    // Replay returns duplicate=true
    const replay = await handleWebhookIngress(store, rule.id, { rawBody: body, signatureHeader: sig });
    assert.equal(replay.duplicate, true);
  } finally {
    cleanup();
  }
});

test('Gmail verification matches confirmation emails deterministically and moves task to review', async () => {
  const { store, cleanup } = makeStore();
  const alerted: string[] = [];
  const alerts = new AlertRouter({
    sendDiscord: async (_t, msg) => {
      alerted.push(msg);
    },
  });

  try {
    const task = store.createTask({
      title: 'Confirm USPS forwarding',
      area: 'admin',
      status: 'waiting_on_human',
    });
    createVerificationRule(store, {
      task_ref: task.id,
      kind: 'gmail',
      matcher: {
        query: 'from:usps.com forwarding',
        subject_regex: 'Confirmation',
      },
      action: 'review',
    });

    const result = await runGmailVerification(store, {
      alerts,
      search: async () => [
        {
          id: 'msg-77',
          subject: 'Your USPS Change of Address Confirmation',
          from: 'auto@usps.com',
          snippet: 'Confirmation number 12345',
        },
      ],
    });
    assert.equal(result.matched, 1);
    assert.equal(store.getTask(task.id).status, 'in_review');
    assert.equal(alerted.length, 1);
  } finally {
    cleanup();
  }
});

test('Templates instantiate checklist items with relative tripartite date offsets', () => {
  const { store, cleanup } = makeStore();
  try {
    const tpl = createTemplate(store, {
      name: 'Trip Prep',
      area: 'travel',
      items: [
        {
          title: 'Set mail hold',
          defer_offset_days: -7,
          planned_offset_days: -5,
          deadline_offset_days: -2,
          checklist: ['USPS site', 'Ask neighbor'],
        },
      ],
    });

    const created = instantiateTemplate(store, tpl.id, { anchor_date: '2026-12-20' });
    assert.equal(created.length, 1);
    assert.equal(created[0].defer_at, '2026-12-13');
    assert.equal(created[0].planned_for, '2026-12-15');
    assert.equal(created[0].deadline_at, '2026-12-18');
    assert.equal(created[0].checklist.length, 2);
  } finally {
    cleanup();
  }
});
