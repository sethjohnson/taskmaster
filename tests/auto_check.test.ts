import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { runGmailVerification } from '../src/adapters/verifier.ts';
import { createApp } from '../src/server/app.ts';
import { isTaskSoftFinished } from '../src/shared/autoCheck.ts';
import { isTaskForToday, isTaskInReadyView } from '../src/shared/dates.ts';

function buildBranchingAutoTask(store: TaskStore, nowIso: string) {
  return store.createTask(
    {
      title: 'Resolve Acme $5/mo recurring gift',
      done_when: 'Acme recurring gift is fixed or cancelled.',
      area: 'admin',
      status: 'ready',
      planned_for: nowIso.slice(0, 10),
      checklist: [
        {
          key: 'path',
          kind: 'decision',
          label: 'Decide: update payment or cancel',
          selected_option: 'cancel',
          options: [
            { key: 'fix', label: 'Update payment', title: 'Fix Acme gift' },
            { key: 'cancel', label: 'Cancel gift', title: 'Cancel Acme gift' },
          ],
        },
        {
          label: 'Verify $5.00 receipt arrives in Gmail',
          when_decision_key: 'path',
          when_option: 'fix',
          auto_check: {
            kind: 'gmail',
            query: 'from:acme.example.com',
            body_regex: 'receipt|thank you for your gift',
            timeout_hours: 72,
            followup_label: 'Investigate missing Acme receipt in Gmail',
          },
        },
        {
          label: 'Confirm cancellation email arrives in Gmail',
          when_decision_key: 'path',
          when_option: 'cancel',
          auto_check: {
            kind: 'gmail',
            query: 'from:acme.example.com',
            body_regex: 'cancel|stopped|ended',
            timeout_hours: 72,
            followup_label: 'Investigate missing Acme cancellation in Gmail',
            followup_links: [{ label: 'Gmail', url: 'https://mail.google.com/mail/#search/from%3Aacme.example.com', kind: 'gmail' }],
          },
        },
      ],
    },
    nowIso,
  );
}

test('soft finish hides task from Today/Ready, surfaces in Waiting, and auto-closes on matching Gmail confirmation', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const t0 = '2026-12-04T12:00:00.000Z';
  const task = buildBranchingAutoTask(store, t0);

  // Soft finish for 72h
  const snoozed = store.softFinishTask(task.id, { timeout_hours: 72, actor: 'owner' }, t0);
  assert.equal(snoozed.status, 'deferred');
  assert.equal(snoozed.defer_at, '2026-12-07T12:00:00.000Z');
  assert.equal(isTaskSoftFinished(snoozed), true);
  assert.equal(isTaskForToday(snoozed, t0), false);
  assert.equal(isTaskInReadyView(snoozed, t0), false);
  assert.equal(store.listTasks({ view: 'waiting', now: t0 }).some((t) => t.id === task.id), true);

  // Old email before armed_at AND receipt email for inactive 'fix' branch must NOT trigger!
  const t1 = '2026-12-04T13:00:00.000Z';
  const queriesSeen: string[] = [];
  const res1 = await runGmailVerification(store, {
    nowIso: t1,
    search: async (q) => {
      queriesSeen.push(q);
      return [
        {
          id: 'msg_old',
          subject: 'Recurring gift cancelled',
          snippet: 'Your gift was cancelled',
          date: '2026-12-01T10:00:00.000Z', // older than armed_at
        },
        {
          id: 'msg_receipt_wrong_branch',
          subject: 'Thank you for your gift receipt',
          snippet: '$5.00 receipt',
          date: '2026-12-04T12:30:00.000Z', // matches inactive 'fix' branch only
        },
      ];
    },
  });
  assert.equal(res1.checked_steps, 1); // only active 'cancel' branch checked!
  assert.equal(res1.matched, 0);
  assert.match(queriesSeen[0], /after:/);

  // Matching cancellation email arrives -> auto-checks step, attaches Proof Email, closes task to done!
  const t2 = '2026-12-04T14:00:00.000Z';
  const res2 = await runGmailVerification(store, {
    nowIso: t2,
    search: async () => [
      {
        id: 'msg_cancel_ok',
        subject: 'Your Acme recurring gift has been cancelled',
        from: 'Acme <support@acme.example.com>',
        snippet: 'Your $5.00 monthly gift is now cancelled.',
        date: '2026-12-04T13:45:00.000Z',
      },
    ],
  });
  assert.equal(res2.matched, 1);

  const finalTask = store.getTask(task.id, t2);
  assert.equal(finalTask.status, 'done');
  assert.ok(finalTask.links.some((l) => l.label === 'Proof Email' && l.kind === 'gmail'));
  const cancelStep = finalTask.checklist.find((c) => c.when_option === 'cancel');
  assert.equal(cancelStep?.checked, true);
  assert.equal(cancelStep?.auto_check?.matched_at, t2);
  assert.equal(cancelStep?.auto_check?.armed_at ?? null, null);

  db.close();
});

