import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDatabase } from '../src/db/schema.ts';
import { TaskStore } from '../src/db/store.ts';
import { createApp } from '../src/server/app.ts';

test('freshness endpoint, SSE hello build stamp, and debug-log sink', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-pwakit-test-'));
  const staticDir = path.join(dir, 'web');
  fs.mkdirSync(staticDir, { recursive: true });
  const indexHtml = path.join(staticDir, 'index.html');
  fs.writeFileSync(indexHtml, '<!doctype html><html><body>v1</body></html>');

  const db = openDatabase(path.join(dir, 'test.db'));
  const store = new TaskStore(db, { logsDir: path.join(dir, 'logs') });
  const { token } = store.createAuthToken('test', 'human', ['read', 'write', 'admin']);
  const debugLogFile = path.join(dir, 'logs', 'client-debug.jsonl');

  const { server, sse } = createApp({
    store,
    staticDir,
    debugLogFile,
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Public /api/freshness returns build mtime with no-store
    const f1 = await fetch(`${baseUrl}/api/freshness`);
    assert.equal(f1.status, 200);
    assert.equal(f1.headers.get('cache-control'), 'no-store');
    const b1 = (await f1.json()) as { build: number };
    assert.ok(b1.build > 0);

    // Touching index.html updates build stamp
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(indexHtml, later, later);
    const b2 = (await (await fetch(`${baseUrl}/api/freshness`)).json()) as { build: number };
    assert.notEqual(b2.build, b1.build);

    // /api/health also reports the current build stamp
    const health = (await (await fetch(`${baseUrl}/api/health`)).json()) as { build: number };
    assert.equal(health.build, b2.build);

    // SSE hello frame includes build stamp
    const controller = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    assert.ok(chunk.includes('event: hello'));
    assert.ok(chunk.includes(`"build":${b2.build}`));
    controller.abort();

    // Authenticated /api/debug-log accepts POST and returns tail on GET
    const post = await fetch(`${baseUrl}/api/debug-log`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([{ type: 'error', data: { msg: 'test-err' } }]),
    });
    assert.equal(post.status, 204);

    const get = await fetch(`${baseUrl}/api/debug-log?tail=5`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(get.status, 200);
    const entries = (await get.json()) as Array<{ type: string; data?: { msg?: string } }>;
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.type, 'error');
    assert.equal(entries[0]?.data?.msg, 'test-err');
  } finally {
    sse.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
