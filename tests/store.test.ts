import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/schema.ts';
import { ConflictError, TaskStore, ValidationError } from '../src/db/store.ts';

function makeStore(): { store: TaskStore; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-store-test-'));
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

test('tripartite dates separate planned intention from hard deadlines and defer gates', () => {
  const { store, cleanup } = makeStore();
  try {
    const now = '2026-12-01T18:00:00.000Z';

    // Planned yesterday, no hard deadline -> NOT overdue, still shows in Today
    const plannedTask = store.createTask(
      {
        title: 'Call insurance',
        area: 'admin',
        status: 'ready',
        planned_for: '2026-11-30',
      },
      now,
    );
    assert.equal(plannedTask.is_overdue, false);
    assert.equal(plannedTask.is_available, true);

    // Hard deadline yesterday -> IS overdue
    const overdueTask = store.createTask(
      {
        title: 'Submit lease notice',
        area: 'house',
        status: 'ready',
        deadline_at: '2026-11-30',
      },
      now,
    );
    assert.equal(overdueTask.is_overdue, true);

    // Deferred until tomorrow -> hidden from ready and today
    const deferredTask = store.createTask(
      {
        title: 'Pick up mail hold',
        area: 'admin',
        defer_at: '2026-12-03T09:00:00.000Z',
        planned_for: '2026-12-01',
      },
      now,
    );
    assert.equal(deferredTask.status, 'deferred');
    assert.equal(deferredTask.is_available, false);

    const todayIds = store.listTasks({ view: 'today', now }).map((t) => t.id);
    assert.ok(todayIds.includes(plannedTask.id));
    assert.ok(todayIds.includes(overdueTask.id));
    assert.ok(!todayIds.includes(deferredTask.id));
  } finally {
    cleanup();
  }
});

test('dependencies block ready/today views and prevent cycles', () => {
  const { store, cleanup } = makeStore();
  try {
    const a = store.createTask({ title: 'Pack boxes', status: 'ready', area: 'house' });
    const b = store.createTask({
      title: 'Load moving truck',
      status: 'ready',
      area: 'house',
      blocked_by: [a.id],
    });

    const readyBefore = store.listTasks({ view: 'ready' }).map((t) => t.id);
    assert.ok(readyBefore.includes(a.id));
    assert.ok(!readyBefore.includes(b.id));

    assert.throws(() => store.addDependency(a.id, b.id), ValidationError);

    store.completeTask(a.id);
    const readyAfter = store.listTasks({ view: 'ready' }).map((t) => t.id);
    assert.ok(readyAfter.includes(b.id));
  } finally {
    cleanup();
  }
});

test('atomic TTL leases prevent double-claim and auto-release on sweep', () => {
  const { store, cleanup } = makeStore();
  try {
    const t0 = '2026-12-01T10:00:00.000Z';
    const task = store.createTask({ title: 'Verify backup snapshots', status: 'ready', area: 'servers' }, t0);

    const claimed = store.claimTask(
      task.num.toString(),
      { agent_id: 'agent:claude', session_id: 's1', ttl_seconds: 60 },
      t0,
    );
    assert.equal(claimed.status, 'claimed');
    assert.equal(claimed.lease?.agent_id, 'agent:claude');

    // Competing agent fails with ConflictError
    assert.throws(
      () => store.claimTask(task.id, { agent_id: 'agent:gemini', session_id: 's2' }, '2026-12-01T10:00:30.000Z'),
      ConflictError,
    );

    // Heartbeat extends lease
    const beat = store.heartbeatLease(task.id, 'agent:claude', 120, 'halfway', '2026-12-01T10:00:45.000Z');
    assert.equal(beat.lease?.expires_at, '2026-12-01T10:02:45.000Z');

    // Sweeping after expiry returns task to ready
    const swept = store.sweepExpiredLeases('2026-12-01T10:03:00.000Z');
    assert.equal(swept.length, 1);
    assert.equal(swept[0].status, 'ready');
    assert.equal(swept[0].lease, null);
  } finally {
    cleanup();
  }
});

test('handoff states, closed-loop done_when proof, and JSONL logs', () => {
  const { store, cleanup } = makeStore();
  try {
    const task = store.createTask({
      title: 'Rotate OAuth credentials',
      status: 'ready',
      area: 'admin',
      owner_type: 'agent',
      done_when: 'All tests pass and new token validated',
    });

    store.claimTask(task.id, { agent_id: 'agent:claude', ttl_seconds: 300 });
    const handed = store.handoffTask(task.id, {
      to: 'human',
      actor: 'agent:claude',
      reason: 'Approve 2FA prompt on iPhone',
    });
    assert.equal(handed.status, 'waiting_on_human');
    assert.equal(handed.lease, null);

    // Agent cannot complete without proof when done_when is set
    assert.throws(
      () => store.completeTask(task.id, { actor: 'agent:claude' }),
      ValidationError,
    );

    // Submitting for review attaches proof cleanly
    const review = store.submitForReview(task.id, {
      actor: 'agent:claude',
      proof: { commit_sha: 'abc1234', exit_code: 0 },
      note: 'Rotated and tested',
    });
    assert.equal(review.status, 'in_review');

    // Completing with proof succeeds
    const closed = store.completeTask(task.id, {
      actor: 'agent:claude',
      proof: { exit_code: 0 },
    });
    assert.equal(closed.task.status, 'done');

    store.appendTaskLog(task.id, { stream: 'stdout', line: 'ok' });
    const logs = store.readTaskLog(task.id);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].line, 'ok');
  } finally {
    cleanup();
  }
});

test('recurrence spawns next instance only on done or wont_do and resets checklists', () => {
  const { store, cleanup } = makeStore();
  try {
    const t0 = '2026-12-01T12:00:00.000Z';
    const task = store.createTask(
      {
        title: 'Replace HVAC filter',
        area: 'house',
        status: 'ready',
        planned_for: '2026-12-01',
        deadline_at: '2026-12-03',
        rrule: 'every:2w',
        recurrence_mode: 'after_completion',
        checklist: ['Check 20x25x1 size', 'Write install date'],
      },
      t0,
    );

    store.updateChecklistItem(task.checklist[0].id, { checked: true }, t0);
    const { task: closed, next_occurrence: next } = store.completeTask(task.id, {}, t0);

    assert.equal(closed.status, 'done');
    assert.ok(next);
    assert.equal(next.planned_for, '2026-12-15');
    assert.equal(next.deadline_at, '2026-12-17');
    assert.equal(next.checklist.length, 2);
    assert.equal(next.checklist[0].checked, false);
  } finally {
    cleanup();
  }
});

test('idempotent client_mutation_id prevents duplicate creation and records sync deltas', () => {
  const { store, cleanup } = makeStore();
  try {
    const first = store.createTask({
      title: 'Buy oat milk',
      area: 'errands',
      client_mutation_id: 'ios-mut-1',
    });
    const second = store.createTask({
      title: 'Buy oat milk',
      area: 'errands',
      client_mutation_id: 'ios-mut-1',
    });
    assert.equal(first.id, second.id);
    assert.equal(store.listTasks().length, 1);

    const sync = store.getSyncSince(0);
    assert.equal(sync.deltas.length, 1);
    assert.equal(sync.latest_seq, sync.deltas[0].seq);
  } finally {
    cleanup();
  }
});