test('soft finish 72h timeout reawakens task into Today and appends investigation follow-up step once', () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const t0 = '2026-12-04T12:00:00.000Z';
  const task = buildBranchingAutoTask(store, t0);

  store.softFinishTask(task.id, { timeout_hours: 72 }, t0);

  // Before 72h: sweep does nothing
  const before = store.sweepExpiredAutoChecks('2026-12-07T11:59:00.000Z');
  assert.equal(before.length, 0);

  // At 72h+: sweep reawakens task into Today and adds follow-up step on active branch
  const tExpired = '2026-12-07T12:05:00.000Z';
  const woken = store.sweepExpiredAutoChecks(tExpired);
  assert.equal(woken.length, 1);
  assert.equal(woken[0].task.status, 'ready');
  assert.equal(woken[0].task.defer_at, null);
  assert.equal(isTaskForToday(woken[0].task, tExpired), true);
  assert.equal(woken[0].item.auto_check?.timed_out_at, tExpired);
  assert.equal(
    woken[0].followupItem?.label,
    'Investigate missing Acme cancellation in Gmail',
  );
  assert.equal(woken[0].followupItem?.when_option, 'cancel');
  assert.equal(woken[0].followupItem?.links?.length, 1);

  // Second sweep is idempotent
  const wokenAgain = store.sweepExpiredAutoChecks('2026-12-07T12:10:00.000Z');
  assert.equal(wokenAgain.length, 0);

  db.close();
});

test('hard finish immediately closes task, disarms auto-check, and REST endpoints work end-to-end', async () => {
  const db = openDatabase(':memory:');
  const store = new TaskStore(db);
  const token = store.createAuthToken('test', 'owner', ['read', 'write']).token;
  const { server, sse } = createApp({ store });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const t0 = '2026-12-04T12:00:00.000Z';
    const task = buildBranchingAutoTask(store, t0);

    // Soft finish via REST
    const sfRes = await fetch(`${baseUrl}/api/tasks/${task.num}/soft-finish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeout_hours: 48 }),
    });
    assert.equal(sfRes.status, 200);
    const sfBody = (await sfRes.json()) as { task: ReturnType<TaskStore['getTask']> };
    assert.equal(sfBody.task.status, 'deferred');
    assert.equal(isTaskSoftFinished(sfBody.task), true);

    // Wake via REST
    const wakeRes = await fetch(`${baseUrl}/api/tasks/${task.num}/wake`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(wakeRes.status, 200);
    const wakeBody = (await wakeRes.json()) as { task: ReturnType<TaskStore['getTask']> };
    assert.equal(wakeBody.task.status, 'ready');
    assert.equal(isTaskSoftFinished(wakeBody.task), false);

    // Re-arm then Hard Finish -> disarms permanently and never reawakens
    store.softFinishTask(task.id, { timeout_hours: 1 }, t0);
    store.completeTask(task.id, { status: 'done', actor: 'human' }, t0);
    const closed = store.getTask(task.id, t0);
    const cancelItem = closed.checklist.find((c) => c.when_option === 'cancel');
    assert.equal(closed.status, 'done');
    assert.equal(cancelItem?.auto_check?.armed_at ?? null, null);
    assert.equal(store.sweepExpiredAutoChecks('2026-12-10T00:00:00.000Z').length, 0);
  } finally {
    sse.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});
