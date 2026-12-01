import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';

async function startTestServer(options?: { allowedTailscaleUser?: string; staticDir?: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-api-test-'));
  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const { token } = store.createAuthToken('test', 'human', ['read', 'write', 'admin']);
  const { server, sse } = createApp({
    store,
    staticDir: options?.staticDir,
    auth: { allowedTailscaleUser: options?.allowedTailscaleUser },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    token,
    store,
    cleanup: async () => {
      sse.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('API enforces auth, supports Tailscale headers, and syncs deltas', async () => {
  const srv = await startTestServer({ allowedTailscaleUser: 'owner@example.ts.net' });
  try {
    // Health is open
    const health = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(health.status, 200);

    // Tasks require auth
    const unauth = await fetch(`${srv.baseUrl}/api/tasks`);
    assert.equal(unauth.status, 401);

    // Wrong Tailscale user rejected
    const wrongTs = await fetch(`${srv.baseUrl}/api/tasks`, {
      headers: { 'Tailscale-User-Login': 'intruder@example.ts.net' },
    });
    assert.equal(wrongTs.status, 401);

    // Allowed Tailscale user accepted
    const okTs = await fetch(`${srv.baseUrl}/api/tasks`, {
      headers: { 'Tailscale-User-Login': 'owner@example.ts.net' },
    });
    assert.equal(okTs.status, 200);

    // Quick capture via Bearer token
    const capRes = await fetch(`${srv.baseUrl}/api/capture`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${srv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: 'Pick up hardware #house @today !2026-12-05',
        url: 'https://example.com/item',
      }),
    });
    assert.equal(capRes.status, 201);
    const capBody = (await capRes.json()) as {
      task: { id: string; num: number; area: string; deadline_at: string; links: Array<{ url: string }> };
    };
    assert.equal(capBody.task.area, 'house');
    assert.equal(capBody.task.deadline_at, '2026-12-05');
    assert.equal(capBody.task.links[0].url, 'https://example.com/item');

    // Delta sync returns created task
    const syncRes = await fetch(`${srv.baseUrl}/api/sync?since_seq=0`, {
      headers: { Authorization: `Bearer ${srv.token}` },
    });
    assert.equal(syncRes.status, 200);
    const syncBody = (await syncRes.json()) as { latest_seq: number; deltas: Array<{ entity_id: string }> };
    assert.equal(syncBody.deltas.length, 1);
    assert.equal(syncBody.deltas[0].entity_id, capBody.task.id);
  } finally {
    await srv.cleanup();
  }
});

test('API SSE stream pushes live delta frames on mutation', async () => {
  const srv = await startTestServer();
  try {
    const controller = new AbortController();
    const sseRes = await fetch(`${srv.baseUrl}/api/events`, {
      headers: { Authorization: `Bearer ${srv.token}` },
      signal: controller.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok(sseRes.body);

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Read hello event
    const helloChunk = await reader.read();
    const helloText = decoder.decode(helloChunk.value);
    assert.match(helloText, /event: hello/);

    // Trigger task creation
    await fetch(`${srv.baseUrl}/api/tasks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${srv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Live SSE task', area: 'servers', status: 'ready' }),
    });

    const deltaChunk = await reader.read();
    const deltaText = decoder.decode(deltaChunk.value);
    assert.match(deltaText, /event: delta/);
    assert.match(deltaText, /Live SSE task/);

    controller.abort();
  } finally {
    await srv.cleanup();
  }
});

test('API serves static PWA shell and blocks path traversal while gating /api/*', async () => {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-static-test-'));
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>Taskmaster</body></html>');
  fs.writeFileSync(path.join(staticDir, 'sw.js'), 'self.skipWaiting();');
  const srv = await startTestServer({ staticDir });
  try {
    const home = await fetch(`${srv.baseUrl}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await home.text(), /Taskmaster/);

    const sw = await fetch(`${srv.baseUrl}/sw.js`);
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('cache-control'), 'no-cache');

    const traversal = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const target = new URL(srv.baseUrl);
      import('node:http')
        .then(({ default: http }) => {
          const req = http.request(
            { hostname: target.hostname, port: target.port, path: '/%2e%2e/%2e%2e/etc/passwd', method: 'GET' },
            (res) => {
              let body = '';
              res.on('data', (c) => (body += c));
              res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
            },
          );
          req.on('error', reject);
          req.end();
        })
        .catch(reject);
    });
    assert.notEqual(traversal.status, 200);
    assert.doesNotMatch(traversal.body, /root:/);

    const apiUnauth = await fetch(`${srv.baseUrl}/api/tasks`);
    assert.equal(apiUnauth.status, 401);
  } finally {
    await srv.cleanup();
    fs.rmSync(staticDir, { recursive: true, force: true });
  }
});
