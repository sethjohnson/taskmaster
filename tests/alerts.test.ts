import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { AlertRouter, type AlertPayload } from '../src/server/alerts.ts';

test('AlertRouter dispatches waiting_on_human, in_review, lease_expired, and deduped deadline alerts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-alert-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const discordCalls: Array<{ thread: string; message: string; ping: boolean }> = [];
  const ntfyCalls: AlertPayload[] = [];

  const alerts = new AlertRouter({
    discordThread: 'Taskmaster Alerts',
    sendDiscord: async (thread, message, ping) => {
      discordCalls.push({ thread, message, ping });
    },
    sendNtfy: async (payload) => {
      ntfyCalls.push(payload);
    },
  });

  try {
    const t = store.createTask({
      title: 'Confirm USPS address change',
      area: 'admin',
      status: 'ready',
      deadline_at: '2026-12-01',
    });

    await alerts.onWaitingOnHuman(t, 'Verify confirmation code');
    await alerts.onSubmittedForReview(t, 'Screenshot attached');
    await alerts.onLeaseExpired(t);

    assert.equal(discordCalls.length, 3);
    assert.equal(discordCalls[0].ping, true);
    assert.equal(ntfyCalls.length, 3);
    assert.equal(ntfyCalls[0].priority, 'high');

    // Deadline checker runs twice on same day -> sends exactly once
    const firstRun = await alerts.checkDueDeadlines(store, '2026-12-01T12:00:00.000Z');
    const secondRun = await alerts.checkDueDeadlines(store, '2026-12-01T18:00:00.000Z');
    assert.equal(firstRun, 1);
    assert.equal(secondRun, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AlertRouter sends configured ntfyClickUrl (webapp://) in Click header', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-alert-click-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  let capturedClick = '';
  const server = (await import('node:http')).default.createServer((req, res) => {
    capturedClick = String(req.headers.click ?? '');
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  const alerts = new AlertRouter({
    ntfyUrl: `http://127.0.0.1:${addr.port}/topic`,
    ntfyClickUrl: 'webapp://taskmaster.example.ts.net:10000/',
  });

  try {
    const t = store.createTask({ title: 'Click header test', area: 'admin', status: 'ready' });
    await alerts.onWaitingOnHuman(t, 'Test tap');
    assert.equal(capturedClick, 'webapp://taskmaster.example.ts.net:10000/');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
